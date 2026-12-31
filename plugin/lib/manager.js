import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_AGENTS, DEFAULT_SETTINGS, TERMINAL_TASK_STATUSES, TASK_STATUS_LABELS, PROJECT_STATUS_LABELS,
} from './constants.js'
import {
  clone, nowIso, newId, clampInt, numOrNull, truncate, ensureDir, writeJsonAtomic,
  isPlainObject, pathInside,
} from './util.js'
import {
  routeTask, directorOf, directorCandidates, reviewerCandidates, workerAgents, productManagerOf, agentLabel,
} from './route.js'
import {
  buildPlanPrompt, buildWorkPrompt, buildReviewPrompt, buildFinalPrompt,
  parsePlanResponse, parseReviewResponse, parseFinalResponse,
  buildRequirementPrompt, parseRequirementResponse, renderRequirementMarkdown,
} from './prompts.js'
import { aggregateUsage, aggregateProject, projectCost } from './usage.js'
import { renderReport } from './report.js'
import { STAGE_TIMEOUTS } from './providers.js'

export class ManagerError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

const bad = (code, message, status = 400) => new ManagerError(code, message, status)
const abortedError = (message = '已取消') => Object.assign(new Error(message), { code: 'ABORTED' })

const ACTIVE_TASK_STATUSES = new Set(['running', 'reviewing', 'reworking'])
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@+\/-]{0,199}$/

function splitExpertise(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,，、\n|;；]+/)
  return [...new Set(raw.map((x) => String(x).trim()).filter(Boolean).map((x) => x.slice(0, 30)))].slice(0, 24)
}

function fmtBytes(n) {
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  return (n / 1024 / 1024).toFixed(2) + ' MB'
}

export class OneTeamManager {
  constructor({ ctx, store, providers, stateDir, projectsDir, logger = null }) {
    this.ctx = ctx
    this.store = store
    this.providers = providers
    this.stateDir = stateDir
    this.projectsDir = projectsDir
    this.logger = logger
    this.state = store.state
    this.startedAt = nowIso()
    this.disposed = false
    this._controllers = new Map()
    this._active = new Map()
    this._finalizing = new Set()
    this._planning = new Set()
    this._analyzingRequirements = new Set()
    this._probes = new Set()
    this._scheduleRunning = new Set()
    this._scheduleAgain = new Set()
    this._scheduleQueued = new Set()
    // Full-delivery autopilot: after PRD creation it auto-confirms, plans and
    // starts the project. Pausing/terminating still stops it at any point.
    this._autoRunning = new Set()
    this._autoQueued = new Set()
    // Runtime-only director health. A director that fails or is unreachable is
    // bypassed for a cooldown window so the remaining directors can continue.
    this._directorHealth = new Map()
    const cooldown = Number(process.env.ONETEAM_DIRECTOR_COOLDOWN_MS)
    this._directorCooldownMs = Number.isFinite(cooldown) && cooldown >= 0 ? cooldown : 300_000
  }

  // ------------------------------------------------------------------ helpers
  _log(...args) {
    try { this.logger?.info?.('[dsh-oneteam]', ...args) } catch { /* ignore */ }
  }

  async _save() {
    if (this.disposed) return
    await this.store.save()
  }

  _event(p, type, title, detail = '', level = 'info', extra = {}) {
    this.store._addEvent(p, type, title, detail, level, extra)
  }

  async dispose() {
    this.disposed = true
    for (const ac of this._controllers.values()) {
      try { ac.abort(abortedError('OneTeam 插件已卸载/重载')) } catch { /* ignore */ }
    }
    this._controllers.clear()
  }

  _project(projectId) {
    const p = this.state.projects.find((x) => x.id === projectId)
    if (!p) throw bad('PROJECT_NOT_FOUND', '项目不存在或已删除', 404)
    return p
  }

  _task(project, taskId) {
    const t = project.tasks.find((x) => x.id === taskId)
    if (!t) throw bad('TASK_NOT_FOUND', '工单不存在或已删除', 404)
    return t
  }

  _activeTaskCountForAgent(agentId) {
    for (const p of this.state.projects) {
      for (const t of p.tasks) if (ACTIVE_TASK_STATUSES.has(t.status) && t.agentId === agentId) return true
    }
    return false
  }

  _activeRunCountForAgent(agentId) {
    for (const p of this.state.projects) {
      if (p.runs.some((r) => r.status === 'running' && r.agentId === agentId)) return true
    }
    return false
  }

  _requirementsBusy(p) {
    return this._analyzingRequirements.has(p.id) || p.requirements?.status === 'running' || this._controllers.has(p.id + ':requirements')
  }

  _hasConfirmedPrd(p) {
    const r = p.requirements
    return !!(r && r.status === 'done' && r.data && r.confirmedAt && !r.stale)
  }

  _loadByAgent() {
    const map = new Map()
    for (const p of this.state.projects) {
      for (const t of p.tasks) {
        if (ACTIVE_TASK_STATUSES.has(t.status) && t.agentId) map.set(t.agentId, (map.get(t.agentId) || 0) + 1)
      }
    }
    return map
  }

  _directorHealthOf(agentId) {
    const h = this._directorHealth.get(agentId)
    if (!h) return null
    if (h.cooldownUntil <= Date.now()) {
      this._directorHealth.delete(agentId)
      return null
    }
    return h
  }

  _directorCooling(agent) {
    return !!(agent && agent.isDirector && this._directorHealthOf(agent.id))
  }

  _markDirectorFailure(agent, err) {
    if (!agent || !agent.isDirector) return
    const now = Date.now()
    this._directorHealth.set(agent.id, {
      failedAt: new Date(now).toISOString(),
      cooldownUntil: now + this._directorCooldownMs,
      lastError: truncate(err?.message || String(err), 600),
    })
  }

  _clearDirectorFailure(agentId) {
    this._directorHealth.delete(agentId)
  }

  // Why a director cannot be used right now (null means usable). This is
  // intentionally checked at call time so disabling Codex / losing its CLI is
  // picked up without restarting the host.
  _directorSkipReason(agent) {
    if (!agent) return '未知 Agent'
    if (!agent.enabled) return '已停用'
    if (agent.isProductManager) return '产品经理不承担总监职责'
    const health = this._directorHealthOf(agent.id)
    if (health) return '最近一次总监调用失败，冷却中（至 ' + new Date(health.cooldownUntil).toLocaleTimeString('zh-CN', { hour12: false }) + '）'
    try {
      const avail = this.providers.availability(agent)
      if (avail && avail.available === false) return avail.detail || '不可用'
    } catch { /* probe errors are ignored; the actual call will report them */ }
    return null
  }

  _directorKindLabel(kind) {
    return kind === 'plan' ? '项目拆解' : (kind === 'review' ? '工单验收' : (kind === 'final_review' ? '项目终验' : (kind === 'work' ? '工单执行' : '总监任务')))
  }

  /**
   * Run one director stage with an ordered pool of candidates. The first usable
   * director is tried; on provider/stage/parse failure (not user abort) the
   * failure is recorded and the next candidate takes over. A valid reject
   * verdict is a successful attempt and never triggers failover.
   */
  async _runDirectorFallback({ p, task = null, kind, candidates, signal, attempt }) {
    if (!Array.isArray(candidates) || !candidates.length) throw bad('NO_DIRECTOR', '没有可用的项目总监')
    const label = this._directorKindLabel(kind)
    const unavailable = []
    for (const c of candidates) {
      if (this._directorSkipReason(c)) unavailable.push(c.id)
    }
    const firstUsable = candidates.find((c) => !this._directorSkipReason(c))
    const top = candidates[0]
    if (firstUsable && top && firstUsable.id !== top.id) {
      const why = this._directorSkipReason(top) || '本轮不由其执行'
      const title = kind === 'work'
        ? (top.directorRank === 1 ? '第一总监不可用，自动切换备用总监' : '首选执行者不可用，自动切换')
        : (top.directorRank === 1 ? '第一总监不可用，自动切换备用总监' : '总监池自动接替')
      this._event(p, 'system', title,
        top.name + '：' + why + '。\n由 ' + agentLabel(firstUsable) + ' 继续' + label + '。', 'warning',
        { agentId: firstUsable.id, taskId: task?.id || null, kind })
      await this._save().catch(() => {})
    }
    let lastErr = null
    let attempted = false
    for (const agent of candidates) {
      if (this.disposed) throw abortedError('插件已卸载')
      if (signal?.aborted) throw abortedError('已取消')
      if (p.status === 'paused' || p.status === 'cancelled') throw abortedError(p.status === 'paused' ? '项目已暂停' : '项目已终止')
      const reason = this._directorSkipReason(agent)
      if (reason) {
        lastErr = lastErr || Object.assign(new Error(agent.name + ' 当前不可用：' + reason), { code: 'DIRECTOR_UNAVAILABLE' })
        continue
      }
      try {
        const result = await attempt(agent, unavailable)
        return { ...result, agent, fallback: attempted || (top && agent.id !== top.id) }
      } catch (err) {
        if (this.disposed) throw err
        if (signal?.aborted || err?.code === 'ABORTED' || p.status === 'paused' || p.status === 'cancelled') throw err
        this._markDirectorFailure(agent, err)
        if (!unavailable.includes(agent.id)) unavailable.push(agent.id)
        lastErr = err
        attempted = true
        this._event(p, 'system', agent.name + ' ' + label + '失败，' + (kind === 'work' ? '自动切换执行者' : '尝试切换总监'), err?.message || String(err), 'warning',
          { agentId: agent.id, taskId: task?.id || null, kind })
        await this._save().catch(() => {})
      }
    }
    if (lastErr) throw lastErr
    throw bad('NO_DIRECTOR', '没有可用的项目总监')
  }

  _controllersForProject(projectId) {
    const out = []
    for (const [key, ac] of this._controllers.entries()) if (key.startsWith(projectId + ':')) out.push(ac)
    return out
  }

  _abortProject(projectId, reason = '已取消') {
    for (const ac of this._controllersForProject(projectId)) {
      try { ac.abort(abortedError(reason)) } catch { /* ignore */ }
    }
  }

  _budgetReached(project) {
    if (!project.budgetUsd || !(project.budgetUsd > 0)) return false
    const usage = aggregateProject(project)
    return usage.costUsd >= project.budgetUsd
  }

  _kickAuto(projectId) {
    if (this.disposed || !projectId) return
    if (this._autoQueued.has(projectId) || this._autoRunning.has(projectId)) return
    this._autoQueued.add(projectId)
    queueMicrotask(async () => {
      this._autoQueued.delete(projectId)
      if (this.disposed || this._autoRunning.has(projectId)) return
      const peek = this.state.projects.find((x) => x.id === projectId)
      if (!peek || peek.autoRun === false || peek.status !== 'draft') return
      this._autoRunning.add(projectId)
      try {
        await this._autoAdvance(projectId)
      } catch (err) {
        this._log('autopilot error', err?.stack || err)
      } finally {
        this._autoRunning.delete(projectId)
      }
    })
  }

  async _autoAdvance(projectId) {
    for (let step = 0; step < 8; step++) {
      if (this.disposed) return
      const p = this.state.projects.find((x) => x.id === projectId)
      if (!p || p.autoRun === false || p.status !== 'draft') return
      const r = p.requirements
      if (!r || r.status !== 'done' || !r.data || r.stale) {
        // A host restart can interrupt the PM analysis. Retry only that exact
        // interruption once; ordinary model failures still wait for a human.
        if (r?.status === 'failed' && this.store?.interruptedRequirementIds?.has(p.id) && !this._requirementsBusy(p) && !p.tasks.length) {
          this.store.interruptedRequirementIds.delete(p.id)
          try {
            await this.analyzeRequirements(projectId, {})
          } catch (err) {
            this._log('autopilot requirements resume stopped', err?.message || err)
            return
          }
          continue
        }
        return
      }
      if (!r.confirmedAt) {
        try {
          await this.confirmRequirements(projectId, { version: r.version, auto: true })
        } catch (err) {
          this._log('autopilot confirm stopped', err?.message || err)
          return
        }
        continue
      }
      if (this._requirementsBusy(p) || this._planning.has(p.id) || p.plan?.status === 'running') return
      if (!p.tasks.length) {
        if (p.plan?.status === 'failed' && this.store?.interruptedPlanIds?.has(p.id)) {
          this.store.interruptedPlanIds.delete(p.id)
          try {
            await this.planProject(projectId)
          } catch (err) {
            this._log('autopilot plan resume stopped', err?.message || err)
            return
          }
          continue
        }
        // A failed plan needs a human look / retry; never spin on it.
        if (p.plan?.status === 'failed') return
        try {
          await this.planProject(projectId)
        } catch (err) {
          this._log('autopilot plan stopped', err?.message || err)
          return
        }
        continue
      }
      try {
        await this.startProject(projectId)
      } catch (err) {
        this._log('autopilot start stopped', err?.message || err)
      }
      return
    }
  }

  // Called once after the plugin loads: resume legacy draft projects and any
  // autopilot project that was interrupted by a host restart. Explicitly
  // paused projects stay paused unless the interruption was recorded by the store.
  async resumeAutoPilot(projectId = null) {
    if (this.disposed) return { projectIds: [] }
    const kick = []
    const resumed = []
    for (const p of this.state.projects) {
      if (projectId && p.id !== projectId) continue
      if (p.autoRun === false) continue
      if (this.store?.interruptedAutoIds?.has(p.id) && p.status === 'paused') {
        this.store.interruptedAutoIds.delete(p.id)
        p.status = 'running'
        p.updatedAt = nowIso()
        this._event(p, 'system', '全自动交付：宿主恢复后继续执行', '上次运行被宿主重启中断；项目已恢复为运行状态，调度器将重新派发未完成工单并自动验收。', 'info')
        resumed.push(p.id)
      } else if (p.status === 'draft') {
        kick.push(p.id)
      }
    }
    if (resumed.length) await this._save()
    for (const id of resumed) this._schedule(id)
    for (const id of kick) this._kickAuto(id)
    return { projectIds: [...resumed, ...kick] }
  }

  // ---------------------------------------------------------------- snapshot
  snapshot() {
    const allRuns = []
    for (const p of this.state.projects) for (const r of p.runs) allRuns.push(r)
    const globalUsage = aggregateUsage(allRuns)
    const load = this._loadByAgent()
    const runningRuns = allRuns.filter((r) => r.status === 'running')

    const agents = this.state.agents.map((a) => {
      const avail = this.providers.availability(a)
      const u = globalUsage.byAgent[a.id] || {}
      const health = this._directorHealthOf(a.id)
      const myRuns = runningRuns.filter((r) => r.agentId === a.id)
      const currentTasks = []
      for (const run of myRuns) {
        const p = this.state.projects.find((x) => x.id === run.projectId)
        const t = p?.tasks.find((x) => x.id === run.taskId)
        const label = t ? t.title : (run.kind === 'requirements' ? '正在对接需求 / 撰写 PRD' : run.kind === 'plan' ? '正在拆解项目' : run.kind === 'final_review' ? '正在项目终验' : '运行中')
        if (!currentTasks.includes(label)) currentTasks.push(label)
      }
      let completedTasks = 0
      for (const p of this.state.projects) for (const t of p.tasks) if (t.status === 'completed' && t.agentId === a.id) completedTasks++
      const working = myRuns.length > 0
      const status = !avail.available ? 'offline' : (working ? 'working' : 'idle')
      return {
        ...clone(a),
        runtime: {
          status,
          available: avail.available,
          availabilityDetail: avail.detail,
          currentTasks,
          currentProjectId: myRuns[0]?.projectId || null,
          runs: u.runs || 0,
          completedRuns: u.completedRuns || 0,
          completedTasks,
          costUsd: u.costUsd || 0,
          knownCostRuns: u.knownCostRuns || 0,
          unknownCostRuns: u.unknownCostRuns || 0,
          inputTokens: u.inputReportedRuns ? u.inputTokens : null,
          outputTokens: u.outputReportedRuns ? u.outputTokens : null,
          cacheReadTokens: u.cacheReadTokens || 0,
          coolingDown: !!health,
          cooldownUntil: health ? new Date(health.cooldownUntil).toISOString() : null,
          lastFailure: health?.lastError || null,
        },
      }
    })

    const projects = this.state.projects.map((p) => {
      const usage = aggregateProject(p)
      const directCost = projectCost(p)
      const activeRunIds = p.runs.filter((r) => r.status === 'running').map((r) => r.id)
      const tasks = p.tasks.map((t) => ({
        ...clone(t),
        plannedAgentId: t.agentId || (t.assignee && t.assignee !== 'auto' ? t.assignee : routeTask(this.state.agents, t, load)?.id) || null,
      }))
      return {
        ...clone(p),
        tasks,
        runs: p.runs.slice(-140).map((r) => ({ ...clone(r), output: truncate(r.output || '', 3000) })),
        events: p.events.slice(-140),
        runtime: {
          activeRunIds,
          activeTaskIds: [...(this._active.get(p.id) || [])],
          finalizing: this._finalizing.has(p.id),
          planning: this._planning.has(p.id) || p.plan?.status === 'running',
          analyzingRequirements: this._requirementsBusy(p),
          requirementsStatus: p.requirements?.status || null,
          autoRunning: this._autoRunning.has(p.id) || this._autoQueued.has(p.id),
          canEdit: ['draft', 'paused'].includes(p.status) && !p.runs.some((r) => r.status === 'running') && !this._active.get(p.id)?.size && !this._requirementsBusy(p) && !this._planning.has(p.id),
        },
        usage: {
          costUsd: usage.costUsd,
          knownCostRuns: usage.knownCostRuns,
          unknownCostRuns: usage.unknownCostRuns,
          inputTokens: usage.inputReportedRuns ? usage.inputTokens : null,
          outputTokens: usage.outputReportedRuns ? usage.outputTokens : null,
          byAgent: usage.byAgent,
          budgetPct: p.budgetUsd ? Math.min(100, Math.round((usage.costUsd / p.budgetUsd) * 1000) / 10) : null,
        },
      }
    })

    return {
      now: nowIso(),
      service: {
        name: 'dsh-oneteam',
        version: '0.5.0',
        startedAt: this.startedAt,
        stateDir: this.stateDir,
        projectsDir: this.projectsDir,
        apiRoute: '/dsh-oneteam/api',
      },
      activeProjectId: this.state.activeProjectId || projects[0]?.id || null,
      defaults: {
        cwd: path.join(os.homedir(), 'OneTeamWorkspace'),
        maxParallel: DEFAULT_SETTINGS.maxParallel,
        maxRework: DEFAULT_SETTINGS.maxRework,
        taskMaxTurns: 40,
        reviewTimeoutSec: this._defaultReviewTimeoutSec(),
        autoRun: true,
      },
      agents,
      projects,
    }
  }

  // -------------------------------------------------------------- identities
  async updateAgent(agentId, patch) {
    const agent = this.state.agents.find((a) => a.id === agentId)
    if (!agent) throw bad('AGENT_NOT_FOUND', 'Agent 不存在', 404)
    if (!isPlainObject(patch)) throw bad('INVALID_PATCH', '身份更新内容格式错误')
    const next = { ...agent, expertise: [...(agent.expertise || [])] }
    if (agent.isProductManager && patch.isDirector === true) {
      throw bad('PM_NOT_DIRECTOR', '产品经理负责需求分析与 PRD，不兼任项目总监；请保持其非总监身份')
    }
    if ('name' in patch) {
      const v = String(patch.name ?? '').trim()
      if (!v) throw bad('INVALID_NAME', '显示名不能为空')
      next.name = v.slice(0, 40)
    }
    if ('title' in patch) {
      const v = String(patch.title ?? '').trim()
      if (!v) throw bad('INVALID_TITLE', '职位不能为空')
      next.title = v.slice(0, 80)
    }
    if ('department' in patch) next.department = String(patch.department ?? '').trim().slice(0, 80)
    if ('expertise' in patch) {
      const list = splitExpertise(patch.expertise)
      if (!list.length) throw bad('INVALID_EXPERTISE', '至少保留一个擅长领域标签')
      next.expertise = list
    }
    if ('persona' in patch) {
      const v = String(patch.persona ?? '').trim()
      if (!v) throw bad('INVALID_PERSONA', '工作准则不能为空')
      next.persona = v.slice(0, 4000)
    }
    // ---- per-agent model selection -------------------------------------
    // `model` is the selected model id ('' = provider default / inherit).
    // `llmProvider` is only meaningful for DSH, whose model routes are the
    // pair (llm provider, model). External CLIs take just `--model`.
    if ('model' in patch) {
      const v = patch.model === null || patch.model === undefined ? '' : String(patch.model).trim()
      if (v.length > 200) throw bad('INVALID_MODEL', '模型 ID 过长')
      if (v && !MODEL_ID_RE.test(v)) throw bad('INVALID_MODEL', '模型 ID 含有不支持的字符，请从模型目录中选择')
      next.model = v
    }
    if ('llmProvider' in patch && agent.provider === 'dsh') {
      const v = patch.llmProvider === null || patch.llmProvider === undefined ? '' : String(patch.llmProvider).trim()
      if (v.length > 100) throw bad('INVALID_MODEL', 'DSH 模型提供方 ID 过长')
      if (v && !MODEL_ID_RE.test(v)) throw bad('INVALID_MODEL', 'DSH 模型提供方 ID 含有不支持的字符')
      next.llmProvider = v
    }
    if (agent.provider !== 'dsh') next.llmProvider = ''
    if (agent.provider === 'dsh' && !next.model) next.llmProvider = ''
    const modelTouched = 'model' in patch
    const providerTouched = 'llmProvider' in patch && agent.provider === 'dsh'
    const selectionTouched = modelTouched || providerTouched
    // Validate against the live catalog when it is complete. If discovery
    // itself failed (offline CLI / partial warning), keep the selection
    // editable rather than blocking configuration changes.
    let info = null
    let usableCatalog = false
    if (selectionTouched && next.model) {
      try { info = await this.providers.listModels(agent) } catch { info = null }
      usableCatalog = !!(info && !info.warning && Array.isArray(info.models) && info.models.length)
    }
    if (agent.provider === 'dsh' && next.model && selectionTouched) {
      // API/MCP callers may send only `model` (even when the previous agent
      // had another provider selected). Resolve the provider from the current
      // catalog: exactly one match is filled in; several matches keep an
      // already-valid provider or demand an explicit one; unknown ids fall
      // through to the MODEL_UNSUPPORTED error below.
      if (modelTouched && !providerTouched && usableCatalog) {
        const matches = [...new Set(info.models.filter((m) => m && m.id === next.model && typeof m.provider === 'string').map((m) => m.provider))]
        if (matches.length === 1) next.llmProvider = matches[0]
        else if (matches.length > 1 && !matches.includes(next.llmProvider)) next.llmProvider = ''
      }
      if (!next.llmProvider) throw bad('MODEL_PROVIDER_REQUIRED', 'DSH 模型必须同时指定模型提供方（llmProvider）；请从模型目录中选择')
    }
    if (usableCatalog && selectionTouched) {
      const found = info.models.some((m) => m && m.id === next.model && (agent.provider !== 'dsh' || m.provider === next.llmProvider))
      if (!found) {
        const target = agent.provider === 'dsh' ? next.llmProvider + ' / ' + next.model : next.model
        throw bad('MODEL_UNSUPPORTED', '模型 ' + target + ' 不在当前引擎的可用目录中，请重新选择')
      }
    }
    let desiredEnabled = 'enabled' in patch ? patch.enabled !== false : agent.enabled !== false
    let desiredDirector = 'isDirector' in patch ? patch.isDirector === true : agent.isDirector === true
    if (agent.isProductManager) desiredDirector = false
    // Promoting someone to director enables them. Demoting or disabling a
    // director is allowed as long as at least one enabled director remains.
    if ('isDirector' in patch && patch.isDirector === true) desiredEnabled = true
    if (!desiredEnabled && (this._activeTaskCountForAgent(agentId) || this._activeRunCountForAgent(agentId))) {
      throw bad('AGENT_BUSY', '该 Agent 有正在执行的任务或验收，暂时不能停用')
    }
    const anotherEnabledDirector = this.state.agents.some((a) => a.id !== agentId && !a.isProductManager && a.isDirector && a.enabled)
    if (!(next.isProductManager ? false : (desiredDirector && desiredEnabled)) && !anotherEnabledDirector) {
      throw bad('DIRECTOR_REQUIRED', '总监池至少保留一位启用的项目总监；可先将另一位成员设为总监，或启用备用总监')
    }
    next.enabled = desiredEnabled
    next.isDirector = agent.isProductManager ? false : desiredDirector
    const idx = this.state.agents.findIndex((a) => a.id === agentId)
    this.state.agents[idx] = next
    if (!desiredEnabled && desiredDirector) {
      // Keep the director role but remove it from the active pool. A later
      // enable restores it; health cooldown is cleared on re-enable/probe.
      this._clearDirectorFailure(agentId)
    }
    if (agent.isProductManager) {
      for (const p of this.state.projects) {
        if (p.requirements) {
          p.requirements.authorName = next.name
          p.requirements.authorTitle = next.title
        }
      }
    }
    await this._save()
    return { agent: clone(next) }
  }

  async listAgentModels(agentId) {
    const agent = this.state.agents.find((a) => a.id === agentId)
    if (!agent) throw bad('AGENT_NOT_FOUND', 'Agent 不存在', 404)
    let info
    try {
      info = await this.providers.listModels(agent)
    } catch (err) {
      throw bad(err?.code || 'MODEL_LIST_FAILED', err?.message || String(err))
    }
    return {
      agentId: agent.id,
      provider: agent.provider,
      model: agent.model || '',
      llmProvider: agent.llmProvider || '',
      models: Array.isArray(info?.models) ? info.models : [],
      defaultModel: info?.defaultModel || '',
      defaultProvider: info?.defaultProvider || '',
      source: info?.source || '',
      warning: info?.warning || '',
    }
  }

  async resetAgents() {
    if (this.state.projects.some((p) => p.runs.some((r) => r.status === 'running')) || [...this._active.values()].some((s) => s.size) || this._analyzingRequirements.size) {
      throw bad('AGENTS_BUSY', '有正在执行的任务，暂时不能重置身份')
    }
    this.state.agents = clone(DEFAULT_AGENTS)
    await this._save()
    return { agents: clone(this.state.agents) }
  }

  async probeAgent(agentId) {
    const agent = this.state.agents.find((a) => a.id === agentId)
    if (!agent) throw bad('AGENT_NOT_FOUND', 'Agent 不存在', 404)
    if (this._probes.has(agentId)) throw bad('PROBE_BUSY', '该 Agent 正在测试连通性，请稍候')
    this._probes.add(agentId)
    try {
      const res = await this.providers.probe(agent)
      this._clearDirectorFailure(agentId)
      return { agentId, provider: agent.provider, model: agent.model || '', llmProvider: agent.llmProvider || '', ...res }
    } catch (err) {
      if (agent.isDirector) this._markDirectorFailure(agent, err)
      throw bad(err.code || 'PROBE_FAILED', err.message || String(err))
    } finally {
      this._probes.delete(agentId)
    }
  }

  // ---------------------------------------------------------------- projects
  async _resolveCwd(raw) {
    let cwd = String(raw ?? '').trim()
    if (!cwd) cwd = path.join(os.homedir(), 'OneTeamWorkspace')
    if (cwd === '~') cwd = os.homedir()
    else if (/^~[\\/]/.test(cwd)) cwd = path.join(os.homedir(), cwd.slice(2))
    if (!path.isAbsolute(cwd)) throw bad('INVALID_CWD', '工作目录必须是绝对路径，例如 C:\\Users\\你\\Projects\\my-app')
    cwd = path.resolve(cwd)
    try {
      await fs.mkdir(cwd, { recursive: true })
      const st = await fs.stat(cwd)
      if (!st.isDirectory()) throw new Error('不是目录')
    } catch (err) {
      throw bad('INVALID_CWD', '无法使用工作目录 ' + cwd + '：' + (err.message || String(err)))
    }
    return cwd
  }

  _parseBudget(raw) {
    if (raw === null || raw === undefined || raw === '') return null
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) throw bad('INVALID_BUDGET', '预算必须为大于 0 的数字，或留空表示不限额')
    return Math.round(n * 1e6) / 1e6
  }

  _parseProjectFields(input, creating = false) {
    const out = {}
    if (creating || 'name' in input) {
      const name = String(input.name ?? '').trim().slice(0, 80)
      if (creating && !name) throw bad('INVALID_NAME', '请填写项目名称')
      if (name || creating) out.name = name
    }
    if (creating || 'goal' in input) {
      const goal = String(input.goal ?? '').trim().slice(0, 12000)
      if (!goal) throw bad('INVALID_GOAL', '请填写项目目标')
      out.goal = goal
    }
    if (creating || 'customer' in input) out.customer = String(input.customer ?? '').trim().slice(0, 80)
    if ('budgetUsd' in input) out.budgetUsd = this._parseBudget(input.budgetUsd)
    if ('maxParallel' in input || creating) out.maxParallel = clampInt(input.maxParallel, 1, 3, DEFAULT_SETTINGS.maxParallel)
    if ('maxRework' in input || creating) out.maxRework = clampInt(input.maxRework, 0, 3, DEFAULT_SETTINGS.maxRework)
    if ('taskMaxTurns' in input || creating) out.taskMaxTurns = clampInt(input.taskMaxTurns, 2, 120, 40)
    if ('reviewTimeoutSec' in input || creating) out.reviewTimeoutSec = clampInt(input.reviewTimeoutSec, 60, 3600, this._defaultReviewTimeoutSec())
    if ('autoRun' in input || creating) {
      const raw = input.autoRun
      out.autoRun = !(raw === false || raw === 'false' || raw === 0 || raw === '0')
    }
    return out
  }

  _defaultReviewTimeoutSec() {
    return Math.max(60, Math.min(3600, Math.round((STAGE_TIMEOUTS.review || 900_000) / 1000)))
  }

  _reviewTimeoutMs(p) {
    const sec = Number(p?.reviewTimeoutSec)
    if (Number.isFinite(sec) && sec >= 60 && sec <= 3600) return Math.round(sec * 1000)
    return STAGE_TIMEOUTS.review || 900_000
  }

  async createProject(input = {}) {
    const fields = this._parseProjectFields(input, true)
    const cwd = await this._resolveCwd(input.cwd)
    const project = this._makeProject(fields, cwd)
    this._event(project, 'system', '项目已创建', '等待产品经理对接客户需求并产出 PRD。', 'info')
    this.state.projects.unshift(project)
    this.state.activeProjectId = project.id
    await this._save()
    return { project: clone(project) }
  }

  _makeProject(fields, cwd) {
    const now = nowIso()
    const id = newId('prj')
    return {
      id,
      name: fields.name,
      goal: fields.goal,
      customer: fields.customer || '',
      cwd,
      budgetUsd: fields.budgetUsd ?? null,
      maxParallel: fields.maxParallel ?? DEFAULT_SETTINGS.maxParallel,
      maxRework: fields.maxRework ?? DEFAULT_SETTINGS.maxRework,
      taskMaxTurns: fields.taskMaxTurns ?? 40,
      reviewTimeoutSec: fields.reviewTimeoutSec ?? this._defaultReviewTimeoutSec(),
      autoRun: fields.autoRun !== false,
      status: 'draft',
      tasks: [],
      runs: [],
      events: [],
      requirements: null,
      plan: null,
      finalReview: null,
      reportPath: null,
      reportUpdatedAt: null,
      createdAt: now,
      updatedAt: now,
    }
  }

  async _resolveExistingCwd(raw) {
    let cwd = String(raw ?? '').trim()
    if (!cwd) throw bad('INVALID_CWD', '请选择已有的项目文件夹')
    if (cwd === '~') cwd = os.homedir()
    else if (/^~[\\/]/.test(cwd)) cwd = path.join(os.homedir(), cwd.slice(2))
    if (!path.isAbsolute(cwd)) throw bad('INVALID_CWD', '请填写项目文件夹的绝对路径，例如 C:\\Users\\你\\Projects\\my-app')
    cwd = path.resolve(cwd)
    let st
    try {
      st = await fs.stat(cwd)
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) throw bad('FOLDER_NOT_FOUND', '找不到这个项目文件夹：' + cwd + '。请检查路径，或重新选择文件夹。')
      throw bad('INVALID_CWD', '无法读取这个文件夹：' + cwd + '：' + (err?.message || String(err)))
    }
    if (!st.isDirectory()) throw bad('INVALID_CWD', '这不是文件夹：' + cwd)
    let entries
    try { entries = await fs.readdir(cwd) } catch (err) { throw bad('INVALID_CWD', '没有权限读取这个文件夹：' + cwd) }
    if (!entries.length) throw bad('EMPTY_PROJECT_DIR', '这个文件夹是空的，不像已有的项目。请选择包含项目文件的文件夹，或使用「新建项目」从零开始。')
    return cwd
  }

  async _sameExistingDir(a, b) {
    let aa = String(a || '')
    let bb = String(b || '')
    try { aa = await fs.realpath(aa) } catch { aa = path.resolve(aa) }
    try { bb = await fs.realpath(bb) } catch { bb = path.resolve(bb) }
    return process.platform === 'win32' ? aa.toLowerCase() === bb.toLowerCase() : aa === bb
  }

  async importProject(input = {}) {
    const raw = isPlainObject(input) ? input : {}
    const cwd = await this._resolveExistingCwd(raw.cwd)
    const goal = String(raw.goal ?? '').trim().slice(0, 12000)
    if (!goal) throw bad('INVALID_GOAL', '请描述这次想在已有项目中完成的需求，产品经理会据此整理 PRD')
    for (const existing of this.state.projects) {
      if (existing.cwd && await this._sameExistingDir(existing.cwd, cwd)) {
        throw bad('FOLDER_ALREADY_LINKED', '这个文件夹已经关联项目「' + existing.name + '」。请直接在下拉框打开它；如需追加或调整需求，请在项目内提交需求反馈。')
      }
    }
    const name = String(raw.name ?? '').trim().slice(0, 80) || path.basename(cwd).trim() || '已有项目'
    const fields = this._parseProjectFields({ ...raw, name, goal }, true)
    const project = this._makeProject(fields, cwd)
    project.imported = true
    project.importedAt = nowIso()
    this._event(project, 'system', '已导入已有项目', '直接使用已有文件夹：' + cwd + '。OneTeam 不会复制或移动原有文件；产品经理将基于你的需求描述整理 PRD。', 'info')
    this.state.projects.unshift(project)
    this.state.activeProjectId = project.id
    await this._save()
    return { project: clone(project) }
  }

  async updateProject(projectId, patch = {}) {
    const p = this._project(projectId)
    if (['running', 'finalizing'].includes(p.status) || this._planning.has(p.id) || this._requirementsBusy(p)) {
      throw bad('PROJECT_BUSY', '项目正在运行、拆解或分析需求中，暂时不能修改设置')
    }
    if (!isPlainObject(patch)) throw bad('INVALID_PATCH', '项目更新内容格式错误')
    const previousGoal = p.goal
    const fields = this._parseProjectFields(patch, false)
    if ('cwd' in patch) fields.cwd = await this._resolveCwd(patch.cwd)
    Object.assign(p, fields)
    if (p.requirements && 'goal' in fields && fields.goal !== previousGoal) {
      p.requirements.stale = true
      p.requirements.updatedAt = nowIso()
      this._event(p, 'system', '项目需求已变更，PRD 需重新确认', '项目目标在需求确认后发生变化；请让产品经理基于新目标修订 PRD，并由客户重新确认后才能拆解或启动。', 'warning')
    }
    p.updatedAt = nowIso()
    this._event(p, 'system', '项目设置已更新', '执行参数已保存。', 'info')
    await this._save()
    if (p.autoRun !== false && p.status === 'draft') this._kickAuto(p.id)
    return { project: clone(p) }
  }

  async deleteProject(projectId) {
    const p = this._project(projectId)
    if (['running', 'finalizing'].includes(p.status) || this._planning.has(p.id) || this._requirementsBusy(p) || this._controllersForProject(p.id).length || this._active.get(p.id)?.size) {
      throw bad('PROJECT_BUSY', '项目正在运行或拆解中，请先终止并等待运行收尾后再删除')
    }
    this.state.projects = this.state.projects.filter((x) => x.id !== p.id)
    if (this.state.activeProjectId === p.id) this.state.activeProjectId = this.state.projects[0]?.id || null
    await this._save()
    return { deleted: projectId }
  }

  async setActiveProject(projectId) {
    const p = this._project(projectId)
    this.state.activeProjectId = p.id
    await this._save()
    return { activeProjectId: p.id }
  }

  // ------------------------------------------------------------------- tasks
  _taskFields(input, current = null) {
    const out = {}
    if (!current || 'title' in input) {
      const title = String(input.title ?? '').trim().slice(0, 120)
      if (!title) throw bad('INVALID_TITLE', '请填写工单标题')
      out.title = title
    }
    if (!current || 'description' in input) out.description = String(input.description ?? '').trim().slice(0, 5000)
    if (!current || 'deliverable' in input) out.deliverable = String(input.deliverable ?? '').trim().slice(0, 2000)
    if (!current || 'acceptance' in input) out.acceptance = String(input.acceptance ?? '').trim().slice(0, 3000)
    if (!current || 'assignee' in input) {
      const raw = String(input.assignee ?? 'auto').trim()
      if (raw === 'auto' || raw === '') out.assignee = 'auto'
      else if (workerAgents(this.state.agents).some((a) => a.id === raw)) out.assignee = raw
      else throw bad('INVALID_ASSIGNEE', '负责人必须为 auto 或已启用的团队成员（产品经理只做需求，不可被指派）')
    }
    if (!current || 'complex' in input) out.complex = input.complex === true
    // A manually assigned Codex task is by definition a complex engagement.
    const effectiveAssignee = 'assignee' in out ? out.assignee : current?.assignee
    const effectiveComplex = 'complex' in out ? out.complex : current?.complex === true
    if (effectiveAssignee === 'codex' && !effectiveComplex) out.complex = true
    return out
  }

  async addTask(projectId, input = {}) {
    const p = this._project(projectId)
    if (!['draft', 'paused', 'needs_attention'].includes(p.status) || p.runs.some((r) => r.status === 'running') || this._active.get(p.id)?.size || this._requirementsBusy(p) || this._planning.has(p.id)) {
      throw bad('PROJECT_BUSY', '只有未启动、已暂停且不在拆解/需求分析中的项目可以添加/修改工单')
    }
    if (!this._hasConfirmedPrd(p)) {
      if (p.requirements?.status === 'done' && p.requirements.data && p.requirements.stale) throw bad('PRD_STALE', '客户需求已变更，PRD 已过期；请先让产品经理重新分析并确认新版 PRD 后再添加工单')
      if (p.requirements?.status === 'done' && p.requirements.data) throw bad('PRD_UNCONFIRMED', '请先由客户确认 PRD 后再添加工单')
      throw bad('PRD_REQUIRED', '请先由产品经理完成需求分析并确认 PRD 后再添加工单')
    }
    const fields = this._taskFields(input)
    const now = nowIso()
    const order = p.tasks.length ? Math.max(...p.tasks.map((t) => Number(t.order) || 0)) + 1 : 0
    const task = {
      id: newId('tsk'),
      title: fields.title,
      description: fields.description || '',
      deliverable: fields.deliverable || '',
      acceptance: fields.acceptance || '',
      assignee: fields.assignee || 'auto',
      complex: fields.complex === true,
      agentId: null,
      agentName: null,
      dependsOn: [],
      status: 'pending',
      order,
      attempts: 0,
      reworkCount: 0,
      workerReport: '',
      review: null,
      lastRunId: null,
      error: null,
      startedAt: null,
      finishedAt: null,
      createdAt: now,
      updatedAt: now,
    }
    p.tasks.push(task)
    p.updatedAt = now
    this._event(p, 'system', '手工添加工单：' + task.title, '指派方式：' + (task.assignee === 'auto' ? '按专长自动路由' : task.assignee), 'info', { taskId: task.id })
    await this._save()
    return { task: clone(task) }
  }

  async updateTask(projectId, taskId, patch = {}) {
    const p = this._project(projectId)
    const t = this._task(p, taskId)
    if (!['draft', 'paused', 'needs_attention'].includes(p.status) || ACTIVE_TASK_STATUSES.has(t.status) || this._requirementsBusy(p) || this._planning.has(p.id)) {
      throw bad('PROJECT_BUSY', '运行中的工单或项目不能编辑；需求分析或拆解进行中也不能编辑，请先等待完成或停止')
    }
    if (!isPlainObject(patch)) throw bad('INVALID_PATCH', '工单更新内容格式错误')
    const fields = this._taskFields(patch, t)
    Object.assign(t, fields)
    if ('assignee' in fields || 'complex' in fields) { t.agentId = null; t.agentName = null }
    t.updatedAt = nowIso()
    p.updatedAt = nowIso()
    this._event(p, 'system', '工单已修改：' + t.title, '执行前调整已保存。', 'info', { taskId: t.id })
    await this._save()
    return { task: clone(t) }
  }

  async deleteTask(projectId, taskId) {
    const p = this._project(projectId)
    const t = this._task(p, taskId)
    if (!['draft', 'paused', 'needs_attention'].includes(p.status) || ACTIVE_TASK_STATUSES.has(t.status) || this._requirementsBusy(p) || this._planning.has(p.id)) {
      throw bad('PROJECT_BUSY', '运行中的工单或项目不能删除；需求分析或拆解进行中也不能删除，请先等待完成或停止')
    }
    p.tasks = p.tasks.filter((x) => x.id !== taskId)
    for (const other of p.tasks) {
      if (Array.isArray(other.dependsOn)) other.dependsOn = other.dependsOn.filter((id) => id !== taskId)
    }
    p.updatedAt = nowIso()
    this._event(p, 'system', '已删除工单：' + t.title, '', 'warning')
    await this._save()
    return { deleted: taskId }
  }

  // ----------------------------------------------------------- requirements
  async _writeRequirementFiles(p) {
    const r = p.requirements
    if (!r || !r.markdown) return
    try {
      const dir = path.join(this.projectsDir, p.id)
      await ensureDir(dir)
      const stateFile = path.join(dir, 'requirements.md')
      await fs.writeFile(stateFile, r.markdown, 'utf8')
      r.docPath = stateFile
      r.fileError = null
    } catch (err) {
      r.fileError = err?.message || String(err)
      this._log('PRD state file write failed', r.fileError)
    }
    try {
      let wsFile = path.join(p.cwd, 'docs', 'oneteam-prd.md')
      await ensureDir(path.dirname(wsFile))
      let canWrite = true
      try {
        const existing = await fs.readFile(wsFile, 'utf8')
        if (!existing.includes('<!-- oneteam:prd -->') && existing !== r.markdown) canWrite = false
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err
      }
      if (!canWrite) wsFile = path.join(p.cwd, 'docs', 'oneteam-prd-' + p.id + '.md')
      if (!pathInside(p.cwd, wsFile)) throw new Error('PRD 路径位于项目工作目录之外')
      await fs.writeFile(wsFile, r.markdown, 'utf8')
      r.workspacePath = wsFile
      r.workspaceError = null
    } catch (err) {
      r.workspacePath = ''
      r.workspaceError = err?.message || String(err)
      this._event(p, 'system', 'PRD 工作区副本写入失败', 'PRD 已保存在 OneTeam 数据目录；工作目录副本写入失败：' + r.workspaceError, 'warning')
    }
  }

  async analyzeRequirements(projectId, input = {}) {
    const p = this._project(projectId)
    if (p.status !== 'draft') throw bad('INVALID_STATE', '只有待启动且尚未开始开发的草稿项目可以进行需求分析')
    if (p.tasks.length) throw bad('TASKS_EXIST', '项目已有工单；如需重新分析需求，请先删除现有工单（已验收项目不支持重新分析）')
    if (this._planning.has(p.id) || p.plan?.status === 'running') throw bad('PLAN_BUSY', '项目正在由总监拆解工单，请等待完成')
    if (this._requirementsBusy(p)) throw bad('REQUIREMENTS_BUSY', '产品经理正在分析需求，请稍候')
    if (p.runs.some((r) => r.status === 'running')) throw bad('PROJECT_BUSY', '项目有正在运行的任务，暂时不能分析需求')
    const pm = productManagerOf(this.state.agents)
    if (!pm) throw bad('NO_PRODUCT_MANAGER', '没有可用的产品经理，请先在「团队身份」中启用产品经理')
    const rawFeedback = input && input.feedback !== undefined && input.feedback !== null
      ? String(input.feedback).trim().slice(0, 6000) : ''
    const before = p.requirements ? clone(p.requirements) : null
    const hasPrevious = !!(before && before.data)
    const targetVersion = hasPrevious ? Math.max(1, Number(before.version) || 1) + 1 : 1
    const historyBefore = Array.isArray(before?.feedbackHistory) ? before.feedbackHistory.map((x) => ({ ...x })) : []
    // 目标在确认后被改动（stale）时，即使没有新的客户留言，也要求 PM 以最新客户原话修订上一版。
    const feedback = rawFeedback || (before?.stale ? '客户已更新项目目标。请以最新客户原始需求为准，重新审视并修订上一版 PRD，删除不再适用的内容并补齐新的需求。' : '')
    const startedAt = nowIso()
    p.requirements = {
      status: 'running',
      version: hasPrevious ? (Number(before.version) || 1) : (Number(before?.version) || 0),
      data: hasPrevious ? before.data : (before?.data || null),
      markdown: before?.markdown || '',
      docPath: before?.docPath || '',
      workspacePath: before?.workspacePath || '',
      workspaceError: before?.workspaceError || null,
      runId: before?.runId || null,
      authorId: pm.id,
      authorName: pm.name,
      authorTitle: pm.title,
      startedAt,
      finishedAt: null,
      updatedAt: startedAt,
      confirmedAt: null,
      stale: before?.stale || false,
      error: null,
      pendingFeedback: rawFeedback || null,
      feedbackHistory: historyBefore,
      confirmedBy: null,
    }
    this._analyzingRequirements.add(p.id)
    const ac = new AbortController()
    const key = p.id + ':requirements'
    this._controllers.set(key, ac)
    const previousPrompt = hasPrevious ? { data: before.data, version: Number(before.version) || 1 } : null
    try {
      this._event(p, 'dispatch', '产品经理开始需求分析：' + p.name,
        pm.name + ' 正在对接客户并撰写专业 PRD（v' + targetVersion + '）' + (rawFeedback ? '，本轮已收到客户补充反馈。' : '。'),
        'info', { agentId: pm.id })
      p.updatedAt = startedAt
      await this._save()
      const prompt = buildRequirementPrompt({ project: p, agent: pm, previous: previousPrompt, feedback, feedbackHistory: historyBefore })
      const run = await this._runStage({
        project: p, task: null, kind: 'requirements', agent: pm, prompt,
        timeoutMs: STAGE_TIMEOUTS.requirements, maxTurns: 6, signal: ac.signal,
      })
      if (this.disposed) return
      const parsed = parseRequirementResponse(run.output)
      const finishedAt = nowIso()
      const version = targetVersion
      const feedbackHistory = [...historyBefore]
      if (rawFeedback) feedbackHistory.push({ at: finishedAt, version, text: rawFeedback })
      const markdown = renderRequirementMarkdown({
        project: p, data: parsed, version, pm, feedbackHistory,
        generatedAt: finishedAt, confirmedAt: null,
      })
      p.requirements = {
        status: 'done',
        version,
        data: parsed,
        markdown,
        docPath: before?.docPath || '',
        workspacePath: before?.workspacePath || '',
        workspaceError: null,
        runId: run.id,
        authorId: pm.id,
        authorName: pm.name,
        authorTitle: pm.title,
        startedAt,
        finishedAt,
        updatedAt: finishedAt,
        confirmedAt: null,
        confirmedBy: null,
        stale: false,
        error: null,
        pendingFeedback: null,
        feedbackHistory,
      }
      await this._writeRequirementFiles(p)
      p.updatedAt = finishedAt
      const loc = p.requirements.workspacePath || p.requirements.docPath || ''
      this._event(p, 'report', '产品经理完成 PRD v' + version + '：' + (parsed.title || p.name),
        (parsed.summary ? parsed.summary + '\n' : '')
        + '功能需求 ' + parsed.functionalRequirements.length + ' 条 · 用户故事 ' + parsed.userStories.length
        + ' 条 · 待澄清 ' + parsed.openQuestions.length + ' 项；'
        + (p.autoRun !== false ? '全自动交付已开启，将自动确认并进入拆解与执行。' : '等待客户确认。') + (loc ? '\nPRD：' + loc : '')
        + (p.requirements.workspaceError ? '\n工作区副本写入失败：' + p.requirements.workspaceError : ''),
        'success', { agentId: pm.id, runId: run.id })
      await this._save()
      if (p.autoRun !== false) this._kickAuto(p.id)
      return { requirements: clone(p.requirements) }
    } catch (err) {
      if (this.disposed) throw bad('ABORTED', '插件已卸载')
      const message = err?.message || String(err)
      const aborted = err?.code === 'ABORTED' || ac.signal.aborted
      const now = nowIso()
      p.updatedAt = now
      if (before && before.status === 'done' && before.data) {
        p.requirements = {
          ...clone(before),
          pendingFeedback: rawFeedback || before.pendingFeedback || null,
          updatedAt: now,
          error: null,
        }
        this._event(p, 'system', aborted ? '已停止重新分析需求，保留上一版 PRD' : '重新分析需求失败，保留上一版 PRD',
          message + '；上一版 PRD 与确认状态未受影响。', aborted ? 'warning' : 'error', { agentId: pm.id })
      } else {
        p.requirements = {
          ...p.requirements,
          status: aborted ? 'cancelled' : 'failed',
          finishedAt: now,
          updatedAt: now,
          confirmedAt: null,
          error: message,
          pendingFeedback: rawFeedback || p.requirements?.pendingFeedback || null,
        }
        this._event(p, 'system', aborted ? '需求分析已停止' : '需求分析失败', message, aborted ? 'warning' : 'error', { agentId: pm.id })
      }
      await this._save().catch(() => {})
      if (err instanceof ManagerError) throw err
      throw bad(aborted ? 'ABORTED' : 'REQUIREMENTS_FAILED', (aborted ? '需求分析已停止：' : '需求分析失败：') + message)
    } finally {
      this._controllers.delete(key)
      this._analyzingRequirements.delete(p.id)
    }
  }

  async cancelRequirements(projectId) {
    const p = this._project(projectId)
    if (!this._requirementsBusy(p)) throw bad('INVALID_STATE', '产品经理当前没有在分析需求')
    const ac = this._controllers.get(p.id + ':requirements')
    if (!ac) throw bad('INVALID_STATE', '需求分析正在收尾，请稍候')
    ac.abort(abortedError('客户已停止需求分析'))
    return { cancelling: true }
  }

  async confirmRequirements(projectId, input = {}) {
    const p = this._project(projectId)
    const r = p.requirements
    if (!r || r.status !== 'done' || !r.data) {
      if (r?.status === 'running') throw bad('REQUIREMENTS_BUSY', '产品经理正在分析需求，请等待 PRD 完成后再确认')
      throw bad('NO_PRD', '还没有可确认的产品需求文档，请先让产品经理分析需求')
    }
    if (r.stale) throw bad('PRD_STALE', '项目需求在确认后已变更，PRD 已过期；请先让产品经理重新分析并确认最新版本')
    if (input && input.version !== undefined && input.version !== null && Number(input.version) !== Number(r.version)) {
      throw bad('PRD_VERSION_MISMATCH', '产品需求文档已更新，请刷新并核对最新版本后再确认')
    }
    if (r.confirmedAt) return { requirements: clone(r), alreadyConfirmed: true }
    const autoConfirmed = input?.auto === true
    const confirmedAt = nowIso()
    const pm = productManagerOf(this.state.agents) || { id: r.authorId || 'pm', name: r.authorName || '产品经理', title: r.authorTitle || '' }
    r.confirmedAt = confirmedAt
    r.confirmedBy = autoConfirmed ? 'auto' : 'customer'
    r.updatedAt = confirmedAt
    r.markdown = renderRequirementMarkdown({
      project: p, data: r.data, version: r.version, pm, feedbackHistory: r.feedbackHistory || [],
      generatedAt: r.finishedAt || confirmedAt, confirmedAt, confirmedBy: r.confirmedBy,
    })
    await this._writeRequirementFiles(p)
    p.updatedAt = confirmedAt
    if (autoConfirmed) {
      this._event(p, 'report', '全自动推进：已自动确认 PRD v' + r.version + '：' + (r.data.title || p.name),
        '项目已开启全自动交付，客户确认门由策略自动通过；项目总监将据此拆解工单并自动进入开发、逐单验收与终验。' + (r.workspacePath || r.docPath ? '\nPRD：' + (r.workspacePath || r.docPath) : ''),
        'success', { agentId: pm.id || 'pm', auto: true })
    } else {
      this._event(p, 'report', '客户已确认 PRD v' + r.version + '：' + (r.data.title || p.name),
        '专业需求已获客户确认，项目总监可以据此拆解工单并进入开发。' + (r.workspacePath || r.docPath ? '\nPRD：' + (r.workspacePath || r.docPath) : ''),
        'success', { agentId: pm.id || 'pm' })
    }
    await this._save()
    if (p.autoRun !== false) this._kickAuto(p.id)
    return { requirements: clone(r) }
  }

  // ------------------------------------------------------------------ plan
  async planProject(projectId) {
    const p = this._project(projectId)
    if (p.status !== 'draft') throw bad('PROJECT_BUSY', '只有待启动的草稿项目可以智能拆解')
    if (this._planning.has(p.id)) throw bad('PLAN_BUSY', '项目正在拆解中，请稍候')
    if (this._requirementsBusy(p)) throw bad('REQUIREMENTS_BUSY', '产品经理正在分析需求，请等待 PRD 完成并确认后再拆解')
    if (p.tasks.length) throw bad('TASKS_EXIST', '项目已有工单。若需重新拆解，请先删除现有工单（或手工编辑）')
    if (!p.requirements || p.requirements.status !== 'done' || !p.requirements.data) {
      if (['failed', 'cancelled'].includes(p.requirements?.status)) throw bad('PRD_REQUIRED', '上次需求分析未完成；请先让产品经理重新分析需求，确认 PRD 后再拆解')
      throw bad('PRD_REQUIRED', '请先让产品经理对接客户需求并产出 PRD，并由客户确认后再由总监拆解工单')
    }
    if (p.requirements.stale) throw bad('PRD_STALE', '项目需求在 PRD 完成后已变更，请先让产品经理重新分析并由客户确认最新 PRD')
    if (!p.requirements.confirmedAt) throw bad('PRD_UNCONFIRMED', '产品需求文档（PRD）尚未由客户确认；请先查看并确认 PRD，再让总监拆解工单')
    const candidates = directorCandidates(this.state.agents)
    if (!candidates.length) throw bad('NO_DIRECTOR', '没有可用的项目总监')
    const usableFirst = candidates.find((c) => !this._directorSkipReason(c))
    if (!usableFirst) {
      const why = candidates.map((c) => c.name + '：' + this._directorSkipReason(c)).join('；')
      throw bad('NO_DIRECTOR', '总监池当前全部不可用（' + why + '）。请检查 Codex/DeepSeek 连通性后重试')
    }
    this._planning.add(p.id)
    p.plan = { status: 'running', startedAt: nowIso(), summary: '', error: null, runId: null }
    this._event(p, 'dispatch', '项目总监开始依据 PRD 拆解：' + p.name, usableFirst.name + ' 正在把已确认的 PRD v' + p.requirements.version + ' 拆成可验收工单。', 'info', { agentId: usableFirst.id })
    await this._save()
    const ac = new AbortController()
    const key = p.id + ':plan'
    this._controllers.set(key, ac)
    let activeDirector = usableFirst
    const workersOffline = workerAgents(this.state.agents)
      .filter((a) => !a.isDirector && this._directorSkipReason(a))
      .map((a) => a.id)
    try {
      const result = await this._runDirectorFallback({
        p, kind: 'plan', candidates, signal: ac.signal,
        attempt: async (agent, unavailableIds) => {
          activeDirector = agent
          const unavailable = [...new Set([...workersOffline, ...unavailableIds])]
          const prompt = buildPlanPrompt({ project: p, agents: this.state.agents, load: this._loadByAgent(), agent, unavailableIds: unavailable })
          const run = await this._runStage({ project: p, task: null, kind: 'plan', agent, prompt, timeoutMs: STAGE_TIMEOUTS.plan, maxTurns: 8, signal: ac.signal })
          const parsed = parsePlanResponse(run.output, { agents: this.state.agents, maxTasks: 5, unavailableIds: unavailable })
          return { run, parsed }
        },
      })
      if (this.disposed) return
      const { run, parsed, agent: director } = result
      const now = nowIso()
      const loadByAgent = this._loadByAgent()
      const created = []
      for (let i = 0; i < parsed.tasks.length; i++) {
        const raw = parsed.tasks[i]
        const draftTask = { title: raw.title, description: raw.description, deliverable: raw.deliverable, acceptance: raw.acceptance, assignee: raw.assignee, complex: raw.complex === true }
        const planned = routeTask(this.state.agents, draftTask, loadByAgent)
        const task = {
          id: newId('tsk'),
          title: raw.title || ('工单 ' + (i + 1)),
          description: raw.description,
          deliverable: raw.deliverable,
          acceptance: raw.acceptance,
          assignee: raw.assignee || 'auto',
          complex: raw.complex === true,
          agentId: null,
          agentName: null,
          dependsOn: raw.dependsOnIndices.map((idx) => created[idx].id).filter(Boolean),
          status: 'pending',
          order: i,
          attempts: 0,
          reworkCount: 0,
          workerReport: '',
          review: null,
          lastRunId: null,
          error: null,
          startedAt: null,
          finishedAt: null,
          createdAt: now,
          updatedAt: now,
        }
        created.push(task)
        this._log('planned task', i + 1, task.title, '→', planned?.name)
      }
      p.tasks = created
      p.plan = {
        status: 'done', startedAt: p.plan.startedAt, finishedAt: now, summary: parsed.summary, runId: run.id, error: null,
        directorId: director.id, directorName: director.name, fallbackUsed: !!result.fallback,
      }
      p.updatedAt = now
      const lines = created.map((t, i) => {
        const planned = routeTask(this.state.agents, t, loadByAgent)
        return (i + 1) + '. ' + t.title + ' → ' + agentLabel(planned) + (t.dependsOn.length ? '（有前置）' : '')
      })
      this._event(p, 'report', '总监完成拆解：' + created.length + ' 张工单', (result.fallback ? '（第一总监不可用，已由备用总监 ' + director.name + ' 完成拆解）\n' : '') + (parsed.summary ? parsed.summary + '\n' : '') + lines.join('\n'), 'success', { agentId: director.id, runId: run.id })
      await this._save()
      if (p.autoRun !== false) this._kickAuto(p.id)
      return { plan: clone(p.plan), tasks: clone(p.tasks) }
    } catch (err) {
      if (this.disposed) throw bad('ABORTED', '插件已卸载')
      const message = err?.message || String(err)
      p.plan = { status: 'failed', startedAt: p.plan?.startedAt || null, finishedAt: nowIso(), summary: '', error: message, runId: p.plan?.runId || null }
      p.updatedAt = nowIso()
      this._event(p, 'system', '项目拆解失败', message, 'error', { agentId: activeDirector.id })
      await this._save()
      if (err instanceof ManagerError) throw err
      throw bad(err?.code === 'ABORTED' ? 'ABORTED' : 'PLAN_FAILED', '拆解失败：' + message)
    } finally {
      this._controllers.delete(key)
      this._planning.delete(p.id)
    }
  }

  // ----------------------------------------------------------- project control
  async startProject(projectId) {
    const p = this._project(projectId)
    if (p.status !== 'draft') throw bad('INVALID_STATE', '只有待启动的项目可以启动')
    if (this._planning.has(p.id) || p.plan?.status === 'running') throw bad('PLAN_BUSY', '项目正在拆解中，请等待拆解完成')
    if (this._requirementsBusy(p)) throw bad('REQUIREMENTS_BUSY', '产品经理正在分析需求，请等待 PRD 完成并确认后再启动')
    if (!this._hasConfirmedPrd(p)) {
      if (p.requirements?.status === 'done' && p.requirements.data && p.requirements.stale) throw bad('PRD_STALE', '项目需求在 PRD 确认后已变更，请重新分析并确认最新 PRD 后再启动')
      if (p.requirements?.status === 'done' && p.requirements.data) throw bad('PRD_UNCONFIRMED', '产品需求文档（PRD）尚未由客户确认，请先确认 PRD 再启动项目')
      throw bad('PRD_REQUIRED', '请先由产品经理完成需求分析，并经客户确认 PRD 后再启动项目')
    }
    if (!p.tasks.length) throw bad('NO_TASKS', '还没有工单。请先让总监智能拆解，或手工添加工单')
    p.status = 'running'
    p.updatedAt = nowIso()
    this._event(p, 'system', '项目启动', '调度器启动：最多并行 ' + p.maxParallel + ' 个工单，每单最多返工 ' + p.maxRework + ' 次' + (p.budgetUsd ? '，已知成本预算 $' + p.budgetUsd : '') + '。', 'info')
    await this._save()
    this._schedule(p.id)
    return { status: p.status }
  }

  async pauseProject(projectId) {
    const p = this._project(projectId)
    if (!['running', 'finalizing'].includes(p.status)) throw bad('INVALID_STATE', '只有运行中或终验中的项目可以暂停')
    p.status = 'paused'
    p.updatedAt = nowIso()
    this._event(p, 'system', '项目已暂停', '已中止运行中的模型调用；被中断的工单会回到待委派，继续执行时重新派发。已完成的结果和花费记录保留。', 'warning')
    this._abortProject(p.id, '项目已暂停')
    await this._save()
    return { status: p.status }
  }

  async resumeProject(projectId) {
    const p = this._project(projectId)
    if (p.status !== 'paused') throw bad('INVALID_STATE', '只有已暂停的项目可以继续执行')
    p.status = 'running'
    p.updatedAt = nowIso()
    this._event(p, 'system', '继续执行项目', '调度器恢复，未完成工单重新排队。', 'info')
    await this._save()
    this._schedule(p.id)
    return { status: p.status }
  }

  async cancelProject(projectId) {
    const p = this._project(projectId)
    if (['completed', 'cancelled'].includes(p.status)) throw bad('INVALID_STATE', '项目已完成或已终止')
    p.status = 'cancelled'
    p.updatedAt = nowIso()
    const now = nowIso()
    for (const t of p.tasks) {
      if (['pending', 'blocked'].includes(t.status)) {
        t.status = 'cancelled'
        t.error = '项目已终止'
        t.finishedAt = now
        t.updatedAt = now
      }
    }
    this._event(p, 'system', '项目已终止', '所有未完成工单标记为已取消；已产生的结果与成本保留。', 'warning')
    this._abortProject(p.id, '项目已终止')
    try { await this._writeReport(p) } catch { /* non-fatal */ }
    await this._save()
    return { status: p.status }
  }

  async retryTask(projectId, taskId) {
    const p = this._project(projectId)
    const t = this._task(p, taskId)
    if (['running', 'finalizing'].includes(p.status)) throw bad('PROJECT_BUSY', '项目正在运行，请等待当前调度收尾或先暂停')
    if (!['failed', 'blocked', 'cancelled'].includes(t.status)) throw bad('INVALID_STATE', '只有未通过、被阻塞或已取消的工单可以重试')
    const now = nowIso()
    t.status = 'pending'
    t.error = null
    // 人工重试失败的工单时，保留上一轮总监验收意见作为返工输入；
    // 只有从未验收过的失败（如进程异常）才清空旧汇报从头执行。
    if (!t.review) {
      t.workerReport = ''
    }
    t.reworkCount = 0
    t.finishedAt = null
    t.startedAt = null
    t.lastRunId = null
    t.updatedAt = now
    // Give blocked downstream tasks another chance; the scheduler will re-evaluate them.
    for (const other of p.tasks) {
      if (other.id !== t.id && other.status === 'blocked') {
        other.status = 'pending'
        other.error = null
        other.updatedAt = now
      }
    }
    p.status = 'running'
    p.updatedAt = now
    this._event(p, 'system', '重试工单：' + t.title, '已重置为待委派，将重新执行并由总监再次验收。', 'info', { taskId: t.id })
    await this._save()
    this._schedule(p.id)
    return { status: p.status }
  }

  async finalReviewProject(projectId) {
    const p = this._project(projectId)
    if (['running', 'finalizing'].includes(p.status)) throw bad('PROJECT_BUSY', '项目正在运行或终验中')
    if (!p.tasks.length) throw bad('NO_TASKS', '项目还没有工单')
    const unfinished = p.tasks.filter((t) => t.status !== 'completed')
    if (unfinished.length) throw bad('TASKS_UNFINISHED', '仍有 ' + unfinished.length + ' 张工单未通过验收：' + unfinished.map((t) => t.title).slice(0, 3).join('、'))
    p.finalReview = null
    p.status = 'running'
    p.updatedAt = nowIso()
    this._event(p, 'system', '项目重新进入总监终验', '所有工单均已通过，提交项目总监复核整体交付。', 'info')
    await this._save()
    this._schedule(p.id)
    return { status: p.status }
  }

  // ------------------------------------------------------------- scheduler
  _schedule(projectId) {
    if (this.disposed) return
    if (this._scheduleRunning.has(projectId) || this._scheduleQueued.has(projectId)) {
      this._scheduleAgain.add(projectId)
      return
    }
    this._scheduleQueued.add(projectId)
    queueMicrotask(async () => {
      this._scheduleQueued.delete(projectId)
      if (this.disposed) return
      if (this._scheduleRunning.has(projectId)) { this._scheduleAgain.add(projectId); return }
      this._scheduleRunning.add(projectId)
      try {
        await this._scheduleOnce(projectId)
      } catch (err) {
        this._log('scheduler error', err?.stack || err)
      } finally {
        this._scheduleRunning.delete(projectId)
        if (this._scheduleAgain.delete(projectId)) this._schedule(projectId)
      }
    })
  }

  _readyTasks(p, active) {
    const completed = new Set(p.tasks.filter((t) => t.status === 'completed').map((t) => t.id))
    return p.tasks
      .filter((t) => t.status === 'pending' && !active.has(t.id) && (t.dependsOn || []).every((id) => completed.has(id)))
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
  }

  async _scheduleOnce(projectId) {
    let p = this.state.projects.find((x) => x.id === projectId)
    if (!p || p.status !== 'running' || this._finalizing.has(projectId)) return
    let active = this._active.get(projectId)
    if (!active) { active = new Set(); this._active.set(projectId, active) }
    const max = Math.max(1, Math.min(3, Number(p.maxParallel) || DEFAULT_SETTINGS.maxParallel))
    while (active.size < max) {
      p = this.state.projects.find((x) => x.id === projectId)
      if (!p || p.status !== 'running') break
      if (this._budgetReached(p)) {
        p.status = 'paused'
        p.updatedAt = nowIso()
        this._event(p, 'cost', '预算已用尽：项目自动暂停', '已知花费 $' + aggregateProject(p).costUsd.toFixed(4) + ' 已达到预算上限 $' + p.budgetUsd + '。可在项目设置中提高预算或终止项目后继续。', 'warning')
        await this._save()
        break
      }
      const ready = this._readyTasks(p, active)
      if (!ready.length) break
      const task = ready[0]
      const agent = this._agentForTask(p, task)
      if (!agent) {
        p.status = 'needs_attention'
        p.updatedAt = nowIso()
        this._event(p, 'system', '没有可用的执行 Agent', '请至少启用一位可用团队成员；复杂工单还需要至少一位可用的总监池成员。', 'error')
        await this._save()
        break
      }
      task.status = 'running'
      task.agentId = agent.id
      task.agentName = agent.name
      task.startedAt = nowIso()
      task.finishedAt = null
      task.error = null
      task.updatedAt = task.startedAt
      active.add(task.id)
      await this._save()
      this._runTask(projectId, task.id)
        .catch((err) => { this._log('task pipeline error', err?.stack || err) })
        .finally(() => {
          active.delete(task.id)
          if (!this.disposed) this._schedule(projectId)
        })
    }
    p = this.state.projects.find((x) => x.id === projectId)
    if (p && p.status === 'running' && active.size === 0) await this._maybeFinalize(projectId)
  }

  async _markBlocked(p) {
    let changed = true
    let any = false
    while (changed) {
      changed = false
      for (const t of p.tasks) {
        if (t.status !== 'pending') continue
        for (const depId of t.dependsOn || []) {
          const dep = p.tasks.find((x) => x.id === depId)
          if (!dep || ['failed', 'cancelled', 'blocked'].includes(dep.status)) {
            t.status = 'blocked'
            t.error = '前置工单未通过、被阻塞或已取消' + (dep ? '：' + dep.title : '')
            t.updatedAt = nowIso()
            this._event(p, 'system', '工单被阻塞：' + t.title, t.error, 'warning', { taskId: t.id })
            changed = true
            any = true
            break
          }
        }
      }
    }
    return any
  }

  async _maybeFinalize(projectId) {
    let p = this.state.projects.find((x) => x.id === projectId)
    if (!p || p.status !== 'running' || this._finalizing.has(projectId)) return
    const active = this._active.get(projectId)
    if (active && active.size > 0) return
    if (!p.tasks.length) return
    let blockedAny = await this._markBlocked(p)
    if (blockedAny) await this._save()
    p = this.state.projects.find((x) => x.id === projectId)
    if (!p || p.status !== 'running') return
    // Any ready pending work? Let the scheduler launch it instead of finalizing.
    const ready = this._readyTasks(p, new Set())
    if (ready.length) { this._schedule(projectId); return }
    // Unresolvable pending tasks (e.g. cyclic dependencies) must not leave the project stuck.
    const stranded = p.tasks.filter((t) => t.status === 'pending')
    if (stranded.length) {
      for (const t of stranded) {
        t.status = 'blocked'
        t.error = '依赖关系无法满足（可能存在循环依赖）'
        t.updatedAt = nowIso()
        this._event(p, 'system', '工单被阻塞：' + t.title, t.error, 'warning', { taskId: t.id })
      }
      blockedAny = true
      await this._save()
    }
    const unfinished = p.tasks.filter((t) => !TERMINAL_TASK_STATUSES.has(t.status))
    if (unfinished.length) return
    const badTasks = p.tasks.filter((t) => t.status !== 'completed')
    if (badTasks.length) {
      p.status = 'needs_attention'
      p.updatedAt = nowIso()
      this._event(p, 'review', '项目进入待处理', '有 ' + badTasks.length + ' 张工单未通过或被阻塞：' + badTasks.map((t) => t.title).join('、') + '。修复后请点击重试未通过工单。', 'warning')
      try { await this._writeReport(p) } catch { /* non-fatal */ }
      await this._save()
      return
    }
    if (p.finalReview?.verdict === 'pass') {
      p.status = 'completed'
      p.updatedAt = nowIso()
      await this._save()
      return
    }
    await this._runFinalReview(projectId)
  }

  async _runFinalReview(projectId) {
    const p = this.state.projects.find((x) => x.id === projectId)
    if (!p || p.status !== 'running' || this._finalizing.has(projectId)) return
    const candidates = directorCandidates(this.state.agents)
    if (!candidates.length) {
      p.status = 'needs_attention'
      this._event(p, 'system', '无法终验：没有可用的项目总监', '', 'error')
      await this._save()
      return
    }
    let activeDirector = candidates[0]
    this._finalizing.add(projectId)
    const ac = new AbortController()
    const key = projectId + ':final'
    this._controllers.set(key, ac)
    try {
      p.status = 'finalizing'
      p.updatedAt = nowIso()
      await this._save()
      const usage = aggregateProject(p)
      const totals = {
        costUsd: usage.costUsd,
        unknownCostRuns: usage.unknownCostRuns,
        inputTokens: usage.inputReportedRuns ? usage.inputTokens : null,
        outputTokens: usage.outputReportedRuns ? usage.outputTokens : null,
      }
      const finalTimeoutMs = this._reviewTimeoutMs(p)
      const finalResult = await this._runDirectorFallback({
        p, kind: 'final_review', candidates, signal: ac.signal,
        attempt: async (reviewer) => {
          activeDirector = reviewer
          if (this.disposed) throw abortedError('插件已卸载')
          if (p.status === 'paused' || p.status === 'cancelled') throw abortedError(p.status === 'paused' ? '项目已暂停' : '项目已终止')
          this._event(p, 'review', '项目进入总监终验', reviewer.name + (reviewer.directorRank === 1 ? '（第一总监）' : '（备用总监）') + ' 正在复核整体交付与验收结论。', 'info', { agentId: reviewer.id })
          await this._save()
          const prompt = buildFinalPrompt({ project: p, agent: reviewer, totals, directorName: reviewer.name, timeoutSec: Math.round(finalTimeoutMs / 1000) })
          const run = await this._runStage({ project: p, task: null, kind: 'final_review', agent: reviewer, prompt, timeoutMs: finalTimeoutMs, maxTurns: 12, signal: ac.signal })
          let parsed
          try {
            parsed = parseFinalResponse(run.output)
          } catch (err) {
            throw bad('FINAL_PARSE_FAILED', reviewer.name + ' 终验输出无法解析：' + (err.message || String(err)))
          }
          return { parsed, run }
        },
      })
      if (this.disposed) return
      if (p.status === 'paused' || p.status === 'cancelled') return
      const director = finalResult.agent
      const parsed = finalResult.parsed
      const run = finalResult.run
      const switched = !!finalResult.fallback
      p.finalReview = { ...parsed, reviewerId: director.id, reviewerName: director.name, runId: run.id, at: nowIso(), fallbackUsed: switched }
      const finalStatus = parsed.verdict === 'pass' ? 'completed' : 'needs_attention'
      p.updatedAt = nowIso()
      const detail = (switched ? '（第一总监不可用，由 ' + director.name + ' 接管完成终验）\n' : '') + parsed.reason + (parsed.issues?.length ? '\n问题：' + parsed.issues.join('；') : '') + (parsed.followUps?.length ? '\n跟进：' + parsed.followUps.join('；') : '')
      this._event(p, 'review', parsed.verdict === 'pass' ? '项目终验通过' : '项目终验未通过', detail, parsed.verdict === 'pass' ? 'success' : 'warning', { agentId: director.id, runId: run.id })
      // Publish the terminal status only after the report has been written so
      // pollers never observe a completed project with a missing reportPath.
      try { await this._writeReport(p, { status: finalStatus }) } catch (err) { this._log('report write failed', err?.message) }
      p.status = finalStatus
      p.updatedAt = nowIso()
      await this._save()
    } catch (err) {
      if (this.disposed) return
      if (p.status === 'paused' || p.status === 'cancelled') {
        await this._save().catch(() => {})
        return
      }
      const message = err?.message || String(err)
      p.finalReview = { verdict: 'error', score: 0, reason: '终验执行失败：' + message, issues: [], followUps: [], reviewerId: activeDirector.id, reviewerName: activeDirector.name, at: nowIso(), runId: null }
      p.status = 'needs_attention'
      p.updatedAt = nowIso()
      this._event(p, 'system', '总监终验执行失败', message, 'error', { agentId: activeDirector.id })
      try { await this._writeReport(p) } catch { /* non-fatal */ }
      await this._save().catch(() => {})
    } finally {
      this._controllers.delete(key)
      this._finalizing.delete(projectId)
    }
  }

  // -------------------------------------------------------------- stage/run
  async _runStage({ project: p, task, kind, agent, prompt, timeoutMs, maxTurns, signal }) {
    if (signal?.aborted) throw abortedError('已取消')
    const run = {
      id: newId('run'),
      projectId: p.id,
      taskId: task?.id || null,
      kind,
      agentId: agent.id,
      agentName: agent.name,
      agentTitle: agent.title,
      startedAt: nowIso(),
      endedAt: null,
      status: 'running',
      promptPreview: truncate(prompt, 600),
      output: '',
      error: null,
      usage: null,
      rawLogPath: null,
    }
    p.runs.push(run)
    if (p.runs.length > 500) p.runs = p.runs.slice(-500)
    await this._save()
    try {
      const res = await this.providers.run(agent, { prompt, cwd: p.cwd, kind, timeoutMs, maxTurns, signal })
      if (this.disposed) throw abortedError('插件已卸载')
      run.status = 'completed'
      run.endedAt = nowIso()
      run.output = truncate(res.text || '', kind === 'requirements' ? 80000 : 12000)
      run.usage = res.usage || null
      run.meta = res.meta || null
      await this._writeRaw(p, run, { prompt, raw: res.raw || {}, text: res.text || '', usage: res.usage, meta: res.meta })
      await this._save()
      return run
    } catch (err) {
      run.endedAt = nowIso()
      run.status = (err?.code === 'ABORTED' || signal?.aborted) ? 'cancelled' : 'failed'
      run.error = err?.message || String(err)
      run.usage = err?.usage || null
      if (!this.disposed) {
        try { await this._writeRaw(p, run, { prompt, raw: err?.raw || {}, text: '', usage: null, meta: null }) } catch { /* ignore */ }
        await this._save().catch(() => {})
      }
      throw err
    }
  }

  async _writeRaw(p, run, data) {
    try {
      const dir = path.join(this.projectsDir, p.id, 'runs')
      await ensureDir(dir)
      const file = path.join(dir, run.id + '.json')
      await writeJsonAtomic(file, {
        runId: run.id,
        projectId: p.id,
        taskId: run.taskId,
        kind: run.kind,
        agentId: run.agentId,
        agentName: run.agentName,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        status: run.status,
        error: run.error,
        prompt: truncate(data.prompt || '', 60000),
        output: truncate(data.text || '', 240000),
        usage: data.usage || null,
        meta: data.meta || null,
        raw: {
          stdout: truncate(String(data.raw?.stdout || ''), 240000),
          stderr: truncate(String(data.raw?.stderr || ''), 120000),
          args: data.raw?.args,
          childId: data.raw?.childId || null,
        },
      })
      run.rawLogPath = file
    } catch (err) {
      this._log('raw log write failed', err?.message)
    }
  }

  // ---------------------------------------------------------------- evidence
  async _scanChanged(cwd, sinceMs) {
    const out = []
    const stack = [cwd]
    const skip = new Set(['.git', 'node_modules', '.next', '.nuxt', '.cache', '__pycache__', '.venv', 'venv', '.idea', '.vscode'])
    const deadline = Date.now() + 1800
    let dirsSeen = 0
    let filesSeen = 0
    while (stack.length && out.length < 100 && Date.now() < deadline) {
      const dir = stack.pop()
      let entries
      try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { continue }
      for (const e of entries) {
        if (dirsSeen > 5000 || filesSeen > 30000 || Date.now() >= deadline) break
        if (e.isSymbolicLink()) continue
        const full = path.join(dir, e.name)
        if (e.isDirectory()) {
          if (skip.has(e.name)) continue
          dirsSeen++
          stack.push(full)
        } else if (e.isFile()) {
          filesSeen++
          try {
            const st = await fs.stat(full)
            if (st.mtimeMs >= sinceMs - 800) {
              out.push({ rel: path.relative(cwd, full).replace(/\\/g, '/'), size: st.size, mtime: st.mtimeMs })
            }
          } catch { /* ignore */ }
        }
      }
    }
    out.sort((a, b) => b.mtime - a.mtime)
    return out
  }

  _candidatePaths(task) {
    const src = [task.deliverable, task.acceptance].filter(Boolean).join('\n')
    const found = new Set()
    const looksPath = (s) => {
      if (!s || s.length > 180) return false
      if (/[*<>|?{}]/.test(s)) return false
      if (/[\r\n]/.test(s)) return false
      return /[\\/]/.test(s) || /\.[A-Za-z0-9]{1,10}$/.test(s)
    }
    for (const m of src.matchAll(/`([^`\n]{1,160})`/g)) {
      const c = m[1].trim().replace(/^\.\//, '')
      if (looksPath(c)) found.add(c)
    }
    const re = /(?:[A-Za-z0-9_\-\u4e00-\u9fff]+[\\/])*[A-Za-z0-9_\-\u4e00-\u9fff]+\.(?:md|markdown|txt|docx|doc|pdf|pptx|ppt|xlsx|xls|csv|json|html|htm|css|js|mjs|cjs|ts|tsx|jsx|py|yml|yaml|png|jpg|jpeg|svg|xml|sh|ps1|zip|exe)\b/gi
    for (const m of src.matchAll(re)) {
      const c = m[0].trim().replace(/^\.\//, '').replace(/\\/g, '/')
      if (looksPath(c)) found.add(c)
    }
    return [...found].slice(0, 8)
  }

  async _buildEvidence(p, task, { workerRun, workerAgent, isRework }) {
    const startMs = Date.parse(workerRun.startedAt) || Date.now()
    const changed = await this._scanChanged(p.cwd, startMs)
    let changedText = ''
    if (!changed.length) {
      changedText = '（未检测到新增或修改的文件；若这是纯文本/分析类工单，请直接审查简报；若要求落盘文件，请严格核查）'
    } else {
      const lines = changed.slice(0, 35).map((f) => '- ' + f.rel + ' · ' + fmtBytes(f.size) + ' · 修改于 ' + new Date(f.mtime).toLocaleTimeString('zh-CN', { hour12: false }))
      if (changed.length > 35) lines.push('- … 另有 ' + (changed.length - 35) + ' 个变更文件')
      changedText = lines.join('\n')
    }
    const candidates = this._candidatePaths(task)
    let deliverableCheck
    if (!candidates.length) {
      deliverableCheck = '未从交付物/验收标准中解析到明确文件路径；请以简报、目录变化和实际抽查为准。'
    } else {
      const parts = []
      for (const c of candidates) {
        const abs = path.isAbsolute(c) ? c : path.resolve(p.cwd, c)
        const inside = pathInside(p.cwd, abs)
        try {
          const st = await fs.stat(abs)
          if (st.isDirectory()) parts.push('✅ ' + c + '（目录存在）')
          else parts.push('✅ ' + c + '（文件存在，' + fmtBytes(st.size) + (inside ? '' : '，位于工作目录之外') + '）')
        } catch {
          parts.push('❌ ' + c + '（未找到）')
        }
      }
      deliverableCheck = parts.join('；')
    }
    const elapsedSec = Math.max(0, Math.round((Date.parse(workerRun.endedAt) - Date.parse(workerRun.startedAt)) / 1000))
    return {
      workerAgentLabel: agentLabel(workerAgent),
      attempt: task.attempts || 1,
      isRework: !!isRework,
      workerReport: task.workerReport || workerRun.output,
      elapsedSec,
      costKnown: !!workerRun.usage?.costKnown,
      costUsd: workerRun.usage?.costUsd || 0,
      changedFiles: changedText,
      deliverableCheck,
    }
  }

  // ----------------------------------------------------------- task pipeline
  _workUsable(agent, complex) {
    if (!agent || !agent.enabled || agent.isProductManager) return false
    // Codex (first director) only participates in explicitly complex work.
    if (agent.isDirector && agent.directorRank === 1 && !complex) return false
    if (this._directorCooling(agent)) return false
    if (typeof this.providers.availability === 'function') {
      try {
        const avail = this.providers.availability(agent)
        if (avail && avail.available === false) return false
      } catch { /* let the actual run surface unusual availability errors */ }
    }
    return true
  }

  _agentForTask(p, task, { excludeIds = [] } = {}) {
    const complex = task.complex === true
    const enabled = workerAgents(this.state.agents).filter((a) => !excludeIds.includes(a.id))
    if (!complex) {
      if (task.assignee && task.assignee !== 'auto') {
        const explicit = enabled.find((a) => a.id === task.assignee)
        if (explicit && !(explicit.isDirector && explicit.directorRank === 1)) return explicit
      }
      const routed = routeTask(this.state.agents, task, this._loadByAgent())
      return routed && !excludeIds.includes(routed.id) ? routed : null
    }
    // Complex work: explicit assignee first, then the director pool by rank
    // (Codex → DeepSeek backup), then any other enabled specialist. Unusable
    // or cooling directors are skipped, which makes the backup automatic.
    const ordered = []
    const push = (a) => { if (a && !ordered.some((x) => x.id === a.id)) ordered.push(a) }
    if (task.assignee && task.assignee !== 'auto') push(enabled.find((a) => a.id === task.assignee))
    for (const d of directorCandidates(this.state.agents)) if (!excludeIds.includes(d.id)) push(d)
    for (const a of enabled) push(a)
    return ordered.find((a) => this._workUsable(a, true)) || null
  }

  // Full ordered candidate list for a complex working stage. Unlike
  // _agentForTask (which picks the first usable candidate), this is passed to
  // _runDirectorFallback so a failed Codex attempt can roll over to DeepSeek.
  _workCandidates(task) {
    if (task.complex !== true) {
      const only = this._agentForTask(null, task)
      return only ? [only] : []
    }
    const enabled = workerAgents(this.state.agents)
    const ordered = []
    const push = (a) => { if (a && !ordered.some((x) => x.id === a.id)) ordered.push(a) }
    if (task.assignee && task.assignee !== 'auto') push(enabled.find((a) => a.id === task.assignee))
    for (const d of directorCandidates(this.state.agents)) push(d)
    for (const a of enabled) push(a)
    return ordered
  }

  async _runTask(projectId, taskId) {
    const key = projectId + ':' + taskId
    const ac = new AbortController()
    this._controllers.set(key, ac)
    const p = this._project(projectId)
    const task = this._task(p, taskId)
    try {
      let reworkMode = !!task.review
      while (true) {
        if (this.disposed) throw abortedError('插件已卸载')
        if (p.status === 'cancelled') throw abortedError('项目已终止')
        if (p.status !== 'running') throw abortedError('项目已暂停')
        let worker
        let workRun
        if (task.complex === true) {
          // Complex work may be led by a director. Try the explicit assignee
          // first, then Codex (first director), then DeepSeek (backup +
          // backend/algorithm lead), then the rest of the team. A failed
          // Codex attempt cools down and the next candidate takes over.
          const candidates = this._workCandidates(task)
          if (!candidates.length) throw new Error('没有可用的执行 Agent')
          const workResult = await this._runDirectorFallback({
            p, task, kind: 'work', candidates, signal: ac.signal,
            attempt: async (candidate) => {
              if (this.disposed) throw abortedError('插件已卸载')
              if (p.status === 'cancelled') throw abortedError('项目已终止')
              if (p.status !== 'running') throw abortedError('项目已暂停')
              task.agentId = candidate.id
              task.agentName = candidate.name
              task.attempts = (task.attempts || 0) + 1
              task.status = reworkMode ? 'reworking' : 'running'
              if (!task.startedAt) task.startedAt = nowIso()
              task.updatedAt = nowIso()
              this._event(p, 'dispatch', (reworkMode ? '退回返工：' : (candidate.isDirector ? '总监攻坚委派：' : '委派工单：')) + task.title,
                '项目总监 → ' + agentLabel(candidate) + ' · 第 ' + task.attempts + ' 次执行' + (reworkMode && task.review ? '\n返工要求：' + (task.review.requiredChanges?.length ? task.review.requiredChanges.join('；') : task.review.reason) : ''),
                'info', { taskId: task.id, agentId: candidate.id })
              await this._save()
              const prompt = buildWorkPrompt({ project: p, task, agent: candidate, isRework: reworkMode && !!task.review })
              const run = await this._runStage({
                project: p, task, kind: 'work', agent: candidate, prompt,
                timeoutMs: STAGE_TIMEOUTS.work, maxTurns: p.taskMaxTurns || 40, signal: ac.signal,
              })
              return { run }
            },
          })
          worker = workResult.agent
          workRun = workResult.run
        } else {
          worker = this._agentForTask(p, task)
          if (!worker) throw new Error('没有可用的执行 Agent')
          task.agentId = worker.id
          task.agentName = worker.name
          task.attempts = (task.attempts || 0) + 1
          task.status = reworkMode ? 'reworking' : 'running'
          if (!task.startedAt) task.startedAt = nowIso()
          task.updatedAt = nowIso()
          this._event(p, 'dispatch', (reworkMode ? '退回返工：' : '委派工单：') + task.title,
            '项目总监 → ' + agentLabel(worker) + ' · 第 ' + task.attempts + ' 次执行' + (reworkMode && task.review ? '\n返工要求：' + (task.review.requiredChanges?.length ? task.review.requiredChanges.join('；') : task.review.reason) : ''),
            'info', { taskId: task.id, agentId: worker.id })
          await this._save()
          const workPrompt = buildWorkPrompt({ project: p, task, agent: worker, isRework: reworkMode && !!task.review })
          workRun = await this._runStage({
            project: p, task, kind: 'work', agent: worker, prompt: workPrompt,
            timeoutMs: STAGE_TIMEOUTS.work, maxTurns: p.taskMaxTurns || 40, signal: ac.signal,
          })
        }
        if (this.disposed) throw abortedError('插件已卸载')
        if (p.status === 'cancelled') throw abortedError('项目已终止')
        if (p.status === 'paused') throw abortedError('项目已暂停')
        task.workerReport = truncate(workRun.output || '', 6000)
        task.lastRunId = workRun.id
        task.updatedAt = nowIso()
        this._event(p, 'report', '组长汇报：' + task.title,
          truncate(workRun.output || '（空汇报）', 1800) + '\n— ' + agentLabel(worker) + ' · 耗时 ' + Math.max(0, Math.round((Date.parse(workRun.endedAt) - Date.parse(workRun.startedAt)) / 1000)) + ' 秒',
          'info', { taskId: task.id, agentId: worker.id, runId: workRun.id })
        await this._save()

        const reviewerPool = reviewerCandidates(this.state.agents, worker.id)
        if (!reviewerPool.length) throw new Error('没有可用的项目总监执行验收')
        task.status = 'reviewing'
        task.updatedAt = nowIso()
        await this._save()
        const evidence = await this._buildEvidence(p, task, { workerRun: workRun, workerAgent: worker, isRework: reworkMode })
        const reviewTimeoutMs = this._reviewTimeoutMs(p)
        const reviewResult = await this._runDirectorFallback({
          p, task, kind: 'review', candidates: reviewerPool, signal: ac.signal,
          attempt: async (reviewer) => {
            if (this.disposed) throw abortedError('插件已卸载')
            if (p.status === 'cancelled') throw abortedError('项目已终止')
            if (p.status !== 'running') throw abortedError('项目已暂停')
            const selfReview = reviewer.id === worker.id
            this._event(p, 'review', selfReview ? '组长自审中：' + task.title : '总监验收中：' + task.title,
              reviewer.name + (selfReview ? ' 正在复核自己交付的工单（独立总监均不可用，启用自审兜底）。' : ' 正在独立核验交付物与验收标准。'),
              'info', { taskId: task.id, agentId: reviewer.id })
            await this._save()
            const reviewPrompt = buildReviewPrompt({ project: p, task, agent: reviewer, evidence, timeoutSec: Math.round(reviewTimeoutMs / 1000) })
            const run = await this._runStage({
              project: p, task, kind: 'review', agent: reviewer, prompt: reviewPrompt,
              timeoutMs: reviewTimeoutMs, maxTurns: 16, signal: ac.signal,
            })
            let review
            try {
              review = parseReviewResponse(run.output)
            } catch (err) {
              throw bad('REVIEW_PARSE_FAILED', reviewer.name + ' 验收输出无法解析为 JSON：' + (err.message || String(err)))
            }
            return { review, run }
          },
        })
        if (this.disposed) throw abortedError('插件已卸载')
        if (p.status === 'cancelled') throw abortedError('项目已终止')
        if (p.status === 'paused') throw abortedError('项目已暂停')
        const director = reviewResult.agent
        const review = reviewResult.review
        const reviewRun = reviewResult.run
        const selfReviewed = director.id === worker.id
        task.review = {
          ...review,
          reviewerId: director.id,
          reviewerName: director.name,
          runId: reviewRun.id,
          at: nowIso(),
        }
        task.updatedAt = nowIso()
        const detail = review.reason +
          (review.issues?.length ? '\n问题：' + review.issues.join('；') : '') +
          (review.requiredChanges?.length ? '\n必须修改：' + review.requiredChanges.join('；') : '')
        this._event(p, 'review', (review.verdict === 'pass' ? '验收通过：' : '验收未通过：') + task.title,
          detail + '\n— ' + director.name + ' · 评分 ' + review.score + '/100' + (selfReviewed ? '（自审兜底：独立总监不可用）' : (director.id !== 'codex' ? '（由 ' + director.name + ' 代行组长验收）' : '')),
          review.verdict === 'pass' ? 'success' : 'warning',
          { taskId: task.id, agentId: director.id, runId: reviewRun.id })
        if (review.verdict === 'pass') {
          task.status = 'completed'
          task.error = null
          task.finishedAt = nowIso()
          task.updatedAt = task.finishedAt
          await this._save()
          return
        }
        if ((task.reworkCount || 0) >= (p.maxRework || 0)) {
          task.status = 'failed'
          task.error = '验收未通过：' + review.reason
          task.finishedAt = nowIso()
          task.updatedAt = task.finishedAt
          await this._save()
          return
        }
        task.reworkCount = (task.reworkCount || 0) + 1
        task.status = 'reworking'
        task.updatedAt = nowIso()
        await this._save()
        reworkMode = true
      }
    } catch (err) {
      if (this.disposed) return
      try {
        if (p.status === 'paused') {
          task.status = 'pending'
          task.error = null
          task.startedAt = null
          task.updatedAt = nowIso()
          this._event(p, 'system', '工单已中断：' + task.title, '项目已暂停，继续执行时会重新派发给执行组长。', 'warning', { taskId: task.id, agentId: task.agentId })
        } else if (p.status === 'cancelled') {
          task.status = 'cancelled'
          task.error = '项目已终止'
          task.finishedAt = nowIso()
          task.updatedAt = task.finishedAt
          this._event(p, 'system', '工单已取消：' + task.title, '项目已终止。', 'warning', { taskId: task.id, agentId: task.agentId })
        } else if (err?.code === 'ABORTED') {
          task.status = 'cancelled'
          task.error = err.message || '已取消'
          task.finishedAt = nowIso()
          task.updatedAt = task.finishedAt
          this._event(p, 'system', '工单已取消：' + task.title, task.error, 'warning', { taskId: task.id, agentId: task.agentId })
        } else {
          task.status = 'failed'
          task.error = err?.message || String(err)
          task.finishedAt = nowIso()
          task.updatedAt = task.finishedAt
          this._event(p, 'system', '工单执行失败：' + task.title, task.error, 'error', { taskId: task.id, agentId: task.agentId })
        }
        await this._save().catch(() => {})
        if (p.status === 'cancelled') { try { await this._writeReport(p) } catch { /* non-fatal */ } }
      } catch { /* ignore */ }
    } finally {
      this._controllers.delete(key)
    }
  }

  // ----------------------------------------------------------------- report
  async _writeReport(p, viewOverrides = null) {
    const usage = aggregateProject(p)
    const view = viewOverrides ? { ...p, ...viewOverrides } : p
    const text = renderReport({ project: view, state: this.state, usage, now: nowIso() })
    const dir = path.join(this.projectsDir, p.id)
    await ensureDir(dir)
    const file = path.join(dir, 'report.md')
    await fs.writeFile(file, text, 'utf8')
    p.reportPath = file
    p.reportUpdatedAt = nowIso()
    return file
  }

  async getReport(projectId, { refresh = false } = {}) {
    const p = this._project(projectId)
    if (!p.reportPath || refresh) {
      try { await this._writeReport(p); await this._save() } catch (err) { throw bad('REPORT_FAILED', '生成报告失败：' + (err.message || String(err))) }
    }
    try {
      const text = await fs.readFile(p.reportPath, 'utf8')
      return { report: text, path: p.reportPath, updatedAt: p.reportUpdatedAt }
    } catch (err) {
      throw bad('REPORT_FAILED', '读取报告失败：' + (err.message || String(err)))
    }
  }
}
