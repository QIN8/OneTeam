import fs from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_AGENTS, PROVIDER_IDS } from './constants.js'
import { clone, nowIso, readJson, writeJsonAtomic, newId, truncate } from './util.js'
import { STAGE_TIMEOUTS } from './providers.js'

function normalizeAgent(raw, fallback) {
  const base = clone(fallback)
  if (!raw || typeof raw !== 'object') return base
  return {
    ...base,
    id: base.id,
    provider: base.provider,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : base.name,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 80) : base.title,
    department: typeof raw.department === 'string' ? raw.department.trim().slice(0, 80) : base.department,
    expertise: Array.isArray(raw.expertise) ? raw.expertise.map((x) => String(x).trim()).filter(Boolean).slice(0, 24) : base.expertise,
    persona: typeof raw.persona === 'string' && raw.persona.trim() ? raw.persona.trim().slice(0, 4000) : base.persona,
    enabled: raw.enabled !== false,
    isDirector: base.isProductManager === true ? false : raw.isDirector === true,
    isProductManager: base.isProductManager === true,
    // Empty model = provider default (external CLIs) or inherit the parent
    // session route (DSH). Older state files without `model` keep the new
    // per-agent default, notably Codex -> gpt-6.3-astra.
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 200) : (base.model || ''),
    llmProvider: base.provider === 'dsh' && typeof raw.llmProvider === 'string' ? raw.llmProvider.trim().slice(0, 100) : '',
    directorRank: base.directorRank ?? null,
    accent: base.accent,
  }
}

export function reconcileAgents(agents) {
  const saved = Array.isArray(agents) ? agents : []
  let result = DEFAULT_AGENTS.map((d) => normalizeAgent(saved.find((a) => a && a.id === d.id), d))
  for (const extra of saved) {
    if (!extra || !PROVIDER_IDS.includes(extra.id)) continue
    if (!result.some((a) => a.id === extra.id)) result.push(extra)
  }
  // The product manager is never a director. The leadership team is a pool:
  // several enabled directors are allowed, with the lowest directorRank serving
  // as first director and the next rank as the automatic fallback.
  const workers = result.filter((a) => !a.isProductManager)
  if (!workers.some((a) => a.enabled)) workers.forEach((a) => { a.enabled = true })
  let enabledDirectors = workers.filter((a) => a.isDirector && a.enabled)
  if (!enabledDirectors.length) {
    const ranked = workers.filter((a) => a.enabled && Number.isFinite(a.directorRank)).sort((a, b) => a.directorRank - b.directorRank)
    const picked = ranked[0] || workers.find((a) => a.id === 'dsh' && a.enabled) || workers.find((a) => a.enabled) || workers[0]
    picked.isDirector = true
    enabledDirectors = [picked]
  }
  result.forEach((a) => {
    a.isProductManager = a.isProductManager === true
    if (a.isProductManager) a.isDirector = false
  })
  return result
}

export function normalizeRequirementsRecord(raw) {
  if (!raw || typeof raw !== 'object') return null
  const status = ['draft', 'running', 'done', 'failed', 'cancelled'].includes(raw.status)
    ? raw.status
    : (raw.data && typeof raw.data === 'object' ? 'done' : 'draft')
  const version = Number.isFinite(Number(raw.version)) ? Math.max(0, Math.round(Number(raw.version))) : (raw.data ? 1 : 0)
  const target = Number(raw.targetVersion)
  const feedbackHistory = Array.isArray(raw.feedbackHistory)
    ? raw.feedbackHistory.filter((x) => x && typeof x === 'object' && typeof x.text === 'string').map((x) => ({
      at: typeof x.at === 'string' ? x.at : null,
      version: Number.isFinite(Number(x.version)) ? Number(x.version) : null,
      text: x.text.slice(0, 4000),
    }))
    : []
  return {
    ...raw,
    status,
    version,
    targetVersion: Number.isFinite(target) && target > 0 ? target : null,
    data: raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : null,
    markdown: typeof raw.markdown === 'string' ? raw.markdown : '',
    docPath: typeof raw.docPath === 'string' ? raw.docPath : null,
    workspacePath: typeof raw.workspacePath === 'string' ? raw.workspacePath : null,
    runId: typeof raw.runId === 'string' ? raw.runId : null,
    authorId: typeof raw.authorId === 'string' ? raw.authorId : 'pm',
    authorName: typeof raw.authorName === 'string' ? raw.authorName : '',
    authorTitle: typeof raw.authorTitle === 'string' ? raw.authorTitle : '',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    confirmedAt: typeof raw.confirmedAt === 'string' ? raw.confirmedAt : null,
    confirmedBy: raw.confirmedBy === 'auto' ? 'auto' : (raw.confirmedBy === 'customer' ? 'customer' : (raw.confirmedAt ? 'customer' : null)),
    stale: raw.stale === true,
    error: raw.error ? String(raw.error).slice(0, 1200) : null,
    pendingFeedback: typeof raw.pendingFeedback === 'string' ? raw.pendingFeedback.slice(0, 4000) : '',
    feedbackHistory,
  }
}

export function emptyState() {
  return {
    version: 1,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    activeProjectId: null,
    agents: reconcileAgents(DEFAULT_AGENTS),
    projects: [],
  }
}

export function normalizeState(raw) {
  const base = emptyState()
  if (!raw || typeof raw !== 'object') return base
  const projects = Array.isArray(raw.projects) ? raw.projects.filter((p) => p && typeof p === 'object' && p.id) : []
  const defaultReviewSec = Math.max(60, Math.min(3600, Math.round((STAGE_TIMEOUTS.review || 900_000) / 1000)))
  for (const p of projects) {
    p.tasks = Array.isArray(p.tasks) ? p.tasks : []
    p.runs = Array.isArray(p.runs) ? p.runs : []
    p.events = Array.isArray(p.events) ? p.events : []
    p.maxParallel = Math.max(1, Math.min(3, Number(p.maxParallel) || 2))
    p.maxRework = Math.max(0, Math.min(3, Number.isFinite(Number(p.maxRework)) ? Number(p.maxRework) : 1))
    p.taskMaxTurns = Math.max(2, Math.min(120, Number(p.taskMaxTurns) || 40))
    const reviewSec = Number(p.reviewTimeoutSec)
    p.reviewTimeoutSec = Number.isFinite(reviewSec) && reviewSec > 0 ? Math.max(60, Math.min(3600, Math.round(reviewSec))) : defaultReviewSec
    p.budgetUsd = p.budgetUsd === null || p.budgetUsd === undefined || p.budgetUsd === '' ? null : (Number.isFinite(Number(p.budgetUsd)) && Number(p.budgetUsd) > 0 ? Number(p.budgetUsd) : null)
    if (!p.status) p.status = 'draft'
    p.autoRun = !(p.autoRun === false || p.autoRun === 'false')
    p.requirements = normalizeRequirementsRecord(p.requirements)
  }
  return {
    version: 1,
    createdAt: raw.createdAt || base.createdAt,
    updatedAt: raw.updatedAt || base.updatedAt,
    activeProjectId: projects.some((p) => p.id === raw.activeProjectId) ? raw.activeProjectId : (projects[0]?.id || null),
    agents: reconcileAgents(raw.agents),
    projects,
  }
}

export class OneTeamStore {
  constructor(file) {
    this.file = file
    this.state = null
    this._writeChain = Promise.resolve()
    this.interruptedAutoIds = new Set()
    this.interruptedRequirementIds = new Set()
    this.interruptedPlanIds = new Set()
  }

  async load() {
    const existed = await fs.stat(this.file).then(() => true).catch(() => false)
    if (!existed) {
      this.state = emptyState()
      await this.save()
      return this.state
    }
    let raw
    try {
      raw = await readJson(this.file, null)
      if (!raw) throw new Error('state file is empty or invalid JSON')
    } catch (err) {
      const backup = this.file + '.corrupt-' + Date.now()
      await fs.rename(this.file, backup).catch(() => {})
      this.state = emptyState()
      this._addEvent(null, 'system', '状态文件损坏，已重建', '损坏文件已备份到：' + backup, 'error')
      await this.save()
      return this.state
    }
    this.state = normalizeState(raw)
    const changed = this._reconcileStale()
    if (changed) await this.save()
    return this.state
  }

  _addEvent(project, type, title, detail = '', level = 'info', extra = {}) {
    if (!project) return
    project.events.push({
      id: newId('evt'),
      at: nowIso(),
      type,
      title,
      detail: String(detail ?? ''),
      level,
      ...extra,
    })
    if (project.events.length > 200) project.events = project.events.slice(-200)
    project.updatedAt = nowIso()
  }

  _reconcileStale() {
    let changed = false
    for (const p of this.state.projects) {
      let touched = false
      if (p.status === 'running' || p.status === 'finalizing') {
        if (p.autoRun !== false) this.interruptedAutoIds.add(p.id)
        p.status = 'paused'
        touched = true
        this._addEvent(p, 'system', '宿主重启：项目已暂停', p.autoRun !== false
          ? '上次运行被中断。未完成任务保留，全自动项目会在插件加载后自动继续执行。'
          : '上次运行被中断。未完成任务保留，可点击“继续执行”恢复；运行中的阶段需由调度器重新派发。', 'warning')
      }
      if (p.plan && p.plan.status === 'running') {
        if (p.autoRun !== false) this.interruptedPlanIds.add(p.id)
        p.plan.status = 'failed'
        p.plan.error = '宿主重启，拆解被中断'
        touched = true
        this._addEvent(p, 'system', '拆解被中断', p.plan.error, 'warning')
      }
      if (p.requirements && p.requirements.status === 'running') {
        if (p.autoRun !== false) this.interruptedRequirementIds.add(p.id)
        p.requirements.status = 'failed'
        p.requirements.error = '宿主重启，需求分析被中断'
        p.requirements.confirmedAt = null
        p.requirements.confirmedBy = null
        p.requirements.finishedAt = nowIso()
        p.requirements.updatedAt = nowIso()
        touched = true
        this._addEvent(p, 'system', '需求分析被中断', '宿主重启导致产品经理会话结束，请重新分析需求。', 'warning')
      }
      for (const t of p.tasks) {
        if (['running', 'reviewing', 'reworking'].includes(t.status)) {
          t.status = 'pending'
          t.startedAt = null
          touched = true
          this._addEvent(p, 'system', '工单已回到待委派：' + t.title, '上次执行因宿主重启中断，重新执行会开启新的组长会话。', 'warning', { taskId: t.id, agentId: t.agentId })
        }
      }
      for (const r of p.runs) {
        if (r.status === 'running') {
          r.status = 'cancelled'
          r.endedAt = nowIso()
          r.error = '宿主重启，运行中断'
          touched = true
        }
      }
      if (touched) { changed = true; p.updatedAt = nowIso() }
    }
    return changed
  }

  async save() {
    if (!this.state) return
    this.state.updatedAt = nowIso()
    const snapshot = JSON.stringify(this.state, null, 2)
    this._writeChain = this._writeChain.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.' + process.pid + '.' + Math.random().toString(36).slice(2, 8) + '.tmp'
      await fs.writeFile(tmp, snapshot, 'utf8')
      await fs.rename(tmp, this.file)
    })
    return this._writeChain
  }
}
