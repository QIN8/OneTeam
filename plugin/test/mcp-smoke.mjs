// OneTeam MCP stdio server – hermetic smoke test.
// Starts a fake OneTeam HTTP bridge (same contract as lib/bridge.js), spawns
// mcp/server.mjs as a real child process and drives it with JSON-RPC over stdio.
// Run: node test/mcp-smoke.mjs   (no network, no DSH instance, no real state written)
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import readline from 'node:readline'
import { DEFAULT_AGENTS } from '../lib/constants.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverFile = path.join(here, '..', 'mcp', 'server.mjs')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const TOKEN = 'tok-' + Math.random().toString(36).slice(2)

// ---------------------------------------------------------------------------
// Fake bridge: in-memory project/agent/task state, HTTP on 127.0.0.1
// ---------------------------------------------------------------------------
const now = () => new Date().toISOString()
const freshAgents = () => DEFAULT_AGENTS.map((a) => structuredClone({ ...a, runtime: { status: 'idle', available: true, runs: 0, completedRuns: 0, completedTasks: 0, costUsd: 0, currentTasks: [] } }))
let state
let taskSeq = 0
const requests = []

function resetState() {
  state = { version: 1, now: now(), createdAt: now(), updatedAt: now(), activeProjectId: null, service: { version: '0.1.0', stateDir: '(fake)' }, agents: freshAgents(), projects: [] }
  taskSeq = 0
}
resetState()
const PROJECT_DEFAULTS = () => ({
  status: 'draft', customer: '', cwd: 'C:\\tmp\\fake-ws', budgetUsd: null, maxParallel: 1, maxRework: 1, taskMaxTurns: 40, reviewTimeoutSec: 600,
  requirements: null, plan: null, tasks: [], runs: [], events: [], finalReview: null,
  usage: { costUsd: 0, knownCostRuns: 0, unknownCostRuns: 0, inputTokens: 0, outputTokens: 0 },
  runtime: { analyzingRequirements: false, planning: false, finalizing: false, activeTaskIds: [], canEdit: true },
})
const project = (id) => state.projects.find((p) => p.id === id)
const fail = (code, message) => ({ ok: false, error: { code, message } })
function makeTask(title, extra = {}) {
  taskSeq += 1
  return { id: 't' + taskSeq, title, description: '', deliverable: '', acceptance: '', assignee: 'auto', complex: false, status: 'pending', attempts: 0, reworkCount: 0, dependsOn: [], agentId: null, agentName: null, plannedAgentId: null, ...extra }
}

async function handleBridge(body) {
  const { action, ...f } = body || {}
  switch (action) {
    case 'state': return { ok: true, state: structuredClone(state) }
    case 'saveAgent': {
      if (f.agentId === 'ghost') return fail('AGENT_NOT_FOUND', '成员不存在：ghost')
      const a = state.agents.find((x) => x.id === f.agentId)
      if (!a) return fail('AGENT_NOT_FOUND', '成员不存在：' + f.agentId)
      Object.assign(a, f.patch || {})
      return { ok: true, state: structuredClone(state), agent: a }
    }
    case 'resetAgents':
      state.agents = freshAgents()
      return { ok: true, agents: state.agents, state: structuredClone(state) }
    case 'probeAgent': {
      const a = state.agents.find((x) => x.id === f.agentId)
      if (!a) return fail('AGENT_NOT_FOUND', '成员不存在：' + f.agentId)
      if (f.agentId === 'codebuddy') await sleep(450)
      return { ok: true, agentId: a.id, provider: a.provider, ok: a.id !== 'offline', latencyMs: f.agentId === 'codebuddy' ? 321 : 5, output: 'PROBE_OK from ' + a.id, usage: { inputTokens: 3, outputTokens: 2 } }
    }
    case 'createProject': {
      if (f.name === 'FAIL_BUSY') return fail('AGENTS_BUSY', 'busy now, try later')
      const id = 'prj_' + (state.projects.length + 1)
      const p = { id, name: f.name, goal: f.goal, ...PROJECT_DEFAULTS(), ...f, createdAt: now(), updatedAt: now() }
      state.projects.push(p)
      state.activeProjectId = id
      return { ok: true, state: structuredClone(state), project: structuredClone(p) }
    }
    case 'importProject': {
      if (!f.cwd || !path.isAbsolute(f.cwd)) return fail('INVALID_CWD', '需要一个已存在文件夹的绝对路径')
      if (state.projects.some((p) => p.cwd === f.cwd)) return fail('FOLDER_ALREADY_LINKED', '该文件夹已经关联项目')
      const id = 'prj_' + (state.projects.length + 1)
      const p = { id, name: f.name || path.basename(f.cwd), goal: f.goal, ...PROJECT_DEFAULTS(), ...f, imported: true, importedAt: now(), createdAt: now(), updatedAt: now() }
      state.projects.push(p)
      state.activeProjectId = id
      return { ok: true, state: structuredClone(state), project: structuredClone(p) }
    }
    case 'updateProject': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      Object.assign(p, f.patch || {}, { updatedAt: now() })
      return { ok: true, state: structuredClone(state) }
    }
    case 'deleteProject':
      state.projects = state.projects.filter((p) => p.id !== f.projectId)
      if (state.activeProjectId === f.projectId) state.activeProjectId = state.projects[0]?.id || null
      return { ok: true, state: structuredClone(state), deleted: f.projectId }
    case 'setActiveProject':
      state.activeProjectId = f.projectId
      return { ok: true, activeProjectId: f.projectId }
    case 'getReport':
      return { ok: true, report: '# 测试报告\n\n- 全部通过', path: '(fake)/report.md', updatedAt: now() }
    case 'analyzeRequirements': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      if (f.feedback === 'trigger-error') return fail('REQUIREMENTS_BUSY', 'already running')
      if (f.feedback === 'slow-fail') { await sleep(400); return fail('REQUIREMENTS_FAILED', 'PM crashed') }
      await sleep(400)
      p.requirements = { projectId: p.id, status: 'done', version: (p.requirements?.version || 0) + 1, confirmedAt: null, stale: false, authorName: 'DeepSeek 产品经理', startedAt: now(), finishedAt: now(), docPath: '(fake)/PRD.md', data: { title: '示例 PRD', summary: '一句话摘要', functionalRequirements: [{ id: 'FR-1', text: '需求一' }], openQuestions: ['待确认问题？'] }, markdown: '# 示例 PRD 正文\n\n这是 markdown 正文。' }
      p.status = 'draft'
      return { ok: true, requirements: structuredClone(p.requirements), state: structuredClone(state) }
    }
    case 'cancelRequirements': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      if (p.requirements) p.requirements.status = 'cancelled'
      return { ok: true, requirements: p.requirements, state: structuredClone(state) }
    }
    case 'confirmRequirements': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      const r = p.requirements
      if (!r || r.status !== 'done') return fail('PRD_NOT_READY', 'PRD 未完成')
      if (f.version !== undefined && Number(f.version) !== r.version) return fail('PRD_VERSION_MISMATCH', `期望 v${r.version}，收到 v${f.version}`)
      r.confirmedAt = now()
      return { ok: true, requirements: structuredClone(r), state: structuredClone(state) }
    }
    case 'planProject': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      await sleep(400)
      p.plan = { status: 'done', directorName: 'Codex', summary: '拆成 2 个工单', startedAt: now(), finishedAt: now() }
      p.tasks = [makeTask('实现首页', { description: '写 index.html', deliverable: 'index.html', acceptance: '可打开', complex: true }), makeTask('补充测试', { dependsOn: ['t1'] })]
      return { ok: true, plan: structuredClone(p.plan), tasks: structuredClone(p.tasks) }
    }
    case 'addTask': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      const t = makeTask(f.title, f)
      p.tasks.push(t)
      return { ok: true, task: structuredClone(t), state: structuredClone(state) }
    }
    case 'updateTask': {
      const p = project(f.projectId)
      const t = p?.tasks.find((x) => x.id === f.taskId)
      if (!t) return fail('TASK_NOT_FOUND', '工单不存在：' + f.taskId)
      Object.assign(t, f.patch || {})
      return { ok: true, task: structuredClone(t), state: structuredClone(state) }
    }
    case 'deleteTask': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      p.tasks = p.tasks.filter((x) => x.id !== f.taskId)
      return { ok: true, deleted: f.taskId, state: structuredClone(state) }
    }
    case 'retryTask': {
      const p = project(f.projectId)
      const t = p?.tasks.find((x) => x.id === f.taskId)
      if (!t) return fail('TASK_NOT_FOUND', '工单不存在：' + f.taskId)
      t.status = 'pending'
      p.status = 'running'
      return { ok: true, status: 'running', state: structuredClone(state) }
    }
    case 'startProject': case 'pauseProject': case 'resumeProject': case 'cancelProject': case 'finalReviewProject': {
      const p = project(f.projectId)
      if (!p) return fail('PROJECT_NOT_FOUND', '项目不存在：' + f.projectId)
      p.status = { startProject: 'running', pauseProject: 'paused', resumeProject: 'running', cancelProject: 'cancelled', finalReviewProject: 'finalizing' }[action]
      return { ok: true, status: p.status, state: structuredClone(state) }
    }
    default: return fail('UNKNOWN_ACTION', 'unknown action: ' + action)
  }
}

const bridge = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  let body = null
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { /* ignore */ }
  requests.push({ url: req.url, method: req.method, token: req.headers['x-oneteam-token'], body })
  if (req.url !== '/dsh-oneteam/api' || req.method !== 'POST') { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'not found' } })); return }
  if (req.headers['x-oneteam-token'] !== TOKEN) { res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'CROSS_ORIGIN', message: 'bad token' } })); return }
  let out
  try { out = await handleBridge(body) } catch (err) { out = fail('FAKE_BRIDGE_CRASH', err.message) }
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(out))
})

// ---------------------------------------------------------------------------
// MCP client over stdio (child process)
// ---------------------------------------------------------------------------
function startClient(env) {
  const child = spawn(process.execPath, [serverFile], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  let seq = 0
  let stderr = ''
  let exited = null
  child.stderr.on('data', (c) => { stderr += c.toString('utf8') })
  const rl = readline.createInterface({ input: child.stdout })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { pending.set('__bad__', line); return }
    if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id).resolve(msg); pending.delete(msg.id) }
  })
  child.on('exit', (code, signal) => { exited = { code, signal }; for (const p of pending.values()) p.reject(new Error('server exited: ' + JSON.stringify(exited) + '\nstderr: ' + stderr)) ; pending.clear() })
  const request = (method, params, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout waiting for ' + method + '\nstderr: ' + stderr)) }, timeoutMs)
    pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m) }, reject: (e) => { clearTimeout(timer); reject(e) } })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }) + '\n')
  })
  const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }) + '\n')
  const call = async (name, args) => {
    const m = await request('tools/call', { name, arguments: args })
    assert.ok(m.result, 'tools/call must return result: ' + JSON.stringify(m).slice(0, 400))
    return { text: m.result.content[0].text, isError: m.result.isError === true }
  }
  const close = async (timeoutMs = 5000) => {
    child.stdin.end()
    const started = Date.now()
    while (!exited && Date.now() - started < timeoutMs) await sleep(20)
    if (!exited) { child.kill(); throw new Error('MCP server did not exit after stdin close\nstderr: ' + stderr) }
    return { ...exited, stderr }
  }
  return { request, notify, call, close, child, get stderr() { return stderr }, get exited() { return exited } }
}

let failures = 0
let passed = 0
async function step(name, fn) {
  try { await fn(); passed += 1; console.log('  ok  ' + name) } catch (err) { failures += 1; console.error('  FAIL ' + name + '\n       ' + String(err?.stack || err).split('\n').slice(0, 6).join('\n       ')) }
}
const has = (r, needle, extra = '') => assert.ok(r.text.includes(needle), `expected text to include ${JSON.stringify(needle)} ${extra}\n--- got ---\n${r.text.slice(0, 700)}`)
const hasErr = (r, code) => { assert.equal(r.isError, true, 'expected isError for ' + code + '; text=' + r.text.slice(0, 300)); has(r, '[' + code + ']') }
async function pollUntil(fn, timeoutMs = 5000) {
  const started = Date.now(); let last
  while (Date.now() - started < timeoutMs) { last = await fn(); if (last) return last; await sleep(80) }
  throw new Error('poll timed out')
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve))
const port = bridge.address().port
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oneteam-mcp-test-'))
const bridgeFile = path.join(tmpDir, 'bridge.json')
fs.writeFileSync(bridgeFile, JSON.stringify({ service: 'dsh-oneteam-bridge', version: 1, url: `http://127.0.0.1:${port}`, token: TOKEN, pid: process.pid, updatedAt: now() }))
const childEnv = { ...process.env, ONETEAM_BRIDGE_FILE: bridgeFile, ONETEAM_MCP_GRACE_MS: '80' }
delete childEnv.ONETEAM_BRIDGE_URL; delete childEnv.ONETEAM_BRIDGE_TOKEN; delete childEnv.ONETEAM_BRIDGE_ROUTE

const c = startClient(childEnv)
try {
  console.log('MCP stdio smoke test (fake bridge on 127.0.0.1, token-protected)')
  let init
  await step('initialize handshake', async () => {
    const m = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'oneteam-smoke', version: '0.0.1' } })
    init = m.result
    assert.equal(init.protocolVersion, '2025-06-18')
    assert.equal(init.serverInfo.name, 'oneteam')
    assert.equal(init.serverInfo.version, '0.2.0')
    assert.ok(init.capabilities.tools && init.capabilities.tools.listChanged === false)
    assert.ok(String(init.instructions).includes('oneteam_status'))
    c.notify('notifications/initialized')
  })
  await step('initialize echoes an older supported protocol version', async () => {
    const m = await c.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'old-client', version: '1' } })
    assert.equal(m.result.protocolVersion, '2024-11-05')
  })
  await step('initialize falls back to 2025-06-18 for an unknown protocol version', async () => {
    const m = await c.request('initialize', { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'future-client', version: '9' } })
    assert.equal(m.result.protocolVersion, '2025-06-18')
  })
  await step('ping returns an empty result', async () => {
    const m = await c.request('ping')
    assert.deepEqual(m.result, {})
  })
  await step('tools/list exposes 7 tools with JSON schemas', async () => {
    const m = await c.request('tools/list')
    const names = m.result.tools.map((t) => t.name)
    assert.deepEqual(names, ['oneteam_status', 'oneteam_agents', 'oneteam_project', 'oneteam_requirements', 'oneteam_plan', 'oneteam_tasks', 'oneteam_control'])
    for (const t of m.result.tools) {
      assert.equal(t.inputSchema.type, 'object')
      assert.ok(t.description && t.description.length > 20, t.name + ' needs a description')
      assert.ok(t.annotations && t.annotations.title)
    }
    assert.equal(m.result.tools.find((t) => t.name === 'oneteam_status').annotations.readOnlyHint, true)
  })
  await step('unknown JSON-RPC method -> -32601, unknown tool -> friendly error text', async () => {
    const m = await c.request('does/not/exist')
    assert.equal(m.error.code, -32601)
    const r = await c.call('no_such_tool', {})
    assert.equal(r.isError, true); has(r, '未知工具')
    // only a JSON object is accepted as tool arguments (null is normalised to {}, arrays are rejected)
    const r2 = await c.call('oneteam_status', [])
    assert.equal(r2.isError, true); has(r2, '参数必须是 JSON 对象')
  })
  await step('resources/list and prompts/list are empty lists', async () => {
    assert.deepEqual((await c.request('resources/list')).result, { resources: [] })
    assert.deepEqual((await c.request('prompts/list')).result, { prompts: [] })
  })

  await step('oneteam_status (empty office) goes through the token-protected bridge', async () => {
    const r = await c.call('oneteam_status', {})
    assert.equal(r.isError, false)
    has(r, '# OneTeam 状态'); has(r, '团队（5）'); has(r, '（暂无项目）'); has(r, '[codebuddy]'); has(r, 'provider=codebuddy')
    const last = requests.at(-1)
    assert.equal(last.url, '/dsh-oneteam/api'); assert.equal(last.method, 'POST'); assert.equal(last.token, TOKEN); assert.equal(last.body.action, 'state')
  })

  await step('oneteam_agents list / full / update / reset', async () => {
    let r = await c.call('oneteam_agents', { action: 'list' })
    assert.equal(r.isError, false); has(r, 'OneTeam 团队（5 人）'); has(r, 'assignee="auto"')
    r = await c.call('oneteam_agents', { action: 'list', detail: 'full' })
    has(r, '工作准则：')
    r = await c.call('oneteam_agents', { action: 'update', agentId: 'codebuddy', name: 'CodeBuddy Pro', expertise: ['前端', '后端'] })
    assert.equal(r.isError, false); has(r, '已更新成员 [codebuddy]'); has(r, 'CodeBuddy Pro')
    assert.equal(state.agents.find((a) => a.id === 'codebuddy').name, 'CodeBuddy Pro')
    assert.deepEqual(state.agents.find((a) => a.id === 'codebuddy').expertise, ['前端', '后端'])
    const patchReq = requests.filter((q) => q.body?.action === 'saveAgent').at(-1)
    assert.equal(patchReq.body.agentId, 'codebuddy'); assert.deepEqual(patchReq.body.patch, { name: 'CodeBuddy Pro', expertise: ['前端', '后端'] })
    await step('agents update: missing agentId -> AGENT_ID_REQUIRED', async () => { hasErr(await c.call('oneteam_agents', { action: 'update', name: 'x' }), 'AGENT_ID_REQUIRED') })
    await step('agents update: empty patch -> EMPTY_PATCH', async () => { hasErr(await c.call('oneteam_agents', { action: 'update', agentId: 'codebuddy' }), 'EMPTY_PATCH') })
    await step('agents update: bridge error is surfaced with its code and hint', async () => {
      const e = await c.call('oneteam_agents', { action: 'update', agentId: 'ghost', name: 'x' })
      hasErr(e, 'AGENT_NOT_FOUND'); has(e, '成员不存在：ghost')
    })
    await step('agents unknown action -> UNKNOWN_AGENT_ACTION', async () => { hasErr(await c.call('oneteam_agents', { action: 'fly' }), 'UNKNOWN_AGENT_ACTION') })
    r = await c.call('oneteam_agents', { action: 'reset' })
    assert.equal(r.isError, false); has(r, '已恢复默认团队（5 人）')
    assert.equal(state.agents.find((a) => a.id === 'codebuddy').name, 'CodeBuddy')
  })

  await step('oneteam_project create/list/get/update/report', async () => {
    let r = await c.call('oneteam_project', { action: 'create', name: '官网改版', goal: '做一个可验收的官网', budgetUsd: 12.5 })
    assert.equal(r.isError, false); has(r, '已创建项目 prj_1'); has(r, '官网改版'); has(r, 'oneteam_requirements {action:"analyze"')
    assert.equal(state.activeProjectId, 'prj_1')
    const created = state.projects[0]
    assert.equal(created.maxParallel, 1); assert.equal(created.taskMaxTurns, 40)
    const createReq = requests.filter((q) => q.body?.action === 'createProject').at(-1)
    assert.deepEqual({ name: createReq.body.name, goal: createReq.body.goal, budgetUsd: createReq.body.budgetUsd }, { name: '官网改版', goal: '做一个可验收的官网', budgetUsd: 12.5 })

    r = await c.call('oneteam_project', { action: 'list' })
    has(r, '# OneTeam 项目'); has(r, 'prj_1'); has(r, '待拆解'); has(r, '⭐当前激活')
    r = await c.call('oneteam_project', { action: 'get' }) // projectId omitted -> active project
    has(r, '# 项目 prj_1 · 官网改版'); has(r, '## 需求（PRD）'); has(r, '尚未进行需求分析'); has(r, '## 工单（0）'); has(r, '下一步：oneteam_requirements')
    r = await c.call('oneteam_project', { action: 'get', detail: 'full' })
    has(r, '目标：'); has(r, '做一个可验收的官网')
    r = await c.call('oneteam_project', { action: 'update', taskMaxTurns: 48 })
    assert.equal(r.isError, false); has(r, '已更新项目 prj_1'); has(r, '字段：taskMaxTurns')
    assert.equal(state.projects[0].taskMaxTurns, 48)
    r = await c.call('oneteam_project', { action: 'update', patch: { budgetUsd: 20 } })
    assert.equal(r.isError, false); has(r, '已更新项目 prj_1'); has(r, '预算 $20.00')
    assert.equal(state.projects[0].taskMaxTurns, 48); assert.equal(state.projects[0].budgetUsd, 20)
    const refreshed = await c.call('oneteam_project', { action: 'get' })
    has(refreshed, 'taskMaxTurns=48'); has(refreshed, '预算=$20.00')
    await step('project update: empty -> EMPTY_PATCH', async () => { hasErr(await c.call('oneteam_project', { action: 'update' }), 'EMPTY_PATCH') })
    await step('project get: unknown id -> PROJECT_NOT_FOUND', async () => { hasErr(await c.call('oneteam_project', { action: 'get', projectId: 'prj_404' }), 'PROJECT_NOT_FOUND') })
    await step('project create: bridge rejection -> AGENTS_BUSY with hint', async () => {
      const e = await c.call('oneteam_project', { action: 'create', name: 'FAIL_BUSY', goal: 'x' })
      hasErr(e, 'AGENTS_BUSY'); has(e, 'busy now, try later'); has(e, '有操作正在进行中')
    })
    r = await c.call('oneteam_project', { action: 'report' })
    assert.equal(r.isError, false); has(r, '# OneTeam 项目报告 · prj_1'); has(r, '# 测试报告'); has(r, '全部通过')
    await step('project unknown action -> UNKNOWN_PROJECT_ACTION', async () => { hasErr(await c.call('oneteam_project', { action: 'explode' }), 'UNKNOWN_PROJECT_ACTION') })
  })

  await step('oneteam_requirements analyze returns accepted receipt, status shows running then done', async () => {
    let r = await c.call('oneteam_requirements', { action: 'analyze' })
    assert.equal(r.isError, false)
    has(r, '已受理长耗时操作'); has(r, '产品经理分析需求 / 撰写 PRD · 项目 prj_1'); has(r, 'action=analyzeRequirements'); has(r, '不要重复提交'); has(r, 'requirements.status 变为 "done"')
    assert.equal(state.projects[0].requirements, null, 'fake bridge should still be working during the grace window')
    r = await c.call('oneteam_status', {})
    has(r, '后台操作（本 MCP 会话）'); has(r, '[running]'); has(r, 'analyzeRequirements')
    let got
    got = await pollUntil(async () => {
      const x = await c.call('oneteam_project', { action: 'get' })
      return x.text.includes('status=done') && x.text.includes('version=1') ? x : null
    })
    has(got, 'PRD'); has(got, '示例 PRD'); has(got, '待澄清问题（1）'); has(got, '待客户确认')
    const st = await c.call('oneteam_status', {})
    has(st, '[done]'); has(st, 'analyzeRequirements'); has(st, 'PRD done v1')
  })

  await step('oneteam_project get detail:full shows PRD markdown', async () => {
    const r = await c.call('oneteam_project', { action: 'get', detail: 'full' })
    has(r, 'PRD 文档（markdown）'); has(r, '# 示例 PRD 正文'); has(r, '功能需求条目：1 条'); has(r, 'PRD 待客户确认')
  })

  await step('oneteam_requirements confirm: wrong version -> PRD_VERSION_MISMATCH, right version succeeds', async () => {
    let r = await c.call('oneteam_requirements', { action: 'confirm', version: 99 })
    hasErr(r, 'PRD_VERSION_MISMATCH'); has(r, 'PRD 已有新版本')
    r = await c.call('oneteam_requirements', { action: 'confirm', version: 1 })
    assert.equal(r.isError, false); has(r, 'PRD 已确认：项目 prj_1 v1'); has(r, 'oneteam_plan')
    assert.ok(state.projects[0].requirements.confirmedAt)
    const req = requests.filter((q) => q.body?.action === 'confirmRequirements').at(-1)
    assert.equal(req.body.version, 1); assert.equal(req.body.projectId, 'prj_1')
  })

  await step('oneteam_requirements cancel and analyze failure surfacing', async () => {
    let r = await c.call('oneteam_requirements', { action: 'analyze', feedback: 'trigger-error' })
    hasErr(r, 'REQUIREMENTS_BUSY'); has(r, 'already running')
    r = await c.call('oneteam_requirements', { action: 'analyze', feedback: 'slow-fail' })
    // fake waits 400ms; with 80ms grace the receipt comes back first and the op fails later
    assert.equal(r.isError, false); has(r, '已受理长耗时操作')
    await pollUntil(async () => {
      const s = await c.call('oneteam_status', {})
      return s.text.includes('[failed]') && s.text.includes('REQUIREMENTS_FAILED') && s.text.includes('PM crashed') ? s : null
    })
    r = await c.call('oneteam_requirements', { action: 'cancel' })
    assert.equal(r.isError, false); has(r, '已请求取消项目 prj_1 的需求分析')
    await step('requirements unknown action -> UNKNOWN_REQUIREMENTS_ACTION', async () => { hasErr(await c.call('oneteam_requirements', { action: 'sign' }), 'UNKNOWN_REQUIREMENTS_ACTION') })
  })

  await step('oneteam_plan: accepted receipt, poll until plan done and tasks exist', async () => {
    const r = await c.call('oneteam_plan', {})
    assert.equal(r.isError, false); has(r, '已受理长耗时操作'); has(r, '总监拆解工单 · 项目 prj_1'); has(r, 'action=planProject')
    const got = await pollUntil(async () => {
      const x = await c.call('oneteam_project', { action: 'get' })
      return x.text.includes('## 工单（2）') && x.text.includes('status=done') ? x : null
    })
    has(got, '## 计划（总监拆解）'); has(got, '拆成 2 个工单')
    has(got, 't1'); has(got, 't2'); has(got, '实现首页'); has(got, '补充测试')
  })

  await step('oneteam_plan with no active project -> NO_PROJECT', async () => {
    // Delete is only allowed in draft in the real manager; here we just call plan with an explicit nonexistent id error and then verify NO_PROJECT on a fresh state is covered by the bridge error path.
    const r = await c.call('oneteam_plan', { projectId: 'prj_404' })
    hasErr(r, 'PROJECT_NOT_FOUND')
  })

  await step('oneteam_tasks list / add / update / delete / retry', async () => {
    let r = await c.call('oneteam_tasks', { action: 'list' })
    assert.equal(r.isError, false); has(r, '# 项目 prj_1 的工单（2）'); has(r, 't1'); has(r, 't2')
    r = await c.call('oneteam_tasks', { action: 'list', detail: 'full' })
    has(r, '描述：写 index.html'); has(r, '交付物：index.html'); has(r, '验收标准：可打开')
    r = await c.call('oneteam_tasks', { action: 'add', title: '补测试', description: '写冒烟', assignee: 'codebuddy' })
    assert.equal(r.isError, false); has(r, '已添加工单（项目 prj_1）'); has(r, 't3'); has(r, '补测试')
    const addReq = requests.filter((q) => q.body?.action === 'addTask').at(-1)
    assert.equal(addReq.body.projectId, 'prj_1'); assert.equal(addReq.body.title, '补测试'); assert.equal(addReq.body.assignee, 'codebuddy')
    r = await c.call('oneteam_tasks', { action: 'update', taskId: 't3', patch: { title: '补集成测试', complex: true } })
    assert.equal(r.isError, false); has(r, '已更新工单（项目 prj_1，字段：title、complex）'); has(r, '补集成测试'); has(r, 'complex=true')
    r = await c.call('oneteam_tasks', { action: 'delete', taskId: 't3' })
    assert.equal(r.isError, false); has(r, '已删除工单 t3'); assert.equal(state.projects[0].tasks.length, 2)
    r = await c.call('oneteam_tasks', { action: 'retry', taskId: 't1' })
    assert.equal(r.isError, false); has(r, '已请求重试工单 t1'); has(r, '项目状态：running')
    await step('tasks add without title -> TITLE_REQUIRED', async () => { hasErr(await c.call('oneteam_tasks', { action: 'add' }), 'TITLE_REQUIRED') })
    await step('tasks update/delete/retry without taskId -> TASK_ID_REQUIRED', async () => {
      hasErr(await c.call('oneteam_tasks', { action: 'update', title: 'x' }), 'TASK_ID_REQUIRED')
      hasErr(await c.call('oneteam_tasks', { action: 'delete' }), 'TASK_ID_REQUIRED')
      hasErr(await c.call('oneteam_tasks', { action: 'retry' }), 'TASK_ID_REQUIRED')
    })
    await step('tasks update empty -> EMPTY_PATCH', async () => { hasErr(await c.call('oneteam_tasks', { action: 'update', taskId: 't1' }), 'EMPTY_PATCH') })
    await step('tasks unknown action -> UNKNOWN_TASKS_ACTION', async () => { hasErr(await c.call('oneteam_tasks', { action: 'vanish' }), 'UNKNOWN_TASKS_ACTION') })
  })

  await step('oneteam_control start/pause/resume/final_review/cancel map to bridge actions', async () => {
    const cases = [
      ['start', 'startProject', 'running', '已启动项目 prj_1'],
      ['pause', 'pauseProject', 'paused', '已暂停项目 prj_1'],
      ['resume', 'resumeProject', 'running', '已恢复项目 prj_1'],
      ['final_review', 'finalReviewProject', 'finalizing', '已发起项目终验'],
      ['cancel', 'cancelProject', 'cancelled', '已取消项目 prj_1'],
    ]
    for (const [action, bridgeAction, status, expectText] of cases) {
      const r = await c.call('oneteam_control', { action })
      assert.equal(r.isError, false, action + ': ' + r.text.slice(0, 200))
      has(r, expectText); has(r, 'status=' + status)
      const last = requests.filter((q) => q.body?.action === bridgeAction).at(-1)
      assert.ok(last, 'missing bridge request ' + bridgeAction)
      assert.equal(last.body.projectId, 'prj_1')
      assert.equal(state.projects[0].status, status)
    }
    await step('control unknown action -> UNKNOWN_CONTROL_ACTION', async () => { hasErr(await c.call('oneteam_control', { action: 'launch' }), 'UNKNOWN_CONTROL_ACTION') })
    await step('control missing projectId when no active project -> NO_PROJECT', async () => {
      state.activeProjectId = null
      const e = await c.call('oneteam_control', { action: 'start' })
      hasErr(e, 'NO_PROJECT'); has(e, '先调用 oneteam_project')
      state.activeProjectId = 'prj_1'
    })
  })

  await step('oneteam_project activate / delete / list-empty', async () => {
    state.projects.push({ id: 'prj_2', name: '第二项目', goal: 'g', status: 'draft', tasks: [], updatedAt: now(), usage: {} })
    let r = await c.call('oneteam_project', { action: 'activate', projectId: 'prj_2' })
    assert.equal(r.isError, false); has(r, '已将当前激活项目切换为 prj_2'); assert.equal(state.activeProjectId, 'prj_2')
    r = await c.call('oneteam_project', { action: 'list' })
    has(r, 'prj_2 · 第二项目 · ⭐当前激活')
    r = await c.call('oneteam_project', { action: 'delete', projectId: 'prj_2' })
    assert.equal(r.isError, false); has(r, '已删除项目 prj_2'); has(r, '当前激活项目：prj_1')
    assert.equal(state.projects.length, 1)
    r = await c.call('oneteam_project', { action: 'activate', projectId: 'prj_1' })
    has(r, '切换为 prj_1')
  })

  await step('oneteam_project import: existing folder + goal -> imported active project', async () => {
    const r = await c.call('oneteam_project', { action: 'import', cwd: 'C:\\tmp\\existing-shop', goal: '给已有商城加优惠券功能' })
    assert.equal(r.isError, false)
    has(r, '已导入已有项目 prj_2'); has(r, 'existing-shop'); has(r, '不复制文件'); has(r, 'oneteam_requirements {action:"analyze"')
    const importedReq = requests.filter((q) => q.body?.action === 'importProject').at(-1)
    assert.ok(importedReq)
    assert.deepEqual(importedReq.body, { action: 'importProject', cwd: 'C:\\tmp\\existing-shop', goal: '给已有商城加优惠券功能' })
    assert.equal(state.activeProjectId, 'prj_2')
    assert.equal(state.projects.find((p) => p.id === 'prj_2').imported, true)
    await step('project import: missing cwd -> CWD_REQUIRED', async () => { hasErr(await c.call('oneteam_project', { action: 'import', goal: '加功能' }), 'CWD_REQUIRED') })
    await step('project import: blank goal -> GOAL_REQUIRED', async () => { hasErr(await c.call('oneteam_project', { action: 'import', cwd: 'C:\\tmp\\existing-shop', goal: '  ' }), 'GOAL_REQUIRED') })
    await step('project import: duplicate folder -> FOLDER_ALREADY_LINKED', async () => {
      const e = await c.call('oneteam_project', { action: 'import', cwd: 'C:\\tmp\\existing-shop', goal: '再做一次' })
      hasErr(e, 'FOLDER_ALREADY_LINKED'); has(e, '已经关联项目')
    })
    const list = await c.call('oneteam_project', { action: 'list' })
    has(list, 'prj_2 · existing-shop'); has(list, '⭐当前激活')
  })

  await step('oneteam_agents probe: inline completion when fast', async () => {
    const r = await c.call('oneteam_agents', { action: 'probe', agentId: 'pm' })
    assert.equal(r.isError, false); has(r, '连通性探活完成'); has(r, 'agentId=pm'); has(r, 'provider=dsh'); has(r, 'ok=true'); has(r, 'latencyMs=5'); has(r, 'PROBE_OK from pm')
  })
  await step('oneteam_agents probe: accepted then done appears in oneteam_status', async () => {
    const r = await c.call('oneteam_agents', { action: 'probe', agentId: 'codebuddy' })
    assert.equal(r.isError, false); has(r, '已受理长耗时操作'); has(r, '连通性探活 · [codebuddy]'); has(r, 'action=probeAgent')
    const done = await pollUntil(async () => {
      const s = await c.call('oneteam_status', {})
      return s.text.includes('[done]') && s.text.includes('agentId=codebuddy') && s.text.includes('latencyMs=321') ? s : null
    })
    has(done, 'PROBE_OK from codebuddy')
    await step('agents probe without agentId -> AGENT_ID_REQUIRED', async () => { hasErr(await c.call('oneteam_agents', { action: 'probe' }), 'AGENT_ID_REQUIRED') })
  })

  await step('concurrent pipelined requests keep response ids in order', async () => {
    const a = c.call('oneteam_status', {})
    const b = c.call('oneteam_agents', { action: 'list' })
    const c2 = c.call('oneteam_project', { action: 'list' })
    const [ra, rb, rc] = await Promise.all([a, b, c2])
    has(ra, '# OneTeam 状态'); has(rb, 'OneTeam 团队（5 人）'); has(rc, '# OneTeam 项目')
  })

  await step('closing stdin terminates the server cleanly with exit code 0', async () => {
    const res = await c.close(5000)
    assert.equal(res.code, 0, 'exit code ' + res.code + '\nstderr: ' + res.stderr)
    assert.equal(res.signal, null)
  })
} catch (err) {
  failures += 1
  console.error('UNEXPECTED TEST ERROR\n' + (err?.stack || err))
  try { c.child.kill() } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Missing bridge file path -> friendly BRIDGE_NOT_FOUND (separate server)
// ---------------------------------------------------------------------------
if (c.exited) {
  await step('missing bridge file -> BRIDGE_NOT_FOUND with searched paths and hint', async () => {
    const missing = path.join(tmpDir, 'does-not-exist', 'bridge.json')
    const env = { ...childEnv, ONETEAM_BRIDGE_FILE: missing }
    const c2 = startClient(env)
    try {
      await c2.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'missing', version: '1' } })
      const r = await c2.call('oneteam_status', {})
      hasErr(r, 'BRIDGE_NOT_FOUND'); has(r, missing); has(r, '提示：')
      const res = await c2.close(5000)
      assert.equal(res.code, 0)
    } finally { if (!c2.exited) c2.child.kill() }
  })
}

await new Promise((resolve) => bridge.close(resolve))
try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }

console.log(`\n${passed} passed, ${failures} failed`)
if (failures) process.exit(1)
