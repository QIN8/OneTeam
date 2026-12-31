import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { OneTeamManager } from '../lib/manager.js'
import { OneTeamStore } from '../lib/store.js'
import { DEFAULT_AGENTS } from '../lib/constants.js'
import { productManagerOf, routeTask, validateTaskAssignee } from '../lib/route.js'
import { parseRequirementResponse, renderRequirementMarkdown, buildRequirementPrompt } from '../lib/prompts.js'

const PRD = {
  title: '团队周报看板 PRD',
  summary: '为小团队提供本地可用的周报收录与回顾看板。',
  background: '团队目前靠聊天记录收集周报，信息分散且无法按成员筛选。',
  targetUsers: ['团队负责人：需要快速了解本周进展与阻塞', '团队成员：需要低成本提交与修改周报'],
  painPoints: ['周报分散在聊天窗口', '无法快速统计完成数与阻塞数'],
  goals: ['本周内交付可离线运行的周报看板'],
  successMetrics: ['成员可在 3 步内新增一条周报'],
  scopeIn: ['新增/编辑/删除周报', '按成员筛选', '统计卡片'],
  scopeOut: ['账号登录与多人实时协作'],
  userStories: ['作为团队成员，我希望快速记录周报，以便负责人汇总（P0）'],
  functionalRequirements: [
    { id: 'FR-01', title: '新增周报', description: '填写成员、角色、状态与内容后保存到本地。', priority: 'P0', acceptance: '保存后列表与统计立即更新。' },
    { id: 'FR-02', title: '按成员筛选', description: '从下拉框选择成员，只显示其周报。', priority: 'P1', acceptance: '筛选全部成员时恢复完整列表。' },
  ],
  nonFunctionalRequirements: ['仅使用本地资源，不依赖外部 CDN'],
  acceptanceCriteria: ['刷新页面后周报不丢失'],
  assumptions: ['单个浏览器本地使用'],
  openQuestions: ['是否需要导出功能？'],
  risks: ['localStorage 被禁用时无法持久化'],
}

const PM_AGENT = DEFAULT_AGENTS.find((a) => a.id === 'pm')
assert.ok(PM_AGENT && PM_AGENT.isProductManager === true && PM_AGENT.provider === 'dsh')
assert.equal(productManagerOf(DEFAULT_AGENTS)?.id, 'pm')
assert.equal(routeTask(DEFAULT_AGENTS, { title: '整理需求文档并画原型', assignee: 'pm' }).id !== 'pm', true, 'PM must never be routed as a task assignee')
assert.equal(validateTaskAssignee(DEFAULT_AGENTS, 'pm'), null, 'PM cannot be selected as a manual assignee')
assert.equal(parseRequirementResponse('```json\n' + JSON.stringify(PRD) + '\n```').functionalRequirements[0].id, 'FR-01')
assert.throws(() => parseRequirementResponse('{"title":"空"}'), /缺少 summary/)
assert.match(buildRequirementPrompt({ project: { name: 'p', goal: 'g', customer: '客户' }, agent: PM_AGENT }), /不要调用工具/)
assert.match(buildRequirementPrompt({ project: { name: 'p', goal: 'g', customer: '客户' }, agent: PM_AGENT }), /客户原始需求/)
const plainMd = renderRequirementMarkdown({
  project: { name: 'p', goal: 'g', customer: '客户' }, data: parseRequirementResponse(JSON.stringify(PRD)), version: 1, pm: PM_AGENT, generatedAt: 'now', confirmedAt: null,
})
assert.match(plainMd, /团队周报看板 PRD/)
assert.match(plainMd, /FR-01/)
assert.match(plainMd, /需求确认状态.*待客户确认|待客户确认/)

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'oneteam-req-'))
const store = new OneTeamStore(path.join(tmp, 'state.json'))
await store.load()
const projectsDir = path.join(tmp, 'projects')
const cwd = path.join(tmp, 'work')
await fs.mkdir(cwd, { recursive: true })
const calls = []
const providers = {
  availability(agent) { return { available: true, detail: 'unit-fake' } },
  async run(agent, opts) {
    calls.push({ agentId: agent.id, kind: opts.kind, prompt: opts.prompt })
    let text
    if (opts.kind === 'requirements') text = JSON.stringify(PRD)
    else if (opts.kind === 'plan') text = JSON.stringify({
      summary: '依据 PRD 拆分为一张前端工单。',
      tasks: [{ title: '实现团队周报看板页面与交互', description: '完成新增、筛选与统计。', deliverable: 'index.html', acceptance: '可新增并筛选周报', assignee: 'auto', dependsOn: [] }],
    })
    else if (opts.kind === 'work') text = '已完成团队周报看板页面，自检通过。'
    else if (opts.kind === 'review') text = JSON.stringify({ verdict: 'pass', score: 92, reason: '符合 PRD 验收标准', issues: [], requiredChanges: [] })
    else if (opts.kind === 'final_review') text = JSON.stringify({ verdict: 'pass', score: 96, reason: '交付覆盖 PRD', issues: [], followUps: [] })
    else throw new Error('unexpected fake provider kind: ' + opts.kind)
    return {
      ok: true, text, stopReason: 'completed',
      usage: { costUsd: 0.002, costKnown: true, inputTokens: 100, outputTokens: 20, source: 'unit-fake' },
      raw: { stdout: '', stderr: '', args: [] }, meta: { elapsedMs: 12, kind: opts.kind },
    }
  },
}
const mgr = new OneTeamManager({ ctx: null, store, providers, stateDir: tmp, projectsDir })

async function waitFor(fn, label, timeoutMs = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('timeout waiting for ' + label + ': ' + JSON.stringify(mgr.snapshot().projects.map((p) => ({ status: p.status, tasks: p.tasks.map((t) => [t.status, t.error]), runs: p.runs.map((r) => [r.kind, r.status, r.error]) }))))
}

try {
  // A. Full workflow: requirements -> confirm -> plan -> start -> work -> review -> final review.
  const created = await mgr.createProject({ name: '团队周报助手', customer: '运营负责人', goal: '我们每周靠群消息收周报很乱，想要一个能录入和查看周报的本地小工具。', cwd, autoRun: false })
  const id = created.project.id
  assert.equal(created.project.customer, '运营负责人')
  assert.equal('pm' in mgr.snapshot().agents.reduce((o, a) => ((o[a.id] = a), o), {}), true)
  const pmIdle = mgr.snapshot().agents.find((a) => a.id === 'pm')
  assert.equal(pmIdle.runtime.runs, 0)
  assert.equal(pmIdle.isProductManager, true)

  await assert.rejects(mgr.planProject(id), (e) => e.code === 'PRD_REQUIRED')
  await assert.rejects(mgr.startProject(id), (e) => e.code === 'PRD_REQUIRED')
  await assert.rejects(mgr.addTask(id, { title: '临时手工单' }), (e) => e.code === 'PRD_REQUIRED')
  await assert.rejects(mgr.confirmRequirements(id), (e) => e.code === 'NO_PRD')

  const first = await mgr.analyzeRequirements(id, { feedback: '首页要有按成员筛选和统计卡片。' })
  assert.equal(first.requirements.status, 'done')
  assert.equal(first.requirements.version, 1)
  assert.equal(first.requirements.authorId, 'pm')
  assert.equal(first.requirements.confirmedAt, null)
  assert.equal(first.requirements.stale, false)
  assert.equal(first.requirements.feedbackHistory.length, 1)
  assert.match(calls.at(-1).prompt, /首页要有按成员筛选和统计卡片/)
  assert.equal(calls.at(-1).agentId, 'pm')
  assert.equal(calls.at(-1).kind, 'requirements')
  assert.match(first.requirements.markdown, /FR-01/)
  assert.ok((await fs.stat(path.join(projectsDir, id, 'requirements.md'))).isFile())
  const wsPrd = path.join(cwd, 'docs', 'oneteam-prd.md')
  assert.match(await fs.readFile(wsPrd, 'utf8'), /团队周报看板 PRD/)
  assert.equal(first.requirements.workspacePath, wsPrd)

  // PM's DSH child run must be attributable to the PM role, not to the director.
  let snap = mgr.snapshot()
  let pmRt = snap.agents.find((a) => a.id === 'pm').runtime
  assert.equal(pmRt.runs, 1)
  assert.equal(pmRt.completedRuns, 1)
  assert.equal(pmRt.costUsd, 0.002)
  assert.equal(pmRt.knownCostRuns, 1)
  assert.equal(pmRt.inputTokens, 100)
  assert.equal(pmRt.outputTokens, 20)
  assert.equal(snap.agents.find((a) => a.id === 'codex').runtime.runs, 0, 'Directors must not be credited with PM work')
  assert.equal(snap.agents.find((a) => a.id === 'dsh').runtime.runs, 0, 'Backup director must not be credited with PM work')
  assert.equal(snap.projects.find((p) => p.id === id).runs[0].kind, 'requirements')
  assert.equal(snap.projects.find((p) => p.id === id).runs[0].agentId, 'pm')

  await assert.rejects(mgr.planProject(id), (e) => e.code === 'PRD_UNCONFIRMED')
  await assert.rejects(mgr.startProject(id), (e) => e.code === 'PRD_UNCONFIRMED')
  await assert.rejects(mgr.addTask(id, { title: '提前加单' }), (e) => e.code === 'PRD_UNCONFIRMED')
  await assert.rejects(mgr.confirmRequirements(id, { version: 99 }), (e) => e.code === 'PRD_VERSION_MISMATCH')
  const confirmed = await mgr.confirmRequirements(id, { version: 1 })
  assert.ok(confirmed.requirements.confirmedAt)
  assert.match(await fs.readFile(wsPrd, 'utf8'), /已确认|客户已确认/)

  const planned = await mgr.planProject(id)
  assert.equal(planned.tasks.length, 1)
  assert.equal(planned.tasks[0].assignee, 'auto')
  const planCall = calls.find((c) => c.kind === 'plan')
  assert.equal(planCall.agentId, 'codex', 'Connected first director (Codex) leads project planning')
  assert.match(planCall.prompt, /团队周报看板 PRD|FR-01/)
  assert.match(planCall.prompt, /已确认|客户已确认|已由客户确认/)

  await mgr.startProject(id)
  await waitFor(() => mgr._project(id).status === 'completed' && !!mgr._project(id).reportPath, 'project completion and report')
  assert.deepEqual(calls.map((c) => c.kind), ['requirements', 'plan', 'work', 'review', 'final_review'])
  assert.equal(calls.find((c) => c.kind === 'work').agentId, 'codebuddy')
  assert.equal(calls.find((c) => c.kind === 'review').agentId, 'codex')
  assert.match(calls.find((c) => c.kind === 'work').prompt, /团队周报看板 PRD|PRD/)
  const done = mgr._project(id)
  assert.equal(done.tasks[0].status, 'completed')
  assert.equal(done.tasks[0].review.verdict, 'pass')
  assert.equal(done.finalReview.verdict, 'pass')
  assert.ok(done.reportPath && (await fs.stat(done.reportPath)).isFile())
  const reportText = await fs.readFile(done.reportPath, 'utf8')
  assert.match(reportText, /产品需求文档|PRD/)
  snap = mgr.snapshot()
  const byId = Object.fromEntries(snap.agents.map((a) => [a.id, a.runtime]))
  assert.equal(byId.pm.runs, 1)
  assert.equal(byId.codebuddy.runs, 1)
  assert.equal(byId.codex.runs, 3, 'First director owns plan, review and final review runs')
  assert.equal(byId.dsh.runs, 0, 'Backup director rests while Codex is healthy')
  assert.ok(Math.abs(byId.codex.costUsd - 0.006) < 1e-9)
  assert.equal(byId.pm.currentTasks.length, 0)
  assert.equal(byId.pm.status, 'idle')
  assert.equal(snap.projects.find((p) => p.id === id).usage.costUsd, 0.01)

  // B. Changing the customer goal after confirmation invalidates the PRD; PM must revise v2 and customer must reconfirm.
  const p2 = (await mgr.createProject({ name: '周报助手二期', customer: '客户B', goal: '原始目标：只做周报录入。', cwd: path.join(tmp, 'work2'), autoRun: false })).project
  const w2 = await mgr.analyzeRequirements(p2.id, {})
  assert.equal(w2.requirements.version, 1)
  await mgr.confirmRequirements(p2.id, { version: 1 })
  await mgr.updateProject(p2.id, { goal: '新目标：增加按成员筛选与统计卡片。' })
  assert.equal(mgr._project(p2.id).requirements.stale, true)
  await assert.rejects(mgr.planProject(p2.id), (e) => e.code === 'PRD_STALE')
  await assert.rejects(mgr.confirmRequirements(p2.id, { version: 1 }), (e) => e.code === 'PRD_STALE')
  const v2 = await mgr.analyzeRequirements(p2.id, { feedback: '筛选和统计是必须的。' })
  assert.equal(v2.requirements.version, 2)
  assert.equal(v2.requirements.confirmedAt, null)
  assert.equal(v2.requirements.stale, false)
  assert.equal(v2.requirements.feedbackHistory.length, 1)
  assert.equal(v2.requirements.feedbackHistory[0].text, '筛选和统计是必须的。')
  const v2Prompt = calls.at(-1).prompt
  assert.match(v2Prompt, /上一版 PRD（v1/)
  assert.match(v2Prompt, /新目标：增加按成员筛选与统计卡片/)
  assert.match(v2Prompt, /筛选和统计是必须的/)
  await assert.rejects(mgr.confirmRequirements(p2.id, { version: 1 }), (e) => e.code === 'PRD_VERSION_MISMATCH')
  await mgr.confirmRequirements(p2.id, { version: 2 })
  const planned2 = await mgr.planProject(p2.id)
  assert.equal(planned2.tasks.length, 1)

  // C. Manual tasks are allowed only once a confirmed PRD exists.
  const p3 = (await mgr.createProject({ name: '手工工单验证', customer: '客户C', goal: '验证手工建单前置条件。', cwd: path.join(tmp, 'work3'), autoRun: false })).project
  await assert.rejects(mgr.addTask(p3.id, { title: '手工单' }), (e) => e.code === 'PRD_REQUIRED')
  await mgr.analyzeRequirements(p3.id, {})
  await assert.rejects(mgr.addTask(p3.id, { title: '手工单' }), (e) => e.code === 'PRD_UNCONFIRMED')
  await mgr.confirmRequirements(p3.id, { version: 1 })
  const added = await mgr.addTask(p3.id, { title: '手工单', description: '验证手工加单', assignee: 'auto', deliverable: '', acceptance: '' })
  assert.equal(added.task.status, 'pending')
  assert.equal(added.task.title, '手工单')
  assert.equal(mgr.snapshot().projects.find((p) => p.id === p3.id).tasks.length, 1)

  console.log('requirements tests passed: PM role, PRD gate/versioning/stale revision, full delivery, per-agent usage attribution, manual task gate')
} finally {
  await mgr.dispose().catch(() => {})
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
}
