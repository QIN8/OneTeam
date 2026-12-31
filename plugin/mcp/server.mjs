#!/usr/bin/env node
// OneTeam MCP server (stdio, JSON-RPC 2.0, zero dependencies).
//
// Lets external MCP hosts — CodeBuddy CLI, WorkBuddy (desktop + bundled CLI) — drive
// the dsh-oneteam plugin running inside DeepSeek Harness.
//
// Transport: newline-delimited JSON on stdin/stdout. Nothing but JSON-RPC responses
// is ever written to stdout; debug logs go to stderr when ONETEAM_MCP_DEBUG=1.
//
// Bridge discovery:
//   ONETEAM_BRIDGE_URL (+ ONETEAM_BRIDGE_TOKEN, optional ONETEAM_BRIDGE_ROUTE)
//   ONETEAM_BRIDGE_FILE
//   <DSH_HOME or USERPROFILE or homedir>/.dsh/oneteam/bridge.json
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import readline from 'node:readline'

const SERVER_NAME = 'oneteam'
const SERVER_VERSION = '0.2.0'
const DEFAULT_ROUTE = '/dsh-oneteam/api'
const QUICK_TIMEOUT_MS = 30_000
const LONG_TIMEOUT_MS = 126 * 60 * 1000 // stage timeouts are capped at 2h; keep extra slack
const MAX_RESPONSE_BYTES = 64 * 1024 * 1024
const GRACE_MS = clampInt(process.env.ONETEAM_MCP_GRACE_MS, 0, 60_000, 1500)
const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
const DEBUG = process.env.ONETEAM_MCP_DEBUG === '1'

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function debug(...parts) {
  if (!DEBUG) return
  try { process.stderr.write('[oneteam-mcp] ' + parts.map((p) => typeof p === 'string' ? p : JSON.stringify(p)).join(' ') + '\n') } catch { /* ignore */ }
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }
function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }

class BridgeError extends Error {
  constructor(code, message, hint = '') { super(message); this.name = 'BridgeError'; this.code = code; this.hint = hint }
}
class ToolError extends Error {
  constructor(code, message, hint = '') { super(message); this.name = 'ToolError'; this.code = code; this.hint = hint }
}

// ----------------------------------------------------------------------------
// Bridge discovery + HTTP client
// ----------------------------------------------------------------------------

const BRIDGE_HINT = '请确认 DeepSeek Harness 正在运行、dsh-oneteam 插件已启用；在左侧栏打开一次 OneTeam 面板可确认插件已加载（桥接凭证由插件加载时生成）。若仍失败：重启 DSH 后再试；自定义目录时给 MCP 进程设置环境变量 ONETEAM_BRIDGE_FILE=<完整路径>\\bridge.json（默认是 %USERPROFILE%\\.dsh\\oneteam\\bridge.json）。'

function homeDir() {
  return process.env.DSH_HOME || process.env.USERPROFILE || os.homedir()
}

// The DSH host that runs the plugin might have been started with a custom DSH_HOME
// (plugin state dir = <DSH_HOME>/.dsh/oneteam) or with the default user profile
// (%USERPROFILE%/.dsh/oneteam). A shell spawned by DSH may also inherit
// DSH_HOME=<profile>/.dsh, so try every plausible location and use the first that exists.
function bridgeCandidates() {
  if (process.env.ONETEAM_BRIDGE_FILE) return [path.resolve(process.env.ONETEAM_BRIDGE_FILE)]
  const candidates = []
  const add = (p) => { if (p && !candidates.some((x) => x.toLowerCase() === path.resolve(p).toLowerCase())) candidates.push(path.resolve(p)) }
  const home = os.homedir()
  const profile = process.env.USERPROFILE || home
  const dshHome = process.env.DSH_HOME
  if (dshHome) {
    add(path.join(dshHome, '.dsh', 'oneteam', 'bridge.json'))
    add(path.join(dshHome, 'oneteam', 'bridge.json'))
  }
  add(path.join(profile, '.dsh', 'oneteam', 'bridge.json'))
  add(path.join(home, '.dsh', 'oneteam', 'bridge.json'))
  return candidates
}

function bridgeFilePath() {
  const candidates = bridgeCandidates()
  for (const file of candidates) { try { if (fs.existsSync(file)) return file } catch { /* ignore */ } }
  return candidates[0]
}

function assertHttpUrl(raw) {
  let parsed
  try { parsed = new URL(raw) } catch { throw new BridgeError('BRIDGE_BAD_URL', `OneTeam 桥接地址不是有效 URL：${raw}`, BRIDGE_HINT) }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new BridgeError('BRIDGE_BAD_URL', `OneTeam 桥接地址必须是 http(s)：${raw}`, BRIDGE_HINT)
  return parsed
}

function readBridge() {
  const envUrl = process.env.ONETEAM_BRIDGE_URL
  if (envUrl) {
    const url = String(envUrl).replace(/\/+$/, '')
    assertHttpUrl(url)
    return { url, route: process.env.ONETEAM_BRIDGE_ROUTE || DEFAULT_ROUTE, token: process.env.ONETEAM_BRIDGE_TOKEN || '', file: '(env ONETEAM_BRIDGE_URL)' }
  }
  const candidates = bridgeCandidates()
  const file = candidates.find((candidate) => { try { return fs.existsSync(candidate) } catch { return false } })
  if (!file) throw new BridgeError('BRIDGE_NOT_FOUND', `找不到 OneTeam 桥接文件。已查找：${candidates.join('、')}`, BRIDGE_HINT)
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (err) {
    throw new BridgeError('BRIDGE_READ_FAILED', `无法读取 OneTeam 桥接文件 ${file}：${err.message}`, BRIDGE_HINT)
  }
  let b
  try { b = JSON.parse(text) } catch {
    throw new BridgeError('BRIDGE_BAD_FILE', `OneTeam 桥接文件不是有效 JSON：${file}`, '稍后重试；若持续存在，重启 DSH 以重新生成 bridge.json。')
  }
  if (!b || b.service !== 'dsh-oneteam-bridge' || b.version !== 1) {
    throw new BridgeError('BRIDGE_BAD_FILE', `OneTeam 桥接文件格式不符合预期：${file}`, '请更新 dsh-oneteam 插件并重启 DSH。')
  }
  if (!b.token || typeof b.token !== 'string' || !b.url || typeof b.url !== 'string') {
    throw new BridgeError('BRIDGE_NOT_READY', `OneTeam 桥接尚未就绪（${file} 缺少 url 或 token）。`, BRIDGE_HINT)
  }
  const url = b.url.replace(/\/+$/, '')
  assertHttpUrl(url)
  return { url, route: typeof b.route === 'string' && b.route ? b.route : DEFAULT_ROUTE, token: b.token, file }
}

function postJson(bridge, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    let target
    try {
      const base = bridge.url.endsWith('/') ? bridge.url : bridge.url + '/'
      const route = String(bridge.route || DEFAULT_ROUTE).replace(/^\/+/, '')
      target = new URL(route, base)
    } catch (err) {
      reject(new BridgeError('BRIDGE_BAD_URL', 'OneTeam 桥接地址无效：' + (err?.message || String(err)), BRIDGE_HINT))
      return
    }
    const data = Buffer.from(JSON.stringify(payload), 'utf8')
    const lib = target.protocol === 'https:' ? https : http
    let settled = false
    const done = (fn, value) => { if (settled) return; settled = true; fn(value) }
    const req = lib.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || undefined,
      path: target.pathname + target.search,
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': data.length,
        'x-oneteam-token': bridge.token,
        'accept': 'application/json',
      },
    }, (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) { req.destroy(new BridgeError('BRIDGE_TOO_LARGE', 'OneTeam 桥接响应过大（超过 64MB）。', '')); return }
        chunks.push(chunk)
      })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body = null
        try { body = text ? JSON.parse(text) : null } catch { body = null }
        done(resolve, { status: res.statusCode || 0, body, text })
      })
      res.on('error', (err) => done(reject, err))
    })
    req.setTimeout(timeoutMs, () => {
      req.destroy(new BridgeError('BRIDGE_TIMEOUT', `OneTeam 桥接在等待 ${Math.round(timeoutMs / 1000)} 秒后仍无响应。`, '如果这是需求分析 / 拆解 / 探活，它可能仍在 DSH 后台运行：先用 oneteam_status 查看是否已受理。'))
    })
    req.on('error', (err) => done(reject, err))
    req.end(data)
  })
}

function networkToBridgeError(err) {
  if (err instanceof BridgeError) return err
  const code = err?.code
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EPIPE' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND') {
    return new BridgeError('BRIDGE_UNREACHABLE', `无法连接 OneTeam 桥接服务：${err?.message || String(err)}`, BRIDGE_HINT)
  }
  return new BridgeError('BRIDGE_ERROR', `OneTeam 桥接请求失败：${err?.message || String(err)}`, BRIDGE_HINT)
}

async function callBridgeOnce(action, fields, timeoutMs) {
  const bridge = readBridge()
  let res
  try { res = await postJson(bridge, { ...fields, action }, timeoutMs) } catch (err) { throw networkToBridgeError(err) }
  if (res.status === 403 && res.body?.error?.code === 'CROSS_ORIGIN') {
    // Token rotated by a plugin reload: re-read the bridge file once.
    let fresh = null
    try { fresh = readBridge() } catch { /* keep original error below */ }
    if (fresh && fresh.token !== bridge.token) {
      try { res = await postJson(fresh, { ...fields, action }, timeoutMs) } catch (err) { throw networkToBridgeError(err) }
    }
  }
  if (!res.body || typeof res.body !== 'object') {
    const hint = res.status === 404
      ? '桥接路由不存在：请确认 dsh-oneteam 插件已更新到带 MCP 支持的版本并重载 / 重启 DSH。'
      : (res.status === 403 ? '桥接拒绝了请求（401/403）：多半是 DSH 重启后旧凭证失效，请对 oneteam_status 重试一次；若仍失败，重启 DSH 并重新打开 OneTeam 面板。' : BRIDGE_HINT)
    throw new BridgeError('BRIDGE_BAD_RESPONSE', `OneTeam 桥接返回了无法解析的响应（HTTP ${res.status}）。`, hint)
  }
  return res.body
}

async function callBridge(action, fields = {}, opts = {}) {
  const timeoutMs = opts.timeoutMs || QUICK_TIMEOUT_MS
  try {
    return await callBridgeOnce(action, fields, timeoutMs)
  } catch (err) {
    if (err?.code === 'BRIDGE_UNREACHABLE') {
      // DSH may be restarting or the socket was stale: retry once after a short pause.
      await sleep(250)
      return await callBridgeOnce(action, fields, timeoutMs)
    }
    throw err
  }
}

function ensureOk(body) {
  if (body && body.ok === true) return body
  const e = body?.error || {}
  throw new ToolError(e.code || 'ONETEAM_ERROR', e.message || 'OneTeam 返回了未知错误', hintForCode(e.code))
}

function hintForCode(code) {
  switch (String(code || '')) {
    case 'BRIDGE_NOT_FOUND':
    case 'BRIDGE_NOT_READY':
    case 'BRIDGE_UNREACHABLE':
    case 'BRIDGE_BAD_RESPONSE':
    case 'BRIDGE_BAD_URL':
    case 'BRIDGE_BAD_FILE':
    case 'BRIDGE_TIMEOUT':
      return BRIDGE_HINT
    case 'PRD_REQUIRED':
      return '先调用 oneteam_requirements {action:"analyze"} 让产品经理产出 PRD。'
    case 'PRD_UNCONFIRMED':
      return '先用 oneteam_project {action:"get", detail:"full"} 审阅 PRD，再由客户调用 oneteam_requirements {action:"confirm"} 确认。'
    case 'PRD_STALE':
      return '需求已变更：调用 oneteam_requirements {action:"analyze", feedback:"..."} 生成新版 PRD 并重新确认。'
    case 'PRD_VERSION_MISMATCH':
      return 'PRD 已有新版本：先用 oneteam_project {action:"get"} 查看 requirements.version，再按该版本确认。'
    case 'REQUIREMENTS_BUSY':
    case 'PLAN_BUSY':
    case 'PROJECT_BUSY':
    case 'AGENTS_BUSY':
    case 'PROBE_BUSY':
      return '有操作正在进行中：稍后用 oneteam_status 查看后台操作状态，不要重复提交。'
    case 'TASKS_EXIST':
      return '项目已有工单，不能再重新拆解；可用 oneteam_project {action:"get", detail:"full"} 查看现有工单。'
    case 'NO_PRODUCT_MANAGER':
      return '请启用产品经理（pm）：oneteam_agents {action:"update", agentId:"pm", enabled:true}。'
    case 'NO_DIRECTOR':
      return '请启用一位总监（codex 或 dsh）：oneteam_agents {action:"update", agentId:"codex", enabled:true}。'
    case 'DIRECTOR_REQUIRED':
      return '总监池至少保留一位启用的项目总监（codex 或 dsh）：先启用另一名总监，或启用备用总监后再停用当前总监。'
    case 'PM_NOT_DIRECTOR':
      return '产品经理固定负责需求分析与 PRD，不能设为总监；保持 isDirector=false。'
    case 'AGENT_BUSY':
      return '该 Agent 有正在执行的任务或验收，暂时不能停用；等它空闲后再改。'
    case 'INVALID_ASSIGNEE':
      return 'assignee 只能是 "auto"，或 oneteam_agents {action:"list"} 中已启用的非产品经理成员 id（codex / codebuddy / doubao / dsh）。'
    case 'PROJECT_NOT_FOUND':
      return '先用 oneteam_project {action:"list"} 查看项目 id。'
    case 'TASK_NOT_FOUND':
      return '先用 oneteam_project {action:"get"} 或 oneteam_tasks {action:"list"} 查看工单 id。'
    case 'INVALID_STATE':
      return '当前项目状态不允许该操作：先 oneteam_project {action:"get"} 查看 status 与 runtime，再按流程推进。'
    case 'NO_PROJECT':
      return '先调用 oneteam_project {action:"create", name, goal} 创建项目。'
    default:
      return ''
  }
}

async function getState() {
  const body = ensureOk(await callBridge('state', {}, { timeoutMs: 15_000 }))
  const st = body.state
  if (!st || !Array.isArray(st.agents)) throw new ToolError('BAD_STATE', 'OneTeam 返回的状态格式异常。', '重启 DSH 后重试。')
  return st
}

// ----------------------------------------------------------------------------
// Formatting helpers
// ----------------------------------------------------------------------------

function oneLine(value, max = 200) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (max <= 0 || s.length <= max) return s
  return s.slice(0, Math.max(1, max - 1)) + '…'
}

function cutBlock(value, max) {
  const s = String(value ?? '')
  if (s.length <= max) return s
  return s.slice(0, max) + `\n…（已截断，共 ${s.length} 字符）`
}

function money(n) {
  const v = Number(n)
  if (!Number.isFinite(v)) return '未知'
  if (v === 0) return '$0'
  if (Math.abs(v) >= 1) return '$' + v.toFixed(2)
  return '$' + v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
}

function fmtTokens(n) {
  if (n === null || n === undefined) return '未上报'
  const v = Number(n)
  if (!Number.isFinite(v)) return '未上报'
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + 'M'
  if (v >= 1000) return (v / 1000).toFixed(1) + 'k'
  return String(v)
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '?'
  const s = Math.floor(ms / 1000)
  if (s < 60) return s + 's'
  if (s < 3600) return Math.floor(s / 60) + 'm' + (s % 60) + 's'
  return Math.floor(s / 3600) + 'h' + Math.floor((s % 3600) / 60) + 'm'
}

const PROJECT_STATUS_ZH = { draft: '待拆解', running: '进行中', paused: '已暂停', finalizing: '总监终验中', completed: '已验收完成', needs_attention: '待处理', cancelled: '已终止' }
const TASK_STATUS_ZH = { pending: '待委派', running: '执行中', reviewing: '验收中', reworking: '返工中', completed: '已验收', failed: '未通过', cancelled: '已取消', blocked: '被阻塞' }

function pick(obj, keys) {
  const out = {}
  if (!isPlainObject(obj)) return out
  for (const key of keys) if (obj[key] !== undefined) out[key] = obj[key]
  return out
}

function stripState(body) {
  if (!isPlainObject(body)) return {}
  const out = {}
  for (const [k, v] of Object.entries(body)) if (k !== 'state') out[k] = v
  return out
}

function errorText(text) { return { content: [{ type: 'text', text: String(text) }], isError: true } }
function okText(text) { return { content: [{ type: 'text', text: String(text) }] } }

function formatToolError(err) {
  const code = err?.code || 'ERROR'
  const message = err?.message || String(err)
  const hint = err?.hint || hintForCode(code)
  return `OneTeam 调用失败 [${code}]：${message}` + (hint ? `\n提示：${hint}` : '')
}

function runtimeShort(a) {
  const r = a?.runtime || {}
  const parts = []
  parts.push(r.status === 'working' ? '工作中' : r.status === 'offline' ? '离线/不可用' : '空闲')
  if (r.available === false && r.availabilityDetail) parts.push('不可用原因：' + oneLine(r.availabilityDetail, 120))
  if (Array.isArray(r.currentTasks) && r.currentTasks.length) parts.push('当前：' + r.currentTasks.map((x) => oneLine(x, 60)).join('；'))
  if (r.coolingDown) parts.push('冷却至 ' + (r.cooldownUntil || '?'))
  parts.push(`累计运行 ${r.runs ?? 0}（完成 ${r.completedRuns ?? 0}）`)
  parts.push(`完成任务 ${r.completedTasks ?? 0}`)
  parts.push(`费用 ${money(r.costUsd)}`)
  return parts.join('｜')
}

function agentLine(a, full = false) {
  if (!a) return '（成员不存在）'
  const tags = [a.enabled ? '启用' : '停用']
  if (a.isProductManager) tags.push('产品经理')
  if (a.isDirector) tags.push('总监' + (a.directorRank ? ' rank ' + a.directorRank : ''))
  const modelText = a.model ? ((a.provider === 'dsh' && a.llmProvider ? a.llmProvider + ' / ' : '') + a.model) : 'auto'
  let line = `- [${a.id}] ${a.name}｜${a.title || '—'}｜${a.department || '—'}｜${tags.join(' / ')}｜provider=${a.provider}｜model=${modelText}｜${runtimeShort(a)}`
  const expertise = Array.isArray(a.expertise) ? a.expertise.join('、') : String(a.expertise || '')
  if (expertise) line += `\n  - 擅长：${oneLine(expertise, 400)}`
  if (full && a.persona) line += `\n  - 工作准则：${cutBlock(a.persona, 2000)}`
  return line
}

function formatAgents(st, full = false) {
  const agents = st.agents || []
  const lines = [`# OneTeam 团队（${agents.length} 人）`, '']
  for (const a of agents) lines.push(agentLine(a, full))
  const eligible = agents.filter((a) => a.enabled && !a.isProductManager).map((a) => a.id)
  lines.push('', `工单可指派给：assignee="auto"（按专长自动路由）或 ${eligible.length ? eligible.join(' / ') : '（当前没有已启用的执行者）'}；产品经理只做需求，不可被指派。`)
  lines.push('身份与模型可改：name、title、department、expertise、persona、enabled、isDirector、model、llmProvider；用 oneteam_agents {action:"models", agentId} 查看该引擎真实可选的模型目录。model="" 表示引擎默认（DSH 为继承父会话路由）；DSH 需同时给 llmProvider。产品经理不能当总监；总监池至少保留一位启用总监；有任务在跑的成员不能停用。')
  return lines.join('\n')
}

function formatAgentModels(body) {
  const provider = body.provider || ''
  const models = Array.isArray(body.models) ? body.models : []
  const current = body.model
    ? ((provider === 'dsh' && body.llmProvider ? body.llmProvider + ' / ' : '') + body.model)
    : '自动（引擎默认 / 继承默认路由）'
  const lines = [
    `# Agent 可用模型 · ${body.agentId || ''}（provider=${provider}）`,
    `当前选择：${current}`,
    `目录来源：${body.source || '—'}｜共 ${models.length} 个`,
  ]
  if (provider === 'dsh' && body.defaultProvider && body.defaultModel) lines.push(`宿主当前默认路由：${body.defaultProvider} / ${body.defaultModel}`)
  if (body.warning) lines.push(`注意：${oneLine(body.warning, 800)}`)
  if (models.length) lines.push('')
  for (const m of models) {
    const route = provider === 'dsh' ? `${m.provider} / ${m.id}` : m.id
    const bits = []
    if (m.name && m.name !== m.id) bits.push(m.name)
    if (provider === 'dsh' && m.providerName && m.providerName !== m.provider) bits.push(m.providerName)
    if (m.isDefault) bits.push('默认')
    if (m.badge) bits.push(m.badge)
    if (m.description) bits.push(oneLine(m.description, 180))
    lines.push(`- ${route}${bits.length ? ' · ' + bits.join(' · ') : ''}`)
  }
  lines.push(
    '',
    '下一步示例：oneteam_agents {action:"update", agentId:"codex", model:"<上面的 id>"}；DSH 要同时给 llmProvider: "<provider>"；CodeBuddy / 豆包只需 model。',
    '恢复自动：oneteam_agents {action:"update", agentId:"<id>", model:""}。保存时会按实时目录校验；换模型后建议 action:"probe" 做一次最小连通测试。'
  )
  return lines.join('\n')
}

function reqBrief(p) {
  const r = p.requirements
  if (!r) return '未生成'
  const parts = [`status=${r.status ?? '—'}`]
  if (r.version != null) parts.push('v' + r.version)
  parts.push(r.confirmedAt ? '已确认' : '未确认')
  if (r.stale) parts.push('⚠ 已过期(stale)')
  if (r.error) parts.push('错误：' + oneLine(r.error, 160))
  const q = r.data?.openQuestions
  if (Array.isArray(q) && q.length) parts.push(`待澄清 ${q.length} 条`)
  return parts.join(' · ')
}

function planBrief(p) {
  const plan = p.plan
  if (!plan) return '未拆解'
  let s = `status=${plan.status ?? '—'}`
  if (plan.fallbackUsed) s += ' · 备用总监接管'
  if (plan.error) s += ' · 错误：' + oneLine(plan.error, 160)
  return s
}

function taskCounts(p) {
  const counts = {}
  for (const t of p.tasks || []) counts[t.status] = (counts[t.status] || 0) + 1
  const done = counts.completed || 0
  const total = (p.tasks || []).length
  const others = Object.entries(counts).filter(([k]) => k !== 'completed').map(([k, v]) => `${k}×${v}`).join('、')
  return `${done}/${total} 已完成` + (others ? `（${others}）` : '')
}

function taskLine(t, full = false) {
  if (!t) return '（工单不存在）'
  const who = t.agentName || t.agentId || (t.plannedAgentId ? `计划 ${t.plannedAgentId}` : (t.assignee || 'auto'))
  let line = `- ${t.id} [${t.status}] ${t.title}｜负责人 ${who}（assignee=${t.assignee}）｜尝试 ${t.attempts ?? 0}｜返工 ${t.reworkCount ?? 0}｜complex=${!!t.complex}`
  if (Array.isArray(t.dependsOn) && t.dependsOn.length) line += '｜依赖 ' + t.dependsOn.join(',')
  if (t.error) line += `\n  - 错误：${oneLine(t.error, full ? 600 : 240)}`
  if (full) {
    if (t.description) line += `\n  - 描述：${oneLine(t.description, 1600)}`
    if (t.deliverable) line += `\n  - 交付物：${oneLine(t.deliverable, 1000)}`
    if (t.acceptance) line += `\n  - 验收标准：${oneLine(t.acceptance, 1000)}`
    if (t.workerReport) line += `\n  - 执行报告：${oneLine(t.workerReport, 1600)}`
    if (t.review) line += `\n  - 验收结果：${oneLine(typeof t.review === 'string' ? t.review : JSON.stringify(t.review), 1600)}`
  }
  return line
}

function nextStepFor(p) {
  if (!p) return ''
  const r = p.requirements
  if (!r || !r.status) return `下一步：oneteam_requirements {action:"analyze", projectId:"${p.id}"} 让产品经理分析需求并撰写 PRD。`
  if (r.status === 'running') return '需求分析进行中：稍后用 oneteam_project {action:"get"} 查看 requirements.status。'
  if (r.status === 'failed') return `PRD 分析失败：可带 feedback 重新调用 oneteam_requirements {action:"analyze", projectId:"${p.id}"}。`
  if (r.status === 'cancelled') return `PRD 分析已取消：调用 oneteam_requirements {action:"analyze", projectId:"${p.id}"} 重新分析。`
  if (r.status === 'done') {
    if (r.stale) return `PRD 已过期：调用 oneteam_requirements {action:"analyze", projectId:"${p.id}", feedback:"说明变更"} 生成新版并重新确认。`
    if (!r.confirmedAt) return `PRD 待客户确认：先 oneteam_project {action:"get", projectId:"${p.id}", detail:"full"} 审阅，再 oneteam_requirements {action:"confirm", projectId:"${p.id}", version:${r.version ?? '当前版本'}}。`
  }
  if (p.status === 'draft') {
    if (!p.tasks?.length) {
      if (p.plan?.status === 'failed') return `总监拆解失败：重试 oneteam_plan {projectId:"${p.id}"}。`
      if (p.runtime?.planning || p.plan?.status === 'running') return '总监正在拆解工单：稍后 oneteam_project {action:"get"} 查看 plan.status 与 tasks。'
      if (!p.plan || p.plan.status !== 'done') return `下一步：oneteam_plan {projectId:"${p.id}"} 让总监把 PRD 拆解成工单。`
      return `拆解未产出工单：可用 oneteam_tasks {action:"add"} 手动添加，或 oneteam_plan 重新拆解。`
    }
    return `下一步：oneteam_control {action:"start", projectId:"${p.id}"} 开始执行；或先用 oneteam_project {action:"get", detail:"full"} 检查工单。`
  }
  if (p.status === 'paused') return `项目已暂停：oneteam_control {action:"resume", projectId:"${p.id}"} 继续；或用 oneteam_tasks 调整工单。`
  if (p.status === 'running') return '项目运行中：稍后用 oneteam_status 或 oneteam_project {action:"get"} 查看 tasks、runs、events。'
  if (p.status === 'finalizing') return '总监终验中：稍后用 oneteam_project {action:"get"} 查看 finalReview。'
  if (p.status === 'needs_attention') return `项目需关注：oneteam_project {action:"get", detail:"full", projectId:"${p.id}"} 查看失败原因；oneteam_tasks {action:"retry", taskId} 重试失败工单，或 oneteam_control resume / cancel。`
  if (p.status === 'completed') return `项目已验收：oneteam_project {action:"report", projectId:"${p.id}"} 获取报告。`
  if (p.status === 'cancelled') return '项目已终止。可新建项目继续。'
  return ''
}

function budgetLine(p, u) {
  const budget = p.budgetUsd == null ? '未设置' : money(p.budgetUsd)
  const pct = u.budgetPct != null ? `（${u.budgetPct}%）` : ''
  return `费用 ${money(u.costUsd)} / 预算 ${budget}${pct}｜已知费用 run ${u.knownCostRuns ?? 0}，未知 ${u.unknownCostRuns ?? 0}`
}

function formatProjectBrief(p, active) {
  const lines = []
  lines.push(`### ${p.id} · ${p.name}${active ? ' · ⭐当前激活' : ''}`)
  lines.push(`- 状态：${p.status}（${PROJECT_STATUS_ZH[p.status] || '—'}）｜客户：${p.customer || '—'}｜更新：${p.updatedAt || '—'}`)
  lines.push(`- 目标：${oneLine(p.goal, 240)}`)
  lines.push(`- PRD：${reqBrief(p)}｜计划：${planBrief(p)}`)
  lines.push(`- 工单：${taskCounts(p)}｜${budgetLine(p, p.usage || {})}`)
  if (p.reportPath) lines.push(`- 报告：${p.reportPath}`)
  const next = nextStepFor(p)
  if (next) lines.push(`- ${next}`)
  return lines.join('\n')
}

function opLine(op) {
  const target = op.action === 'probeAgent' ? `agentId=${op.fields.agentId}` : `projectId=${op.fields.projectId || '?'}`
  if (op.status === 'running') return `- [running] ${op.id} · ${op.action}（${target}）· 已运行 ${fmtDuration(Date.now() - op.startedAt)}`
  const took = op.finishedAt ? fmtDuration(op.finishedAt - op.startedAt) : '?'
  if (op.status === 'done') return `- [done] ${op.id} · ${op.action}（${target}）· 耗时 ${took}${op.resultBrief ? ' · ' + op.resultBrief : ''}`
  return `- [failed] ${op.id} · ${op.action}（${target}）· 耗时 ${took} · 错误 [${op.error?.code || 'ERROR'}] ${oneLine(op.error?.message || '', 300)}`
}

function recentOpLines() {
  const now = Date.now()
  const lines = []
  for (const op of backgroundOps) {
    if (op.status === 'running') lines.push(opLine(op))
    else if (op.finishedAt && now - op.finishedAt < 10 * 60 * 1000) lines.push(opLine(op))
  }
  return lines
}

function formatStatus(st) {
  const lines = ['# OneTeam 状态', '']
  lines.push(`- 更新时间：${st.now || '—'}｜插件版本：${st.service?.version || '?'}｜数据目录：${st.service?.stateDir || '—'}`)
  lines.push(`- 当前激活项目：${st.activeProjectId || '（无）'}`)
  const agents = st.agents || []
  lines.push('', `## 团队（${agents.length}）`)
  for (const a of agents) {
    const tags = []
    tags.push(a.enabled ? '启用' : '停用')
    if (a.isProductManager) tags.push('产品经理')
    if (a.isDirector) tags.push('总监' + (a.directorRank ? ' rank ' + a.directorRank : ''))
    lines.push(`- [${a.id}] ${a.name}｜${tags.join(' / ')}｜provider=${a.provider}｜${runtimeShort(a)}`)
  }
  const projects = st.projects || []
  lines.push('', `## 项目（${projects.length}）`)
  if (!projects.length) lines.push('（暂无项目）')
  for (const p of projects) {
    lines.push('')
    lines.push(formatProjectBrief(p, p.id === st.activeProjectId))
  }
  const ops = recentOpLines()
  if (ops.length) {
    lines.push('', '## 后台操作（本 MCP 会话）')
    lines.push(...ops)
  }
  return lines.join('\n')
}

function formatProjectFull(st, p, full) {
  const lines = []
  lines.push(`# 项目 ${p.id} · ${p.name}`)
  lines.push(`- 状态：${p.status}（${PROJECT_STATUS_ZH[p.status] || '—'}）${p.id === st.activeProjectId ? '｜⭐当前激活' : ''}`)
  lines.push(`- 客户：${p.customer || '—'}｜创建：${p.createdAt || '—'}｜更新：${p.updatedAt || '—'}`)
  lines.push(`- 工作目录：${p.cwd || '—'}`)
  lines.push(`- 执行参数：maxParallel=${p.maxParallel}｜maxRework=${p.maxRework}｜taskMaxTurns=${p.taskMaxTurns}｜reviewTimeoutSec=${p.reviewTimeoutSec}｜预算=${p.budgetUsd == null ? '未设置' : money(p.budgetUsd)}`)
  if (full) {
    lines.push('- 目标：')
    lines.push(String(p.goal || '（空）'))
  } else {
    lines.push(`- 目标：${oneLine(p.goal, 400)}`)
  }
  lines.push(`- runtime：analyzingRequirements=${!!p.runtime?.analyzingRequirements}｜planning=${!!p.runtime?.planning}｜finalizing=${!!p.runtime?.finalizing}｜activeTaskIds=${JSON.stringify(p.runtime?.activeTaskIds || [])}｜canEdit=${!!p.runtime?.canEdit}`)
  const u = p.usage || {}
  const pct = u.budgetPct != null ? `（${u.budgetPct}%）` : ''
  lines.push(`- 用量：费用 ${money(u.costUsd)}${pct}｜已知费用 run ${u.knownCostRuns ?? 0}，未知 ${u.unknownCostRuns ?? 0}｜tokens 入 ${fmtTokens(u.inputTokens)} / 出 ${fmtTokens(u.outputTokens)}`)
  if (p.reportPath) lines.push(`- 报告：${p.reportPath}（更新于 ${p.reportUpdatedAt || '—'}）`)
  else lines.push('- 报告：尚未生成（oneteam_project {action:"report"} 可生成）')

  lines.push('', '## 需求（PRD）')
  const r = p.requirements
  if (!r) {
    lines.push('尚未进行需求分析。')
  } else {
    lines.push(`- status=${r.status ?? '—'}${r.version != null ? `｜version=${r.version}` : ''}｜已确认=${r.confirmedAt || '否'}｜stale=${!!r.stale}｜作者=${r.authorName || '—'}`)
    if (r.startedAt || r.finishedAt) lines.push(`- 时间：开始 ${r.startedAt || '—'}｜结束 ${r.finishedAt || '—'}`)
    if (r.docPath) lines.push(`- 文档：${r.docPath}`)
    if (r.workspacePath) lines.push(`- 工作区副本：${r.workspacePath}${r.workspaceError ? '（写入失败：' + oneLine(r.workspaceError, 160) + '）' : ''}`)
    if (r.error) lines.push(`- 错误：${oneLine(r.error, 600)}`)
    const data = r.data
    const questions = Array.isArray(data?.openQuestions) ? data.openQuestions : []
    if (data) {
      lines.push(`- 标题：${oneLine(data.title || '—', 200)}`)
      lines.push(`- 摘要：${oneLine(data.summary || '—', full ? 4000 : 400)}`)
      if (questions.length) lines.push(`- 待澄清问题（${questions.length}）：${questions.map((q) => oneLine(typeof q === 'string' ? q : (q?.question || JSON.stringify(q)), 300)).join('；')}`)
      const fr = data.functionalRequirements
      if (Array.isArray(fr) && fr.length) lines.push(`- 功能需求条目：${fr.length} 条${full ? '' : '（detail:"full" 查看完整 PRD）'}`)
    }
    if (full) {
      if (r.pendingFeedback) lines.push(`- 待处理反馈：${oneLine(r.pendingFeedback, 2000)}`)
      if (Array.isArray(r.feedbackHistory) && r.feedbackHistory.length) lines.push(`- 反馈历史：${cutBlock(JSON.stringify(r.feedbackHistory), 3000)}`)
      if (r.markdown) {
        lines.push('', '### PRD 文档（markdown）', '', cutBlock(r.markdown, 16_000))
      } else if (r.data) {
        lines.push('', '### PRD 结构化数据（JSON）', '', cutBlock(JSON.stringify(r.data), 16_000))
      }
      if (r.markdown && r.data) {
        lines.push('', '### PRD 结构化数据（JSON）', '', cutBlock(JSON.stringify(r.data), 8000))
      }
    }
  }

  lines.push('', '## 计划（总监拆解）')
  const plan = p.plan
  if (!plan) lines.push('尚未拆解。')
  else {
    lines.push(`- status=${plan.status ?? '—'}${plan.directorName ? '｜总监=' + plan.directorName : ''}${plan.fallbackUsed ? '｜备用总监接管' : ''}`)
    if (plan.summary) lines.push(`- 摘要：${oneLine(plan.summary, full ? 4000 : 400)}`)
    if (plan.error) lines.push(`- 错误：${oneLine(plan.error, 600)}`)
    if (plan.startedAt || plan.finishedAt) lines.push(`- 时间：开始 ${plan.startedAt || '—'}｜结束 ${plan.finishedAt || '—'}`)
  }

  lines.push('', `## 工单（${p.tasks?.length || 0}）`)
  if (!p.tasks?.length) lines.push('（暂无工单）')
  for (const t of p.tasks || []) lines.push(taskLine(t, full))

  lines.push('', '## 项目终验')
  if (!p.finalReview) lines.push('尚未进行项目终验。')
  else {
    lines.push(`- status=${p.finalReview.status ?? '—'}`)
    if (p.finalReview.summary) lines.push(`- 结论：${oneLine(p.finalReview.summary, full ? 4000 : 500)}`)
    if (p.finalReview.error) lines.push(`- 错误：${oneLine(p.finalReview.error, 600)}`)
    if (full) lines.push('```json\n' + cutBlock(JSON.stringify(p.finalReview), 8000) + '\n```')
  }

  const runs = p.runs || []
  lines.push('', `## 最近运行（共 ${runs.length} 条，显示${full ? '最近 12' : '最近 3'}条）`)
  const shown = full ? runs.slice(-12) : runs.slice(-3)
  if (!shown.length) lines.push('（暂无运行记录）')
  for (const r2 of shown) {
    const cost = r2.usage && r2.usage.costUsd != null ? money(r2.usage.costUsd) : '未知'
    let l = `- [${r2.status}] kind=${r2.kind || '?'}｜${r2.agentName || r2.agentId || '?'}${r2.taskId ? '｜task=' + r2.taskId : ''}｜${r2.startedAt || '—'} → ${r2.endedAt || '进行中'}｜费用 ${cost}`
    if (r2.error) l += `\n  - 错误：${oneLine(r2.error, full ? 600 : 240)}`
    if (full && r2.output) l += `\n  - 输出预览：${oneLine(r2.output, 1600)}`
    lines.push(l)
  }

  const events = p.events || []
  lines.push('', `## 最近事件（共 ${events.length} 条，显示${full ? '最近 20' : '最近 6'}条）`)
  const shownEvents = full ? events.slice(-20) : events.slice(-6)
  if (!shownEvents.length) lines.push('（暂无事件）')
  for (const e of shownEvents) {
    lines.push(`- ${e.at || '—'} [${e.level || 'info'}${e.type ? '/' + e.type : ''}] ${oneLine(e.title || '', 200)}${e.detail ? ' — ' + oneLine(e.detail, full ? 800 : 240) : ''}`)
  }

  const next = nextStepFor(p)
  if (next) lines.push('', next)
  if (!full) lines.push('（当前为 summary；需要 PRD 正文、工单交付物/验收细则、执行输出时用 detail:"full"）')
  return lines.join('\n')
}

function findProject(st, id) {
  return (st.projects || []).find((p) => p.id === id) || null
}

async function resolveProjectId(projectId) {
  if (projectId) return String(projectId)
  const st = await getState()
  if (!st.activeProjectId) throw new ToolError('NO_PROJECT', '当前没有项目。', '先调用 oneteam_project {action:"create", name, goal} 创建项目。')
  return st.activeProjectId
}

// ----------------------------------------------------------------------------
// Long-running (fire-and-race) operations
// ----------------------------------------------------------------------------

let opSeq = 0
const backgroundOps = []

function briefLongResult(action, body) {
  if (action === 'probeAgent') {
    return `ok=${body.ok}｜latencyMs=${body.latencyMs ?? '?'}｜output=${oneLine(body.output, 160)}｜usage=${oneLine(JSON.stringify(body.usage ?? null), 160)}`
  }
  if (action === 'analyzeRequirements') {
    const r = body.requirements || {}
    return `PRD ${r.status || '?'}${r.version != null ? ' v' + r.version : ''}｜已确认=${r.confirmedAt ? '是' : '否'}｜标题=${oneLine(r.data?.title || '—', 80)}｜待澄清 ${Array.isArray(r.data?.openQuestions) ? r.data.openQuestions.length : 0} 条`
  }
  if (action === 'planProject') {
    return `plan=${body.plan?.status || '?'}｜工单 ${Array.isArray(body.tasks) ? body.tasks.length : '?'} 个`
  }
  return ''
}

function startBackground(action, fields) {
  const op = {
    id: 'op_' + (++opSeq).toString(36) + Date.now().toString(36),
    action, fields: { ...fields }, status: 'running', startedAt: Date.now(), finishedAt: null,
    resultBrief: '', error: null,
  }
  backgroundOps.push(op)
  if (backgroundOps.length > 30) backgroundOps.splice(0, backgroundOps.length - 30)
  const promise = callBridge(action, fields, { timeoutMs: LONG_TIMEOUT_MS })
  promise.then((body) => {
    op.finishedAt = Date.now()
    if (body && body.ok) {
      op.status = 'done'
      op.resultBrief = briefLongResult(action, body)
    } else {
      op.status = 'failed'
      op.error = body?.error || { code: 'ONETEAM_ERROR', message: 'OneTeam 返回了未知错误' }
    }
  }, (err) => {
    op.finishedAt = Date.now()
    op.status = 'failed'
    op.error = { code: err?.code || 'ERROR', message: err?.message || String(err) }
  })
  return { op, promise }
}

async function runLongOp(action, fields, label) {
  const { op, promise } = startBackground(action, fields)
  const first = await Promise.race([
    promise.then((r) => ({ type: 'response', r }), (err) => ({ type: 'error', err })),
    sleep(GRACE_MS).then(() => ({ type: 'grace' })),
  ])
  if (first.type === 'response') {
    const body = first.r
    if (!body.ok) {
      const e = body.error || {}
      return errorText(formatToolError(new ToolError(e.code || 'ONETEAM_ERROR', e.message || 'OneTeam 返回失败', hintForCode(e.code))))
    }
    return okText(formatLongDone(action, body))
  }
  if (first.type === 'error') {
    const err = first.err
    const wrapped = (err instanceof ToolError || err instanceof BridgeError) ? err : new ToolError(err?.code || 'ERROR', err?.message || String(err), hintForCode(err?.code))
    return errorText(formatToolError(wrapped))
  }
  return okText(acceptedText(action, op, label))
}

function acceptedText(action, op, label) {
  const lines = []
  lines.push(`已受理长耗时操作：${label}。`)
  lines.push(`- 操作 id：${op.id}｜action=${action}｜状态：后台运行中（超过 ${GRACE_MS}ms 未结束，先返回受理回执）`)
  if (action === 'probeAgent') {
    lines.push('- 下一步：不要重复提交。约 5~15 秒后调用 oneteam_status 查看“后台操作”里的结果（ok / latencyMs / output / usage），或用 oneteam_agents {action:"list"} 查看 runtime。')
  } else if (action === 'analyzeRequirements') {
    const pid = op.fields.projectId
    lines.push(`- 下一步：不要重复提交。约 10~30 秒后调用 oneteam_project {action:"get", projectId:"${pid}"}，等 requirements.status 变为 "done"。`)
    lines.push(`- 完成后：先审阅 PRD（detail:"full"），再由客户调用 oneteam_requirements {action:"confirm", projectId:"${pid}", version:<requirements.version>}；若 status="failed" 查看 requirements.error。`)
  } else if (action === 'planProject') {
    const pid = op.fields.projectId
    lines.push(`- 下一步：不要重复提交。约 10~30 秒后调用 oneteam_project {action:"get", projectId:"${pid}"}，等 plan.status 变为 "done" 且 tasks 出现。`)
    lines.push(`- 完成后：检查工单，用 oneteam_control {action:"start", projectId:"${pid}"} 启动项目。`)
  }
  lines.push('- oneteam_status 的“后台操作”会显示本 MCP 会话里该操作的 running / done / failed 摘要。')
  return lines.join('\n')
}

function formatLongDone(action, body) {
  if (action === 'probeAgent') {
    const lines = [`连通性探活完成：agentId=${body.agentId}｜provider=${body.provider}｜model=${body.model || 'auto'}｜ok=${body.ok}｜latencyMs=${body.latencyMs ?? '?'}`]
    if (body.output) lines.push(`- 输出：${oneLine(body.output, 500)}`)
    if (body.usage) lines.push(`- 用量：${oneLine(JSON.stringify(body.usage), 300)}`)
    return lines.join('\n')
  }
  if (action === 'analyzeRequirements') {
    const r = body.requirements || {}
    const lines = ['PRD 需求分析完成。', formatRequirementsBlock(r)]
    const pid = body.state?.projects?.find((p) => p.id === body.requirements?.projectId)?.id || body.state?.projects?.[0]?.id || ''
    lines.push('', `下一步：审阅 PRD 后由客户确认：oneteam_requirements {action:"confirm", projectId:"${pid}", version:${r.version ?? '?'}}；确认后 oneteam_plan {projectId:"${pid}"}。`)
    return lines.join('\n')
  }
  if (action === 'planProject') {
    const tasks = body.tasks || []
    const lines = [`总监拆解完成：plan.status=${body.plan?.status ?? '?'}｜生成工单 ${tasks.length} 个${body.plan?.summary ? '｜摘要：' + oneLine(body.plan.summary, 600) : ''}`]
    for (const t of tasks) lines.push(taskLine(t, false))
    lines.push('', '下一步：用 oneteam_project {action:"get"} 检查工单；确认后用 oneteam_control {action:"start", projectId:"<项目 id>"} 启动。')
    return lines.join('\n')
  }
  return oneLine(JSON.stringify(stripState(body)), 2000)
}

function formatRequirementsBlock(r) {
  if (!r) return '（无 PRD 数据）'
  const lines = []
  lines.push(`- status=${r.status ?? '—'}${r.version != null ? '｜version=' + r.version : ''}｜已确认=${r.confirmedAt || '否'}｜stale=${!!r.stale}｜作者=${r.authorName || '—'}`)
  if (r.docPath) lines.push(`- 文档：${r.docPath}`)
  if (r.error) lines.push(`- 错误：${oneLine(r.error, 800)}`)
  const data = r.data
  if (data) {
    lines.push(`- 标题：${oneLine(data.title || '—', 200)}`)
    lines.push(`- 摘要：${oneLine(data.summary || '—', 2000)}`)
    const q = Array.isArray(data.openQuestions) ? data.openQuestions : []
    if (q.length) lines.push(`- 待澄清问题：${q.map((x) => oneLine(typeof x === 'string' ? x : (x?.question || JSON.stringify(x)), 300)).join('；')}`)
  }
  if (r.markdown) lines.push('', '### PRD 文档（markdown）', '', cutBlock(r.markdown, 12_000))
  return lines.join('\n')
}

// ----------------------------------------------------------------------------
// Tool handlers
// ----------------------------------------------------------------------------

async function handleStatus() {
  const body = ensureOk(await callBridge('state', {}, { timeoutMs: 15_000 }))
  return okText(formatStatus(body.state || {}))
}

async function handleAgents(args) {
  const action = String(args.action || 'list')
  if (action === 'list') {
    const st = await getState()
    return okText(formatAgents(st, args.detail === 'full'))
  }
  if (action === 'update') {
    if (!args.agentId) throw new ToolError('AGENT_ID_REQUIRED', '需要 agentId（pm / codex / codebuddy / doubao / dsh）。', '先用 oneteam_agents {action:"list"} 查看成员 id。')
    const patch = pick(args, ['name', 'title', 'department', 'expertise', 'persona', 'enabled', 'isDirector', 'model', 'llmProvider'])
    if (!Object.keys(patch).length) throw new ToolError('EMPTY_PATCH', '没有可更新的字段。', '可更新字段：name、title、department、expertise、persona、enabled、isDirector、model、llmProvider。先用 action:"models" 查可选模型。')
    const body = ensureOk(await callBridge('saveAgent', { agentId: args.agentId, patch }))
    const st = body.state
    const a = (st?.agents || []).find((x) => x.id === args.agentId) || body.agent
    return okText(`已更新成员 [${args.agentId}]（字段：${Object.keys(patch).join('、')}）。\n${agentLine(a, true)}\n约束：产品经理不能当总监；至少保留一位启用总监；有任务在跑的成员不能停用。`)
  }
  if (action === 'models') {
    if (!args.agentId) throw new ToolError('AGENT_ID_REQUIRED', '需要 agentId（pm / codex / codebuddy / doubao / dsh）。', '先用 oneteam_agents {action:"list"} 查看成员 id。')
    const body = ensureOk(await callBridge('listAgentModels', { agentId: args.agentId }, { timeoutMs: 45_000 }))
    return okText(formatAgentModels(body))
  }
  if (action === 'probe') {
    if (!args.agentId) throw new ToolError('AGENT_ID_REQUIRED', '需要 agentId（pm / codex / codebuddy / doubao / dsh）。', '先用 oneteam_agents {action:"list"} 查看成员 id。')
    return await runLongOp('probeAgent', { agentId: args.agentId }, `连通性探活 · [${args.agentId}]`)
  }
  if (action === 'reset') {
    const body = ensureOk(await callBridge('resetAgents', {}))
    return okText(`已恢复默认团队（${(body.agents || body.state?.agents || []).length} 人）。用 oneteam_agents {action:"list"} 查看。`)
  }
  throw new ToolError('UNKNOWN_AGENT_ACTION', `未知 action：${action}`, '可用 action：list、update、models、probe、reset。')
}

async function handleProject(args) {
  const action = String(args.action || 'get')
  if (action === 'list') {
    const st = await getState()
    if (!st.projects?.length) return okText('当前没有项目。下一步：oneteam_project {action:"create", name:"项目名", goal:"项目目标"}。')
    return okText(['# OneTeam 项目', ''].concat(st.projects.map((p) => formatProjectBrief(p, p.id === st.activeProjectId))).join('\n\n'))
  }
  if (action === 'create') {
    const fields = pick(args, ['name', 'goal', 'customer', 'cwd', 'budgetUsd', 'maxParallel', 'maxRework', 'taskMaxTurns', 'reviewTimeoutSec'])
    const body = ensureOk(await callBridge('createProject', fields))
    const st = body.state
    const p = (st?.projects || []).find((x) => x.id === body.project?.id) || body.project
    return okText([
      `已创建项目 ${p.id} · ${p.name}（status=${p.status}，已成为当前激活项目）。`,
      `- 工作目录：${p.cwd || '—'}`,
      `- 执行参数：maxParallel=${p.maxParallel}｜maxRework=${p.maxRework}｜taskMaxTurns=${p.taskMaxTurns}｜reviewTimeoutSec=${p.reviewTimeoutSec}｜预算=${p.budgetUsd == null ? '未设置' : money(p.budgetUsd)}`,
      '',
      `下一步：oneteam_requirements {action:"analyze", projectId:"${p.id}"} 让产品经理分析需求并撰写 PRD（长耗时：先返回受理回执，随后轮询 oneteam_project {action:"get", projectId:"${p.id}"}）。`,
    ].join('\n'))
  }
  if (action === 'import') {
    const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : ''
    const goal = typeof args.goal === 'string' ? args.goal.trim() : ''
    if (!cwd) throw new ToolError('CWD_REQUIRED', '导入已有项目需要 cwd（已有文件夹的绝对路径）。', '先询问用户要接入哪个项目文件夹，再传 cwd（原始需求放 goal）。')
    if (!goal) throw new ToolError('GOAL_REQUIRED', '导入已有项目需要 goal（这次要在已有项目里做什么）。', '用一句话描述需求；确认需要 PRD 再继续。')
    const fields = pick(args, ['name', 'goal', 'customer', 'cwd', 'budgetUsd', 'maxParallel', 'maxRework', 'taskMaxTurns', 'reviewTimeoutSec'])
    fields.cwd = cwd
    fields.goal = goal
    const body = ensureOk(await callBridge('importProject', fields))
    const st = body.state
    const p = (st?.projects || []).find((x) => x.id === body.project?.id) || body.project
    return okText([
      `已导入已有项目 ${p.id} · ${p.name}（status=${p.status}，已成为当前激活项目）。`,
      `- 工作目录：${p.cwd}（直接在原目录工作，不复制文件，不改动已有源码或文档）。`,
      `- 执行参数：maxParallel=${p.maxParallel}｜maxRework=${p.maxRework}｜taskMaxTurns=${p.taskMaxTurns}｜reviewTimeoutSec=${p.reviewTimeoutSec}｜预算=${p.budgetUsd == null ? '未设置' : money(p.budgetUsd)}`,
      '',
      `下一步：oneteam_requirements {action:"analyze", projectId:"${p.id}"} 让产品经理按 goal 分析需求并写 PRD（长耗时：先返回受理回执，随后轮询 oneteam_project {action:"get", projectId:"${p.id}"} 等待 requirements.status="done"）。已有项目不需要再走建空目录或填一堆项目初始化字段。`,
    ].join('\n'))
  }
  if (action === 'get') {
    const projectId = await resolveProjectId(args.projectId)
    const st = await getState()
    const p = findProject(st, projectId)
    if (!p) throw new ToolError('PROJECT_NOT_FOUND', `项目不存在：${projectId}`, hintForCode('PROJECT_NOT_FOUND'))
    return okText(formatProjectFull(st, p, args.detail === 'full'))
  }
  if (action === 'update') {
    const projectId = await resolveProjectId(args.projectId)
    const patch = isPlainObject(args.patch) ? { ...args.patch } : pick(args, ['name', 'goal', 'customer', 'cwd', 'budgetUsd', 'maxParallel', 'maxRework', 'taskMaxTurns', 'reviewTimeoutSec'])
    if (!Object.keys(patch).length) throw new ToolError('EMPTY_PATCH', '没有可更新的字段。', '可更新字段：name、goal、customer、cwd、budgetUsd、maxParallel、maxRework、taskMaxTurns、reviewTimeoutSec。')
    const body = ensureOk(await callBridge('updateProject', { projectId, patch }))
    const p = findProject(body.state, projectId)
    return okText(`已更新项目 ${projectId}（字段：${Object.keys(patch).join('、')}）。` + (p ? '\n\n' + formatProjectBrief(p, p.id === body.state.activeProjectId) : ''))
  }
  if (action === 'delete') {
    const projectId = await resolveProjectId(args.projectId)
    const body = ensureOk(await callBridge('deleteProject', { projectId }))
    return okText(`已删除项目 ${projectId}。当前激活项目：${body.state?.activeProjectId || '（无）'}。`)
  }
  if (action === 'activate') {
    const projectId = await resolveProjectId(args.projectId)
    const body = ensureOk(await callBridge('setActiveProject', { projectId }))
    return okText(`已将当前激活项目切换为 ${body.activeProjectId || projectId}。后续省略 projectId 的调用默认作用于它。`)
  }
  if (action === 'report') {
    const projectId = await resolveProjectId(args.projectId)
    const body = ensureOk(await callBridge('getReport', { projectId, refresh: args.refresh === true }, { timeoutMs: 60_000 }))
    const lines = [`# OneTeam 项目报告 · ${projectId}`, `- 路径：${body.path || '—'}｜更新：${body.updatedAt || '—'}`, '', cutBlock(body.report || '（报告为空）', 40_000)]
    return okText(lines.join('\n'))
  }
  throw new ToolError('UNKNOWN_PROJECT_ACTION', `未知 action：${action}`, '可用 action：list、get、create、import、update、delete、activate、report。')
}

async function handleRequirements(args) {
  const action = String(args.action || '')
  if (action === 'analyze') {
    const projectId = await resolveProjectId(args.projectId)
    const fields = { projectId }
    if (args.feedback !== undefined && args.feedback !== null && String(args.feedback).trim() !== '') fields.feedback = String(args.feedback)
    return await runLongOp('analyzeRequirements', fields, `产品经理分析需求 / 撰写 PRD · 项目 ${projectId}`)
  }
  if (action === 'cancel') {
    const projectId = await resolveProjectId(args.projectId)
    const body = ensureOk(await callBridge('cancelRequirements', { projectId }))
    return okText(`已请求取消项目 ${projectId} 的需求分析。\n- 返回：${oneLine(JSON.stringify(stripState(body)), 300)}\n- 稍后用 oneteam_project {action:"get", projectId:"${projectId}"} 查看 requirements.status（cancelled）。`)
  }
  if (action === 'confirm') {
    const projectId = await resolveProjectId(args.projectId)
    const fields = { projectId }
    if (args.version !== undefined && args.version !== null) fields.version = args.version
    const body = ensureOk(await callBridge('confirmRequirements', fields))
    const r = body.requirements || findProject(body.state, projectId)?.requirements || {}
    return okText([
      `PRD 已确认：项目 ${projectId}${r.version != null ? ' v' + r.version : ''}，confirmedAt=${r.confirmedAt || '—'}。`,
      `下一步：oneteam_plan {projectId:"${projectId}"} 让总监把已确认的 PRD 拆解成工单（长耗时：先受理，后轮询 oneteam_project {action:"get", projectId:"${projectId}"}）。`,
    ].join('\n'))
  }
  throw new ToolError('UNKNOWN_REQUIREMENTS_ACTION', `未知 action：${action || '（空）'}`, '可用 action：analyze、cancel、confirm。analyze 需要先 oneteam_project {action:"create"}。')
}

async function handlePlan(args) {
  const projectId = await resolveProjectId(args.projectId)
  return await runLongOp('planProject', { projectId }, `总监拆解工单 · 项目 ${projectId}`)
}

async function handleTasks(args) {
  const action = String(args.action || 'list')
  const projectId = await resolveProjectId(args.projectId)
  if (action === 'list') {
    const st = await getState()
    const p = findProject(st, projectId)
    if (!p) throw new ToolError('PROJECT_NOT_FOUND', `项目不存在：${projectId}`, hintForCode('PROJECT_NOT_FOUND'))
    const tasks = p.tasks || []
    if (!tasks.length) return okText(`项目 ${projectId} 暂无工单。先确认 PRD（oneteam_requirements confirm），再 oneteam_plan 或 oneteam_tasks {action:"add"}。`)
    return okText([`# 项目 ${projectId} 的工单（${tasks.length}）`, ''].concat(tasks.map((t) => taskLine(t, args.detail === 'full'))).join('\n'))
  }
  if (action === 'add') {
    const fields = pick(args, ['title', 'description', 'deliverable', 'acceptance', 'assignee', 'complex'])
    if (!fields.title) throw new ToolError('TITLE_REQUIRED', '需要 title（工单标题）。', '示例：oneteam_tasks {action:"add", title:"实现登录页", description:"...", deliverable:"...", acceptance:"...", assignee:"auto"}。')
    const body = ensureOk(await callBridge('addTask', { projectId, ...fields }))
    const p = findProject(body.state, projectId)
    return okText(`已添加工单（项目 ${projectId}）：\n${taskLine(body.task, false)}\n- 项目工单：${taskCounts(p || { tasks: [] })}` + (p ? '\n- ' + nextStepFor(p) : ''))
  }
  if (action === 'update') {
    if (!args.taskId) throw new ToolError('TASK_ID_REQUIRED', '需要 taskId。', '先用 oneteam_project {action:"get", detail:"full"} 或 oneteam_tasks {action:"list"} 查看工单 id。')
    const patch = isPlainObject(args.patch) ? { ...args.patch } : pick(args, ['title', 'description', 'deliverable', 'acceptance', 'assignee', 'complex'])
    if (!Object.keys(patch).length) throw new ToolError('EMPTY_PATCH', '没有可更新的字段。', '可更新字段：title、description、deliverable、acceptance、assignee、complex。')
    const body = ensureOk(await callBridge('updateTask', { projectId, taskId: args.taskId, patch }))
    return okText(`已更新工单（项目 ${projectId}，字段：${Object.keys(patch).join('、')}）：\n${taskLine(body.task, false)}`)
  }
  if (action === 'delete') {
    if (!args.taskId) throw new ToolError('TASK_ID_REQUIRED', '需要 taskId。', '先用 oneteam_project {action:"get"} 查看工单 id。')
    const body = ensureOk(await callBridge('deleteTask', { projectId, taskId: args.taskId }))
    return okText(`已删除工单 ${body.deleted || args.taskId}（项目 ${projectId}）。`)
  }
  if (action === 'retry') {
    if (!args.taskId) throw new ToolError('TASK_ID_REQUIRED', '需要 taskId。', '先用 oneteam_project {action:"get", detail:"full"} 查看失败工单 id。')
    const body = ensureOk(await callBridge('retryTask', { projectId, taskId: args.taskId }))
    return okText(`已请求重试工单 ${args.taskId}（项目 ${projectId}），项目状态：${body.status || '?'}。\n- 稍后用 oneteam_status 或 oneteam_project {action:"get", projectId:"${projectId}"} 观察运行结果。`)
  }
  throw new ToolError('UNKNOWN_TASKS_ACTION', `未知 action：${action}`, '可用 action：list、add、update、delete、retry。')
}

async function handleControl(args) {
  const action = String(args.action || '')
  const map = { start: 'startProject', pause: 'pauseProject', resume: 'resumeProject', cancel: 'cancelProject', final_review: 'finalReviewProject' }
  const bridgeAction = map[action]
  if (!bridgeAction) throw new ToolError('UNKNOWN_CONTROL_ACTION', `未知 action：${action || '（空）'}`, '可用 action：start、pause、resume、cancel、final_review。')
  const projectId = await resolveProjectId(args.projectId)
  const body = ensureOk(await callBridge(bridgeAction, { projectId }))
  const status = body.status || findProject(body.state, projectId)?.status || '?'
  let text
  if (action === 'start') text = `已启动项目 ${projectId}（status=${status}）。调度器在后台并发执行工单；用 oneteam_status 或 oneteam_project {action:"get", projectId:"${projectId}"} 轮询 tasks / runs / events。`
  else if (action === 'pause') text = `已暂停项目 ${projectId}（status=${status}）。正在运行的任务已中止；可用 oneteam_control {action:"resume", projectId:"${projectId}"} 继续。`
  else if (action === 'resume') text = `已恢复项目 ${projectId}（status=${status}）。用 oneteam_status 持续观察。`
  else if (action === 'cancel') text = `已取消项目 ${projectId}（status=${status}）。可在确认无运行任务后新建项目。`
  else text = `已发起项目终验（项目 ${projectId}，status=${status}）。稍后用 oneteam_project {action:"get", projectId:"${projectId}"} 查看 finalReview；验收完成后用 oneteam_project {action:"report", projectId:"${projectId}"} 获取报告。`
  return okText(text)
}

async function callTool(name, args) {
  const handlers = {
    oneteam_status: handleStatus,
    oneteam_agents: handleAgents,
    oneteam_project: handleProject,
    oneteam_requirements: handleRequirements,
    oneteam_plan: handlePlan,
    oneteam_tasks: handleTasks,
    oneteam_control: handleControl,
  }
  const handler = handlers[name]
  if (!handler) return errorText(`未知工具：${name}。可用工具：${Object.keys(handlers).join('、')}。`)
  if (!isPlainObject(args)) return errorText('调用参数必须是 JSON 对象（例如 {}）。')
  try {
    return await handler(args)
  } catch (err) {
    if (err instanceof ToolError || err instanceof BridgeError) return errorText(formatToolError(err))
    debug('tool handler error', err?.stack || String(err))
    return errorText(`OneTeam 调用失败：${err?.message || String(err)}`)
  }
}

// ----------------------------------------------------------------------------
// Tool definitions
// ----------------------------------------------------------------------------

const PROJECT_ID = { type: 'string', description: '项目 id（形如 prj_…）。省略时使用当前激活项目（activeProjectId）。' }
const DETAIL = { type: 'string', enum: ['summary', 'full'], description: '返回详细程度：summary（默认，精简）/ full（含 PRD 正文、工单细则、执行输出、事件）。' }
const AGENT_ID = { type: 'string', description: '成员 id：pm（产品经理）/ codex（第一总监）/ codebuddy / doubao / dsh（备用总监）。用 oneteam_agents {action:"list"} 查看。' }

const TOOLS = [
  {
    name: 'oneteam_status',
    description: '查看 OneTeam 指挥台总览：在线状态、团队（启用/可用/工作量/费用）、项目列表（状态、PRD、计划、工单进度、预算）与下一步建议；同时显示本 MCP 会话的后台长任务（探活/需求分析/拆解）状态。任何操作前后都可先调用它确认现状。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { title: 'OneTeam 总览', readOnlyHint: true },
  },
  {
    name: 'oneteam_agents',
    description: '管理 OneTeam 团队成员（固定 5 个 id：pm / codex / codebuddy / doubao / dsh）。action=list 查看身份、所选模型与运行时；action=models 查看指定成员所在引擎的真实可选模型目录；update 修改 name/title/department/expertise/persona/enabled/isDirector/model/llmProvider（model="" 恢复默认；DSH 需同时给 llmProvider；保存时按实时目录校验）；probe 测试某成员当前模型连通性（长耗时：先受理后轮询 oneteam_status）；reset 恢复默认身份与模型（有任务运行时会失败）。约束：产品经理不能当总监；至少保留一位启用总监；有任务的成员不能停用。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'update', 'models', 'probe', 'reset'], description: 'list（默认）/ update / models / probe / reset' },
        agentId: AGENT_ID,
        detail: DETAIL,
        name: { type: 'string', description: 'update：显示名（≤40 字）' },
        title: { type: 'string', description: 'update：职位（≤80 字）' },
        department: { type: 'string', description: 'update：部门（≤80 字）' },
        expertise: { type: 'array', items: { type: 'string' }, description: 'update：擅长领域标签数组（也接受逗号分隔字符串），至少一个。' },
        persona: { type: 'string', description: 'update：工作准则 / persona（≤4000 字）' },
        enabled: { type: 'boolean', description: 'update：是否启用' },
        isDirector: { type: 'boolean', description: 'update：是否为项目总监（pm 不可设为 true；设为 true 会自动启用）' },
        model: { type: 'string', description: 'update：该 Agent 使用的模型 id（来自 action:"models" 的 id；空字符串=引擎默认/继承）。Codex 默认 gpt-6.3-astra。' },
        llmProvider: { type: 'string', description: 'update：仅 DSH 成员（pm / dsh）使用；与 model 组成路由 provider/model，来自 action:"models" 的 provider。其它引擎忽略。' },
      },
    },
    annotations: { title: 'OneTeam 团队成员', readOnlyHint: false },
  },
  {
    name: 'oneteam_project',
    description: '管理 OneTeam 项目。action=list 列出项目；get 查看项目详情（summary 默认；detail:"full" 返回 PRD 正文、工单交付物/验收标准/验收结果、执行报告、事件）；create 从零创建项目（必填 name、goal；可选 customer、cwd、budgetUsd、maxParallel 1-3、maxRework 0-3、taskMaxTurns 2-120 默认 40、reviewTimeoutSec 60-3600）；import 直接接入用户已有项目文件夹（必填 cwd=已有文件夹绝对路径、goal=这次要做的事；name 可选默认取文件夹名；可选 budgetUsd 等执行参数；直接在原目录工作，不复制文件、不建空白项目、不改已有源码）；update 修改字段（传 patch 对象或顶层字段）；delete 删除（运行中不可删）；activate 设为当前激活项目；report 生成/读取项目报告（refresh:true 强制重写）。已有项目优先用 import，下一步调用 oneteam_requirements analyze。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'create', 'import', 'update', 'delete', 'activate', 'report'], description: 'list / get / create / import / update / delete / activate / report' },
        projectId: PROJECT_ID,
        detail: DETAIL,
        name: { type: 'string', description: 'create 必填 / import 可选（默认取已有文件夹名）/ update：项目名称（≤80 字）' },
        goal: { type: 'string', description: 'create 与 import 必填 / update：项目目标或这次需求（≤12000 字）' },
        customer: { type: 'string', description: '客户名称' },
        cwd: { type: 'string', description: '工作目录（绝对路径）。create 省略时默认 ~/OneTeamWorkspace；import 必填，必须是已存在的文件夹（空文件夹不行，同一文件夹不能重复接入）' },
        budgetUsd: { type: ['number', 'null'], description: '预算（美元，>0；null 表示清除预算）' },
        maxParallel: { type: 'integer', minimum: 1, maximum: 3, description: '并行执行上限（1-3）' },
        maxRework: { type: 'integer', minimum: 0, maximum: 3, description: '单工单最大返工次数（0-3）' },
        taskMaxTurns: { type: 'integer', minimum: 2, maximum: 120, description: '每个工单执行者的最大轮次（默认 40，建议 ≥40）' },
        reviewTimeoutSec: { type: 'integer', minimum: 60, maximum: 3600, description: '单次验收超时秒数（60-3600）' },
        patch: { type: 'object', description: 'update：要修改字段的对象（等价于把字段直接放在顶层）' },
        refresh: { type: 'boolean', description: 'report：true 强制重新生成报告' },
      },
    },
    annotations: { title: 'OneTeam 项目', readOnlyHint: false },
  },
  {
    name: 'oneteam_requirements',
    description: 'PRD 需求阶段。analyze：让产品经理（pm）分析项目目标并撰写 PRD（长耗时：先返回受理回执，随后轮询 oneteam_project {action:"get"} 直到 requirements.status="done"）；feedback 可带客户补充/修改意见（修订版）。confirm：由客户确认当前 PRD（可传 version 校验最新版本；PRD 必须 status="done" 且非 stale）。cancel：取消进行中的需求分析。流程硬门控：create → analyze → confirm → plan/start。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['analyze', 'confirm', 'cancel'], description: 'analyze / confirm / cancel' },
        projectId: PROJECT_ID,
        feedback: { type: 'string', description: 'analyze：客户补充或修改意见；新一轮分析会生成新版本 PRD（旧确认失效）' },
        version: { type: 'integer', description: 'confirm：要确认的 PRD 版本号（建议先 get 查看 requirements.version）' },
      },
    },
    annotations: { title: 'OneTeam 需求分析（PRD）', readOnlyHint: false },
  },
  {
    name: 'oneteam_plan',
    description: '让总监基于已确认的 PRD 拆解项目计划并生成工单（长耗时：先返回受理回执，随后轮询 oneteam_project {action:"get"} 直到 plan.status="done" 且 tasks 出现）。前置条件：PRD 已由客户确认（oneteam_requirements confirm）、未过期（stale=false），且项目还没有工单。若拆解失败可重试本工具。',
    inputSchema: { type: 'object', properties: { projectId: PROJECT_ID } },
    annotations: { title: 'OneTeam 总监拆解工单', readOnlyHint: false },
  },
  {
    name: 'oneteam_tasks',
    description: '管理项目工单。list 查看全部工单；add 手工添加（必填 title；description、deliverable、acceptance、assignee="auto" 或 enabled 非产品经理 id（codex/codebuddy/doubao/dsh）、complex 布尔；复杂/架构任务可设 assignee:"codex" 或 complex:true 交给第一总监）；update 修改工单字段（需 taskId）；delete 删除；retry 将 failed/blocked/cancelled 工单重新排队。注意：只有 PRD 已确认才能 add；项目 running/finalizing 或工单执行中不能改；planning/需求分析中不能改。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'update', 'delete', 'retry'], description: 'list / add / update / delete / retry' },
        projectId: PROJECT_ID,
        taskId: { type: 'string', description: '工单 id（形如 tsk_…）：update / delete / retry 必填' },
        detail: DETAIL,
        title: { type: 'string', description: '工单标题（≤120 字）' },
        description: { type: 'string', description: '工单描述/上下文' },
        deliverable: { type: 'string', description: '期望交付物' },
        acceptance: { type: 'string', description: '验收标准（逐条可验证）' },
        assignee: { type: 'string', description: '负责人："auto"（按专长路由）或启用中的非产品经理成员 id：codex / codebuddy / doubao / dsh' },
        complex: { type: 'boolean', description: '是否为高难/架构级任务（可由第一总监 Codex 承接）' },
        patch: { type: 'object', description: 'update：要修改字段的对象（等价于把字段放顶层）' },
      },
    },
    annotations: { title: 'OneTeam 工单', readOnlyHint: false },
  },
  {
    name: 'oneteam_control',
    description: '控制项目执行。start：启动项目（需 PRD 已确认且至少 1 个工单；调度器异步并发执行，随后轮询状态）；pause：暂停运行中/终验中的项目（中止在跑任务）；resume：恢复已暂停项目；cancel：取消项目；final_review：所有工单已完成（或可终验）后发起总监终验。完成后用 oneteam_project {action:"report"} 读报告。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['start', 'pause', 'resume', 'cancel', 'final_review'], description: 'start / pause / resume / cancel / final_review' },
        projectId: PROJECT_ID,
      },
    },
    annotations: { title: 'OneTeam 项目控制', readOnlyHint: false },
  },
]

const SERVER_INSTRUCTIONS = [
  'OneTeam：DeepSeek Harness 里的多 Agent 软件公司指挥台（产品经理 → 总监拆解 → 工单执行 → 逐单验收 → 项目终验 → 报告）。',
  '标准流程：oneteam_status 总览 → 新建项目用 oneteam_project {action:"create", name, goal}；用户已有项目文件夹则用 oneteam_project {action:"import", cwd:"已有文件夹绝对路径", goal:"需求"}（不复制文件，直接在原目录工作，name 可省）→ oneteam_requirements {action:"analyze"}（长耗时，先受理）→ 轮询 oneteam_project {action:"get"} 等待 requirements.status="done" → 阅读 PRD → oneteam_requirements {action:"confirm", version} → oneteam_plan → 轮询直到 tasks 出现 → 可选 oneteam_tasks 调整 → oneteam_control {action:"start"} → 轮询 oneteam_status / oneteam_project get。',
  'analyze、plan、probe 是长耗时操作：工具会先返回“已受理 + 操作 id”，不要重复提交；之后用 oneteam_status 的“后台操作”或 oneteam_project get 查看结果。',
  '省略 projectId 时作用于当前激活项目。角色 id 固定：pm/codex/codebuddy/doubao/dsh。工单 assignee 可为 auto 或已启用的非产品经理成员。',
  '数据由正在运行的 DeepSeek Harness 中的 dsh-oneteam 插件持有；若报 BRIDGE_* 错误，提示用户先启动 DSH 并打开左侧 OneTeam 面板。',
].join('\n')

// ----------------------------------------------------------------------------
// JSON-RPC stdio loop
// ----------------------------------------------------------------------------

function writeMessage(msg) {
  try { process.stdout.write(JSON.stringify(msg) + '\n') } catch (err) { debug('stdout write failed', err?.message || String(err)) }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return
  const { id, method, params } = msg
  if (typeof method !== 'string') return
  if (id === undefined || id === null) {
    // Notification (notifications/initialized, notifications/cancelled, ...): no response.
    debug('notification', method)
    return
  }
  try {
    let result
    if (method === 'initialize') {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : '2025-06-18'
      result = {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: SERVER_INSTRUCTIONS,
      }
    } else if (method === 'ping') {
      result = {}
    } else if (method === 'tools/list') {
      result = { tools: TOOLS }
    } else if (method === 'tools/call') {
      const name = params && typeof params.name === 'string' ? params.name : ''
      const args = params && params.arguments !== undefined && params.arguments !== null ? params.arguments : {}
      result = await callTool(name, args)
    } else if (method === 'resources/list') {
      result = { resources: [] }
    } else if (method === 'prompts/list') {
      result = { prompts: [] }
    } else {
      writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
      return
    }
    writeMessage({ jsonrpc: '2.0', id, result })
  } catch (err) {
    debug('handleMessage failed', err?.stack || String(err))
    writeMessage({ jsonrpc: '2.0', id, error: { code: -32603, message: err?.message || String(err) } })
  }
}

let stdinClosed = false
let inflight = 0

function exitAfterFlush(code = 0) {
  let exited = false
  const finish = () => {
    if (exited) return
    exited = true
    process.exit(code)
  }
  try { process.stdout.write('', finish) } catch { finish() }
  // Safety net: if the host closed the pipe (callback never fires) still exit promptly.
  setTimeout(finish, 1000)
}

function maybeExit() {
  if (stdinClosed && inflight === 0) exitAfterFlush(0)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const text = String(line || '').trim()
  if (!text) return
  let msg
  try { msg = JSON.parse(text) } catch {
    writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  inflight += 1
  Promise.resolve(handleMessage(msg))
    .catch((err) => debug('message loop error', err?.message || String(err)))
    .finally(() => { inflight -= 1; maybeExit() })
})
rl.on('close', () => {
  stdinClosed = true
  if (inflight === 0) exitAfterFlush(0)
  // Let in-flight quick responses flush, but never hang on background long calls.
  setTimeout(() => exitAfterFlush(0), 1500).unref?.()
})
process.stdin.on('error', (err) => debug('stdin error', err?.message || String(err)))
process.stdout.on('error', (err) => { debug('stdout error', err?.message || String(err)); process.exit(0) })
process.on('uncaughtException', (err) => debug('uncaughtException', err?.stack || String(err)))
process.on('unhandledRejection', (err) => debug('unhandledRejection', err?.stack || String(err)))
process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))

debug(`started v${SERVER_VERSION}; bridge file=${bridgeFilePath()}; grace=${GRACE_MS}ms`)
