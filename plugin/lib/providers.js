import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  extractJsonValue, homeDir, sleep, truncate, nowIso, readJson,
} from './util.js'

const IS_WIN = process.platform === 'win32'
const MAX_CAPTURE = 24 * 1024 * 1024

function envMs(name, fallback) {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n >= 10_000 && n <= 7_200_000 ? Math.round(n) : fallback
}

// 每个阶段都有硬超时，防止一个 Agent 卡死拖垮整条流水线。
// 可通过环境变量整体调高/调低（毫秒）；单个项目的验收预算可在项目设置里用 reviewTimeoutSec 覆盖。
const STAGE_TIMEOUTS = {
  probe: envMs('ONETEAM_PROBE_TIMEOUT_MS', 90_000),
  requirements: envMs('ONETEAM_REQUIREMENTS_TIMEOUT_MS', 240_000),
  plan: envMs('ONETEAM_PLAN_TIMEOUT_MS', 240_000),
  work: envMs('ONETEAM_WORK_TIMEOUT_MS', 900_000),
  review: envMs('ONETEAM_REVIEW_TIMEOUT_MS', 900_000),
  final_review: envMs('ONETEAM_FINAL_REVIEW_TIMEOUT_MS', 900_000),
}

function providerError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra })
}

function abortError(message = '已取消') {
  return providerError('ABORTED', message)
}

function abortPromise(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(providerError(signal.reason?.code || 'ABORTED', signal.reason?.message || '已取消'))
      return
    }
    signal.addEventListener('abort', () => {
      const reason = signal.reason
      reject(providerError(reason?.code === 'TIMEOUT' ? 'TIMEOUT' : 'ABORTED', reason?.message || '已取消'))
    }, { once: true })
  })
}

function numberOrNull(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)
  return Number.isFinite(n) ? n : null
}

function firstNumber(...values) {
  for (const v of values) {
    const n = numberOrNull(v)
    if (n !== null) return n
  }
  return null
}

function normalizeUsage({ costUsd = null, inputTokens = null, outputTokens = null, cacheReadTokens = null, cacheWriteTokens = null, source = 'unknown', note = '' }) {
  const costKnown = costUsd !== null && Number.isFinite(costUsd)
  const totalTokens = (inputTokens ?? 0) + (outputTokens ?? 0) || null
  return { costUsd: costKnown ? costUsd : 0, costKnown, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, source, note }
}

function clipCapture(s) {
  if (s.length <= MAX_CAPTURE) return s
  return s.slice(0, 4096) + '\n…[OneTeam capture trimmed]…\n' + s.slice(-(MAX_CAPTURE - 4200))
}

function killTree(pid) {
  if (!pid) return
  try {
    if (IS_WIN) {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      try { process.kill(-pid, 'SIGKILL') } catch { process.kill(pid, 'SIGKILL') }
    }
  } catch { /* best effort */ }
}

function runCommand({ executable, args, prompt, cwd, env, timeoutMs, signal }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ stdout: '', stderr: '', exitCode: null, spawned: false, spawnError: null, timedOut: false, aborted: true, elapsedMs: 0 })
      return
    }
    let child
    const file = IS_WIN && /\s/.test(executable) ? '"' + executable + '"' : executable
    try {
      child = spawn(file, args, {
        shell: true,
        cwd,
        windowsHide: true,
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (err) {
      resolve({ stdout: '', stderr: '', exitCode: null, spawned: false, spawnError: err.message, timedOut: false, aborted: false, elapsedMs: 0 })
      return
    }
    const started = Date.now()
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    let settled = false
    let safetyTimer = null
    let spawnError = null
    const finish = (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (safetyTimer) clearTimeout(safetyTimer)
      signal?.removeEventListener?.('abort', onAbort)
      resolve({ stdout, stderr, exitCode, spawned: true, spawnError, timedOut, aborted, elapsedMs: Date.now() - started })
    }
    const stop = () => {
      killTree(child.pid)
      if (!safetyTimer) safetyTimer = setTimeout(() => finish(null), 5000)
    }
    const onAbort = () => { aborted = true; stop() }
    const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
    if (signal?.aborted) onAbort()
    else signal?.addEventListener?.('abort', onAbort, { once: true })
    child.stdout?.on('data', (d) => { stdout = clipCapture(stdout + d.toString('utf8')) })
    child.stderr?.on('data', (d) => { stderr = clipCapture(stderr + d.toString('utf8')) })
    child.on('error', (err) => { spawnError = err.message; finish(null) })
    child.on('close', (code) => finish(code))
    child.stdin?.on('error', () => { /* child may exit before reading all stdin */ })
    try { child.stdin?.end(prompt, 'utf8') } catch { /* close handler settles */ }
  })
}

function parseCodebuddy(stdout) {
  const parsed = extractJsonValue(stdout, 'array')
  if (parsed === undefined) throw new Error('CodeBuddy 输出中未找到 JSON')
  const items = Array.isArray(parsed) ? parsed : [parsed]
  let resultItem = null
  for (const item of items) {
    if (item && typeof item === 'object' && (item.type === 'result' || typeof item.result === 'string' || item.result && typeof item.result === 'object')) resultItem = item
  }
  if (!resultItem) throw new Error('CodeBuddy JSON 中没有 result 项')
  let text = ''
  const r = resultItem.result
  if (typeof r === 'string') text = r
  else if (r && typeof r === 'object') {
    if (typeof r.content === 'string') text = r.content
    else if (typeof r.text === 'string') text = r.text
    else if (Array.isArray(r.content)) text = r.content.map((x) => typeof x === 'string' ? x : (x?.text || '')).join('')
    else text = JSON.stringify(r)
  }
  if (!text && typeof resultItem.subtype === 'string' && resultItem.is_error) text = resultItem.subtype
  if (resultItem.is_error) throw new Error('CodeBuddy 返回错误：' + truncate(text || resultItem.subtype || '未知错误', 800))
  const u = resultItem.usage || {}
  const cost = firstNumber(resultItem.total_cost_usd, resultItem.cost_usd, resultItem.totalCostUsd, u.cost)
  const usage = normalizeUsage({
    costUsd: cost,
    inputTokens: firstNumber(u.input_tokens, u.inputTokens, u.prompt_tokens),
    outputTokens: firstNumber(u.output_tokens, u.outputTokens, u.completion_tokens),
    cacheReadTokens: firstNumber(u.cache_read_input_tokens, u.cache_read_tokens, u.cacheReadInputTokens),
    cacheWriteTokens: firstNumber(u.cache_creation_input_tokens, u.cache_write_tokens, u.cacheWriteInputTokens),
    source: 'codebuddy-cli',
    note: cost === null ? 'CLI 未返回费用' : '',
  })
  return { text: text.trim(), stopReason: 'completed', usage, meta: { sessionId: resultItem.session_id || null, numTurns: resultItem.num_turns ?? null, durationMs: resultItem.duration_ms ?? null } }
}

function parseDoubao(stdout) {
  let parsed = extractJsonValue(stdout, 'object')
  if (parsed === undefined) throw new Error('豆包输出中未找到 JSON')
  if (Array.isArray(parsed)) parsed = parsed[parsed.length - 1]
  if (!parsed || typeof parsed !== 'object') throw new Error('豆包返回的 JSON 不是对象')
  const r = parsed.result ?? parsed
  let text = ''
  if (typeof r === 'string') text = r
  else if (r && typeof r === 'object') {
    if (typeof r.content === 'string') text = r.content
    else if (typeof r.text === 'string') text = r.text
    else if (Array.isArray(r.content)) text = r.content.map((x) => typeof x === 'string' ? x : (x?.text || '')).join('')
    else if (typeof parsed.content === 'string') text = parsed.content
    else if (typeof parsed.text === 'string') text = parsed.text
  }
  if (parsed.is_error) throw new Error('豆包返回错误：' + truncate(text || r?.message || parsed.message || parsed.subtype || '未知错误', 800))
  if (!text && r && typeof r.type === 'string' && r.type !== 'text') throw new Error('豆包返回了无法识别的结果类型：' + r.type)
  const u = parsed.usage || parsed.statistics || parsed.stats || {}
  const cost = firstNumber(parsed.total_cost_usd, parsed.cost_usd, parsed.cost, u.cost)
  const usage = normalizeUsage({
    costUsd: cost,
    inputTokens: firstNumber(u.input_tokens, u.inputTokens, u.prompt_tokens, u.input),
    outputTokens: firstNumber(u.output_tokens, u.outputTokens, u.completion_tokens, u.output),
    cacheReadTokens: firstNumber(u.cache_read_input_tokens, u.cache_read_tokens, u.cacheRead),
    cacheWriteTokens: firstNumber(u.cache_creation_input_tokens, u.cache_write_tokens, u.cacheWrite),
    source: 'doubao-cli',
    note: cost === null ? '豆包 CLI 未上报费用，按未上报显示' : '',
  })
  return { text: text.trim(), stopReason: 'completed', usage, meta: { sessionId: parsed.session_id || null, logId: parsed.log_id || null } }
}

// Codex `exec --json` emits JSONL: thread.started / turn.started /
// item.completed / turn.completed. Only the final answer text and token counts
// are exposed by the CLI; there is no cost field, so cost stays unknown.
function parseCodex(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  let threadId = null
  let lastText = ''
  let finalText = ''
  let rawUsage = null
  let turnCompleted = false
  const errors = []
  for (const line of lines) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }
    if (!obj || typeof obj !== 'object') continue
    if (obj.type === 'thread.started') threadId = obj.thread_id || obj.threadId || threadId
    if (obj.type === 'error') {
      const msg = obj.message || obj.error?.message || obj.error || '未知错误'
      errors.push(typeof msg === 'string' ? msg : JSON.stringify(msg))
    }
    if (obj.type === 'turn.failed') {
      const msg = obj.error?.message || obj.message || 'Codex turn failed'
      errors.push(typeof msg === 'string' ? msg : JSON.stringify(msg))
    }
    if (obj.type === 'item.completed' && obj.item && obj.item.type === 'agent_message' && typeof obj.item.text === 'string') {
      lastText = obj.item.text
      if (obj.item.phase === 'final_answer' || obj.item.phase === 'final') finalText = obj.item.text
    }
    if (obj.type === 'turn.completed') {
      turnCompleted = true
      if (obj.usage && typeof obj.usage === 'object') rawUsage = obj.usage
    }
  }
  const text = (finalText || lastText).trim()
  if (errors.length && !text) throw new Error('Codex 返回错误：' + truncate(errors.join('；'), 800))
  if (!text) throw new Error('Codex 输出中没有 agent_message 最终文本' + (turnCompleted ? '' : '（turn 未完成）'))
  const u = rawUsage || {}
  const usage = normalizeUsage({
    costUsd: null,
    inputTokens: firstNumber(u.input_tokens, u.inputTokens),
    outputTokens: firstNumber(u.output_tokens, u.outputTokens),
    cacheReadTokens: firstNumber(u.cached_input_tokens, u.cache_read_input_tokens, u.cacheReadTokens),
    cacheWriteTokens: firstNumber(u.cache_write_input_tokens, u.cacheWriteTokens),
    source: 'codex-cli',
    note: 'Codex CLI 未上报费用，按待采集显示；Token 来自 turn.completed.usage',
  })
  return {
    text,
    stopReason: 'completed',
    usage,
    meta: { threadId, turnCompleted, reasoningOutputTokens: firstNumber(u.reasoning_output_tokens) },
  }
}

function normaliseDshLedgerEntry(entry) {
  const inputTokens = firstNumber(entry.input, entry.inputTokens, entry.input_tokens)
  const outputTokens = firstNumber(entry.output, entry.outputTokens, entry.output_tokens)
  const cacheReadTokens = firstNumber(entry.cacheRead, entry.cache_read, entry.cacheReadTokens, entry.cache_read_input_tokens)
  const cacheWriteTokens = firstNumber(entry.cacheWrite, entry.cache_write, entry.cacheWriteTokens, entry.cache_creation_input_tokens)
  const cost = firstNumber(entry.cost, entry.costUsd, entry.totalCostUsd, entry.apiCost)
  return normalizeUsage({
    costUsd: cost,
    inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    source: 'dsh-cost-meter',
    note: cost === null ? '账本未记录费用' : '',
  })
}

function findLedgerEntry(root, childId) {
  const wanted = String(childId || '').replace(/^session-/, '')
  if (!wanted) return null
  let visited = 0
  const stack = [root]
  while (stack.length && visited < 60_000) {
    const node = stack.pop()
    visited++
    if (!node || typeof node !== 'object') continue
    if (!Array.isArray(node)) {
      const id = typeof node.id === 'string' ? node.id : ''
      if (id && id.replace(/^session-/, '') === wanted && ('cost' in node || 'input' in node || 'output' in node || 'calls' in node)) return node
      for (const key of Object.keys(node)) {
        const v = node[key]
        if (v && typeof v === 'object') stack.push(v)
      }
    } else {
      for (const v of node) if (v && typeof v === 'object') stack.push(v)
    }
  }
  return null
}

export class ProviderHub {
  constructor(ctx, logger = null) {
    this.ctx = ctx
    this.logger = logger
    this._cliCache = new Map()
  }

  _pathDirs() {
    const raw = process.env.PATH || process.env.Path || ''
    const dirs = raw.split(path.delimiter).filter(Boolean)
    const extra = [
      path.join(homeDir(), '.seep', 'node', 'current'),
      path.join(homeDir(), 'AppData', 'Roaming', 'npm'),
    ]
    for (const d of extra) if (!dirs.includes(d)) dirs.push(d)
    return dirs
  }

  resolveCli(command) {
    if (this._cliCache.has(command)) {
      const cached = this._cliCache.get(command)
      if (cached && fs.existsSync(cached)) return cached
    }
    const exts = IS_WIN ? ['.cmd', '.exe', '.bat', '.ps1', ''] : ['']
    for (const dir of this._pathDirs()) {
      for (const ext of exts) {
        const candidate = path.join(dir, command + ext)
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            this._cliCache.set(command, candidate)
            return candidate
          }
        } catch { /* ignore unreadable dirs */ }
      }
    }
    this._cliCache.set(command, null)
    return null
  }

  _services() {
    const get = (name) => {
      try { return typeof this.ctx.get === 'function' ? this.ctx.get(name) : this.ctx[name] } catch { return null }
    }
    return { sub: get('subagents'), agents: get('agents') }
  }

  findParentAgent() {
    const { sub, agents } = this._services()
    if (!sub || !agents || typeof agents.list !== 'function') return null
    let list = []
    try { list = agents.list() || [] } catch { return null }
    for (const a of list) {
      if (!a || !a.id || !a.session) continue
      const origin = String(a.session.header?.origin || '')
      if (origin.startsWith('subagent')) continue
      if (a.status === 'disposed') continue
      try {
        if (typeof sub.rootOf === 'function' && sub.rootOf(a) !== a) continue
      } catch { continue }
      return a
    }
    return null
  }

  availability(agent) {
    if (!agent) return { available: false, detail: '未知 Agent', code: 'UNKNOWN' }
    if (agent.provider === 'dsh') {
      const { sub, agents } = this._services()
      const ok = !!sub && typeof sub.startActivation === 'function' && !!agents && typeof agents.list === 'function'
      const parent = ok ? this.findParentAgent() : null
      return {
        available: ok,
        detail: ok ? (parent ? 'DSH 进程内子 Agent · 就绪' : 'DSH 服务就绪 · 等待活跃会话') : 'DSH subagents 服务不可用',
        code: ok ? 'OK' : 'UNAVAILABLE',
      }
    }
    const command = agent.provider === 'codex' ? 'codex' : (agent.provider === 'codebuddy' ? 'codebuddy' : (agent.provider === 'doubao' ? 'doubao' : null))
    if (!command) return { available: false, detail: '不支持的 provider', code: 'UNSUPPORTED' }
    const cli = this.resolveCli(command)
    return {
      available: !!cli,
      detail: cli ? 'CLI 就绪 · ' + command : '未找到 ' + command + ' 命令',
      code: cli ? 'OK' : 'CLI_NOT_FOUND',
      executable: cli || undefined,
    }
  }

  _childEnv(executable) {
    const dirs = this._pathDirs()
    const execDir = executable ? path.dirname(executable) : null
    if (execDir && !dirs.includes(execDir)) dirs.unshift(execDir)
    return { PATH: dirs.join(path.delimiter), Path: dirs.join(path.delimiter) }
  }

  async probe(agent) {
    const started = Date.now()
    const res = await this.run(agent, {
      kind: 'probe',
      prompt: '这是 OneTeam 的连通性探针。请只回复两个字符：OK。不要调用工具，不要读取或修改任何文件。',
      cwd: homeDir(),
      timeoutMs: STAGE_TIMEOUTS.probe,
      maxTurns: 1,
    })
    return {
      ok: true,
      latencyMs: Date.now() - started,
      output: truncate(res.text, 200),
      usage: res.usage,
    }
  }

  async run(agent, opts) {
    if (!agent) throw providerError('INVALID_AGENT', '未指定 Agent')
    if (agent.provider === 'dsh') return this._runDsh(agent, opts)
    return this._runExternal(agent, opts)
  }

  async _runExternal(agent, { prompt, cwd, kind = 'work', timeoutMs, maxTurns, signal }) {
    const command = agent.provider === 'codex' ? 'codex' : (agent.provider === 'codebuddy' ? 'codebuddy' : (agent.provider === 'doubao' ? 'doubao' : null))
    if (!command) throw providerError('PROVIDER_UNAVAILABLE', '不支持的 provider：' + agent.provider)
    const executable = this.resolveCli(command)
    if (!executable) throw providerError('CLI_NOT_FOUND', '未找到 ' + command + ' 命令，请确认已安装并在 PATH 中')
    let args
    if (agent.provider === 'codex') {
      // The working directory is passed to spawn as cwd, so paths with spaces
      // never go through the shell.
      args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '-m', process.env.ONETEAM_CODEX_MODEL || 'gpt-6.3-astra']
      if (kind !== 'probe') args.push('--dangerously-bypass-approvals-and-sandbox')
    } else if (agent.provider === 'codebuddy') {
      args = ['-p', '--output-format', 'json', '--max-turns', String(Math.max(1, Number(maxTurns) || 10)), '--no-session-persistence']
      if (kind !== 'probe') args.push('--permission-mode', 'bypassPermissions', '--dangerously-skip-permissions')
    } else {
      args = ['-p', '-', '--output-format', 'json', '--permission-mode', kind === 'probe' ? 'ask_always' : 'always_allow']
    }
    const timeout = timeoutMs || STAGE_TIMEOUTS[kind] || STAGE_TIMEOUTS.work
    const run = await runCommand({ executable, args, prompt, cwd, env: this._childEnv(executable), timeoutMs: timeout, signal })
    const raw = { stdout: truncate(run.stdout, 500_000), stderr: truncate(run.stderr, 120_000), args }
    const stderrTail = run.stderr.trim().slice(-1200)
    if (run.spawnError) throw providerError('CLI_FAILED', '无法启动 ' + command + '：' + run.spawnError, { raw })
    if (run.timedOut) throw providerError('TIMEOUT', command + ' 执行超时（' + Math.round(timeout / 1000) + ' 秒）', { raw })
    if (run.aborted || signal?.aborted) throw providerError('ABORTED', '任务已取消', { raw })
    if (run.exitCode !== 0) {
      throw providerError('CLI_EXIT', command + ' 退出码 ' + run.exitCode + (stderrTail ? '：' + truncate(stderrTail, 900) : ''), { raw })
    }
    let parsed
    try {
      parsed = agent.provider === 'codex' ? parseCodex(run.stdout) : (agent.provider === 'codebuddy' ? parseCodebuddy(run.stdout) : parseDoubao(run.stdout))
    } catch (err) {
      const hint = stderrTail ? '；stderr: ' + truncate(stderrTail, 500) : (run.exitCode ? '；退出码 ' + run.exitCode : '')
      throw providerError('PARSE_ERROR', '解析 ' + command + ' 输出失败：' + (err.message || String(err)) + hint, { raw })
    }
    return {
      ok: true,
      text: parsed.text,
      stopReason: parsed.stopReason,
      usage: parsed.usage,
      raw,
      meta: { ...parsed.meta, elapsedMs: run.elapsedMs, exitCode: run.exitCode },
    }
  }

  async _lookupDshUsage(childId) {
    const ledgerPath = path.join(homeDir(), '.dsh', 'storages', 'cost-meter', 'ledger.json')
    for (let attempt = 0; attempt < 8; attempt++) {
      const ledger = await readJson(ledgerPath, null)
      if (ledger) {
        const entry = findLedgerEntry(ledger, childId)
        if (entry) return normaliseDshLedgerEntry(entry)
      }
      if (attempt < 7) await sleep(400).catch(() => {})
    }
    return normalizeUsage({ source: 'dsh-cost-meter', note: '账本尚未落账或未找到该子会话' })
  }

  async _runDsh(agent, { prompt, cwd, kind = 'work', timeoutMs, signal }) {
    const started = Date.now()
    const { sub, agents } = this._services()
    if (!sub || typeof sub.startActivation !== 'function') throw providerError('PROVIDER_UNAVAILABLE', 'DSH subagents 服务不可用')
    const parent = this.findParentAgent()
    if (!parent) throw providerError('NO_PARENT', 'DSH 需要一个活跃的父会话才能创建子 Agent；请先在 DSH 打开任意会话后重试')
    const timeout = timeoutMs || STAGE_TIMEOUTS[kind] || STAGE_TIMEOUTS.work
    const ac = new AbortController()
    let timedOut = false
    const onExternalAbort = () => {
      try { ac.abort(providerError('ABORTED', '任务已取消')) } catch { /* ignore */ }
    }
    if (signal?.aborted) onExternalAbort()
    else signal?.addEventListener?.('abort', onExternalAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      try { ac.abort(providerError('TIMEOUT', 'OneTeam 阶段超时（' + Math.round(timeout / 1000) + ' 秒）')) } catch { /* ignore */ }
    }, timeout)
    const childName = 'oneteam-' + String(kind).replace(/_/g, '-') + '-' + crypto.randomBytes(4).toString('hex')
    let receipt = null
    try {
      try {
        receipt = await Promise.race([
          sub.startActivation({
            provider: 'spawn',
            name: childName,
            label: 'OneTeam·' + agent.name,
            prompt: [{ type: 'text', text: prompt }],
            parent,
            delivery: 'caller',
            cwd,
            signal: ac.signal,
          }),
          abortPromise(ac.signal),
        ])
      } catch (err) {
        if (timedOut) throw providerError('TIMEOUT', 'DSH 子 Agent 启动超时', { raw: { stdout: '', stderr: err?.message || '' } })
        if (err?.code === 'ABORTED' || ac.signal.aborted) throw providerError('ABORTED', '任务已取消')
        throw providerError('DSH_START_FAILED', 'DSH 子 Agent 启动失败：' + (err?.message || String(err)))
      }
      let terminal
      try {
        terminal = await Promise.race([receipt.result, abortPromise(ac.signal)])
      } catch (err) {
        if (timedOut) throw providerError('TIMEOUT', 'DSH 子 Agent 执行超时（' + Math.round(timeout / 1000) + ' 秒）', { raw: { stdout: '', stderr: err?.message || '' } })
        if (err?.code === 'ABORTED' || ac.signal.aborted) throw providerError('ABORTED', '任务已取消')
        throw providerError('DSH_FAILED', 'DSH 子 Agent 执行失败：' + (err?.message || String(err)))
      }
      const output = Array.isArray(terminal?.output) ? terminal.output : []
      const text = output.filter((b) => b && b.type === 'text').map((b) => b.text || '').join('\n').trim()
      if (terminal?.stopReason !== 'completed') {
        const diag = terminal?.diagnostic || terminal?.error || terminal?.reason
        const detail = typeof diag === 'string' ? diag : (diag?.message || (diag ? JSON.stringify(diag) : ''))
        throw providerError('DSH_FAILED', 'DSH 子 Agent 未正常完成（' + (terminal?.stopReason || 'unknown') + '）' + (detail ? '：' + truncate(detail, 700) : ''), { raw: { stdout: truncate(text, 100_000), stderr: detail || '' } })
      }
      let usage = null
      const childId = receipt.childId || receipt.childSessionId || receipt.id || null
      if (terminal?.usage && typeof terminal.usage === 'object') {
        usage = normaliseDshLedgerEntry(terminal.usage)
      }
      if (!usage || !usage.costKnown) {
        const ledgerUsage = await this._lookupDshUsage(childId)
        if (ledgerUsage.costKnown || !usage) usage = ledgerUsage
        else usage = { ...usage, note: ledgerUsage.note || usage.note }
      }
      return {
        ok: true,
        text,
        stopReason: 'completed',
        usage,
        raw: { stdout: truncate(text, 100_000), stderr: '', childId: childId || null, outputBlocks: output.length },
        meta: { childId: childId || null, elapsedMs: Date.now() - started, kind },
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onExternalAbort)
      if (receipt && typeof receipt.dispose === 'function') {
        try { await receipt.dispose() } catch { /* already disposed / aborted */ }
      }
    }
  }
}

export { STAGE_TIMEOUTS, parseCodebuddy, parseDoubao, parseCodex, normalizeUsage }
