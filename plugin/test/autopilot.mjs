import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { OneTeamManager } from '../lib/manager.js'
import { OneTeamStore } from '../lib/store.js'

const PRD = {
  title: '团队周报看板 PRD',
  summary: '为小团队提供本地可用的周报收录与回顾看板。',
  background: '团队目前靠聊天记录收集周报，信息分散且无法按成员筛选。',
  targetUsers: ['团队负责人', '团队成员'],
  painPoints: ['周报分散', '无法统计'],
  goals: ['交付可离线运行的周报看板'],
  successMetrics: ['3 步内新增周报'],
  scopeIn: ['新增周报', '筛选周报'],
  scopeOut: ['多人实时协作'],
  userStories: ['作为团队成员，我希望快速记录周报（P0）'],
  functionalRequirements: [
    { id: 'FR-01', title: '新增周报', description: '填写后保存到本地。', priority: 'P0', acceptance: '列表立即更新。' },
    { id: 'FR-02', title: '筛选周报', description: '按成员筛选。', priority: 'P1', acceptance: '可以恢复全部。' },
  ],
  nonFunctionalRequirements: ['仅使用本地资源'],
  acceptanceCriteria: ['刷新后周报不丢失'],
  assumptions: ['单浏览器本地使用'],
  openQuestions: ['是否需要导出？'],
  risks: ['localStorage 可能不可用'],
}

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'oneteam-auto-'))
const stateFile = path.join(tmp, 'state.json')
const projectsDir = path.join(tmp, 'projects')
const calls = []
const providers = {
  availability() { return { available: true, detail: 'unit-fake' } },
  async run(agent, opts) {
    calls.push({ agentId: agent.id, kind: opts.kind })
    let text
    if (opts.kind === 'requirements') text = JSON.stringify(PRD)
    else if (opts.kind === 'plan') text = JSON.stringify({
      summary: '拆为一张前端工单。',
      tasks: [{ title: '实现团队周报看板', description: '完成新增、筛选与统计。', deliverable: 'index.html', acceptance: '可新增并筛选周报', assignee: 'auto', dependsOn: [] }],
    })
    else if (opts.kind === 'work') text = '已完成看板并自检通过。'
    else if (opts.kind === 'review') text = JSON.stringify({ verdict: 'pass', score: 92, reason: '符合验收标准', issues: [], requiredChanges: [] })
    else if (opts.kind === 'final_review') text = JSON.stringify({ verdict: 'pass', score: 96, reason: '交付覆盖 PRD', issues: [], followUps: [] })
    else throw new Error('unexpected provider kind: ' + opts.kind)
    return {
      ok: true, text, stopReason: 'completed',
      usage: { costUsd: 0.001, costKnown: true, inputTokens: 10, outputTokens: 5, source: 'unit-fake' },
      raw: { stdout: '', stderr: '', args: [] }, meta: { elapsedMs: 1, kind: opts.kind },
    }
  },
}

async function makeManager() {
  const store = new OneTeamStore(stateFile)
  await store.load()
  const mgr = new OneTeamManager({ ctx: null, store, providers, stateDir: tmp, projectsDir })
  return { store, mgr }
}

async function waitFor(mgr, ids, label, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (ids.every((id) => mgr._project(id).status === 'completed' && mgr._project(id).reportPath)) return
    await new Promise((r) => setTimeout(r, 20))
  }
  const detail = ids.map((id) => {
    const p = mgr._project(id)
    return { id, status: p.status, req: p.requirements?.status, plan: p.plan?.status, tasks: p.tasks.map((t) => t.status), last: p.events.at(-1)?.title }
  })
  throw new Error('timeout waiting for ' + label + ': ' + JSON.stringify(detail))
}

let first
let second
try {
  first = await makeManager()
  const { mgr, store } = first

  // A. Default autopilot: one analyze call leads to PRD -> confirm -> plan -> work -> review -> final review.
  const created = await mgr.createProject({ name: '自动周报', customer: '客户A', goal: '做一个本地周报看板。', cwd: path.join(tmp, 'a') })
  assert.equal(created.project.autoRun, true)
  const a = created.project.id
  assert.equal(mgr.snapshot().service.version, '0.5.0')
  assert.equal(mgr.snapshot().defaults.autoRun, true)
  await mgr.analyzeRequirements(a, {})
  await waitFor(mgr, [a], 'default autopilot completion')
  const doneA = mgr._project(a)
  assert.equal(doneA.requirements.confirmedBy, 'auto')
  assert.ok(doneA.requirements.confirmedAt)
  assert.equal(doneA.tasks.length, 1)
  assert.equal(doneA.tasks[0].status, 'completed')
  assert.equal(doneA.finalReview.verdict, 'pass')
  assert.deepEqual(doneA.runs.filter((r) => r.status === 'completed').map((r) => r.kind), ['requirements', 'plan', 'work', 'review', 'final_review'])
  assert.ok(doneA.events.some((e) => e.title.startsWith('全自动推进：已自动确认')))
  assert.match(doneA.requirements.markdown, /全自动推进已确认/)

  // B. Explicit opt-out keeps the manual gate.
  const manual = await mgr.createProject({ name: '手动周报', customer: '客户B', goal: '手动确认流程仍可用。', cwd: path.join(tmp, 'manual'), autoRun: false })
  assert.equal(manual.project.autoRun, false)
  const manualId = manual.project.id
  const callsBeforeManual = calls.length
  await mgr.analyzeRequirements(manualId, {})
  await new Promise((r) => setTimeout(r, 120))
  const stillManual = mgr._project(manualId)
  assert.equal(stillManual.status, 'draft')
  assert.equal(stillManual.requirements.confirmedAt, null)
  assert.equal(stillManual.tasks.length, 0)
  assert.equal(calls.length, callsBeforeManual + 1)

  // Seed a legacy (pre-autoRun) draft with a confirmed PRD and planned tasks.
  const legacy = await mgr.createProject({ name: '旧待拆解项目', customer: '客户C', goal: '验证已有待拆解项目无需手工点开始。', cwd: path.join(tmp, 'legacy'), autoRun: false })
  const legacyId = legacy.project.id
  await mgr.analyzeRequirements(legacyId, {})
  await mgr.confirmRequirements(legacyId, { version: 1 })
  await mgr.planProject(legacyId)
  assert.equal(mgr._project(legacyId).tasks.length, 1)
  assert.equal(mgr._project(legacyId).requirements.confirmedBy, 'customer')

  // Seed a running project as if the host died in the middle of a work order.
  const restart = await mgr.createProject({ name: '重启恢复项目', customer: '客户D', goal: '验证运行中项目被宿主重启后可继续。', cwd: path.join(tmp, 'restart'), autoRun: false })
  const restartId = restart.project.id
  await mgr.analyzeRequirements(restartId, {})
  await mgr.confirmRequirements(restartId, { version: 1 })
  await mgr.planProject(restartId)

  // Seed an interrupted PM analysis.
  const req = await mgr.createProject({ name: '需求中断项目', customer: '客户E', goal: '验证需求分析被宿主重启中断后可自动重试。', cwd: path.join(tmp, 'req'), autoRun: false })
  const reqId = req.project.id
  await mgr.analyzeRequirements(reqId, {})

  // Seed an interrupted planning stage.
  const plan = await mgr.createProject({ name: '拆解中断项目', customer: '客户F', goal: '验证拆解被宿主重启中断后可自动重试。', cwd: path.join(tmp, 'plan'), autoRun: false })
  const planId = plan.project.id
  await mgr.analyzeRequirements(planId, {})
  await mgr.confirmRequirements(planId, { version: 1 })

  await mgr.dispose()
  first = null

  // Rewrite the persisted state as legacy versions: no autoRun field, plus interrupted runtime states.
  const raw = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  for (const p of raw.projects) {
    if (p.id === legacyId) delete p.autoRun
    else if (p.id === restartId) {
      delete p.autoRun
      p.status = 'running'
      p.tasks[0].status = 'running'
    } else if (p.id === reqId) {
      delete p.autoRun
      p.requirements.status = 'running'
      p.requirements.confirmedAt = null
      p.requirements.confirmedBy = null
      p.requirements.finishedAt = null
      p.requirements.error = null
    } else if (p.id === planId) {
      delete p.autoRun
      p.plan = { status: 'running', startedAt: new Date().toISOString(), summary: '', error: null, runId: null }
    }
  }
  await fs.writeFile(stateFile, JSON.stringify(raw, null, 2), 'utf8')

  second = await makeManager()
  const store2 = second.store
  const mgr2 = second.mgr
  assert.equal(store2.state.projects.find((p) => p.id === legacyId).autoRun, true, 'legacy projects default to autoRun')
  assert.equal(store2.state.projects.find((p) => p.id === manualId).autoRun, false, 'explicit opt-out is preserved')
  assert.equal(store2.state.projects.find((p) => p.id === restartId).status, 'paused')
  assert.equal(store2.state.projects.find((p) => p.id === restartId).tasks[0].status, 'pending')
  assert.equal(store2.interruptedAutoIds.has(restartId), true)
  assert.equal(store2.interruptedRequirementIds.has(reqId), true)
  assert.equal(store2.interruptedPlanIds.has(planId), true)

  const resumed = await mgr2.resumeAutoPilot()
  assert.deepEqual(new Set(resumed.projectIds), new Set([legacyId, restartId, reqId, planId]))
  await waitFor(mgr2, [legacyId, restartId, reqId, planId], 'legacy and interrupted autopilot resume')

  const afterLegacy = mgr2._project(legacyId)
  assert.equal(afterLegacy.status, 'completed')
  assert.equal(afterLegacy.requirements.confirmedBy, 'customer')
  assert.equal(afterLegacy.finalReview.verdict, 'pass')

  const afterRestart = mgr2._project(restartId)
  assert.equal(afterRestart.status, 'completed')
  assert.equal(afterRestart.tasks[0].status, 'completed')
  assert.ok(afterRestart.events.some((e) => e.title === '全自动交付：宿主恢复后继续执行'))

  const afterReq = mgr2._project(reqId)
  assert.equal(afterReq.status, 'completed')
  assert.equal(afterReq.requirements.version, 2)
  assert.equal(afterReq.requirements.confirmedBy, 'auto')

  const afterPlan = mgr2._project(planId)
  assert.equal(afterPlan.status, 'completed')
  assert.equal(afterPlan.tasks.length, 1)
  assert.equal(afterPlan.requirements.confirmedBy, 'customer')

  const manualAfterResume = mgr2._project(manualId)
  assert.equal(manualAfterResume.status, 'draft')
  assert.equal(manualAfterResume.requirements.confirmedAt, null)
  assert.equal(manualAfterResume.tasks.length, 0)

  console.log('autopilot tests passed: default auto delivery, manual opt-out, legacy draft resume, interrupted running/requirements/plan recovery')
} finally {
  if (first?.mgr) await first.mgr.dispose().catch(() => {})
  if (second?.mgr) await second.mgr.dispose().catch(() => {})
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
}
