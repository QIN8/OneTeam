import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { OneTeamManager } from '../lib/manager.js'
import { OneTeamStore } from '../lib/store.js'

const PRD = {
  title: '团队周报看板 PRD',
  summary: '为小团队提供本地可用的周报收录与回顾看板。',
  background: '团队目前靠聊天记录收集周报。',
  targetUsers: ['团队负责人', '团队成员'],
  painPoints: ['周报分散'],
  goals: ['交付本地周报看板'],
  successMetrics: ['3 步内新增周报'],
  scopeIn: ['新增周报', '筛选周报'],
  scopeOut: ['账号登录'],
  userStories: ['作为成员，我希望快速记录周报（P0）'],
  functionalRequirements: [
    { id: 'FR-01', title: '新增周报', description: '填写后保存到本地。', priority: 'P0', acceptance: '保存后列表立即更新。' },
  ],
  nonFunctionalRequirements: ['只使用本地资源'],
  acceptanceCriteria: ['刷新页面后数据不丢失'],
  assumptions: ['单浏览器本地使用'],
  openQuestions: ['是否导出？'],
  risks: ['localStorage 禁用'],
}

const SIMPLE_PLAN = {
  summary: '依据 PRD 拆分为一张前端工单。',
  tasks: [{ title: '实现团队周报看板页面与交互', description: '完成新增与筛选。', deliverable: 'index.html', acceptance: '可新增并筛选周报', assignee: 'auto', dependsOn: [] }],
}

const COMPLEX_PLAN = {
  summary: '该任务涉及跨模块架构与算法攻坚，由第一总监亲自执行。',
  tasks: [{
    title: '攻克分布式一致性算法瓶颈并完成架构改造',
    description: '分析现有瓶颈，给出跨模块架构与算法方案并落地验证。',
    deliverable: 'docs/architecture.md 与改造代码',
    acceptance: '压测通过且架构评审通过',
    assignee: 'codex', complex: true, dependsOn: [],
  }],
}

async function harness({ planTasks = SIMPLE_PLAN, unavailable = [], fail = null } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'oneteam-director-'))
  const store = new OneTeamStore(path.join(tmp, 'state.json'))
  await store.load()
  const projectsDir = path.join(tmp, 'projects')
  const cwd = path.join(tmp, 'work')
  await fs.mkdir(cwd, { recursive: true })
  const calls = []
  const providers = {
    availability(agent) {
      if (unavailable.includes(agent.id)) return { available: false, detail: agent.id + ' offline (test fixture)' }
      return { available: true, detail: 'unit-fake' }
    },
    async run(agent, opts) {
      calls.push({ agentId: agent.id, kind: opts.kind, prompt: opts.prompt })
      if (fail && fail(agent, opts)) throw new Error(agent.name + ' simulated ' + opts.kind + ' outage')
      let text
      if (opts.kind === 'requirements') text = JSON.stringify(PRD)
      else if (opts.kind === 'plan') {
        assert.equal(agent.id === 'codex' || agent.id === 'dsh', true, 'planning must run in the director pool')
        text = JSON.stringify(planTasks)
      } else if (opts.kind === 'work') text = '已完成交付并自检通过。'
      else if (opts.kind === 'review') text = JSON.stringify({ verdict: 'pass', score: 93, reason: '符合 PRD 验收标准', issues: [], requiredChanges: [] })
      else if (opts.kind === 'final_review') text = JSON.stringify({ verdict: 'pass', score: 96, reason: '交付覆盖 PRD', issues: [], followUps: [] })
      else throw new Error('unexpected kind ' + opts.kind)
      return {
        ok: true, text, stopReason: 'completed',
        usage: { costUsd: 0.002, costKnown: true, inputTokens: 100, outputTokens: 20, source: 'unit-fake' },
        raw: { stdout: '', stderr: '', args: [] }, meta: { elapsedMs: 10, kind: opts.kind },
      }
    },
  }
  const mgr = new OneTeamManager({ ctx: null, store, providers, stateDir: tmp, projectsDir })
  return { tmp, mgr, calls, cwd }
}

async function waitFor(fn, label, timeoutMs = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('timeout waiting for ' + label)
}

async function begin(h, name = '团队周报助手') {
  const created = await h.mgr.createProject({ name, customer: '运营负责人', goal: '我们每周靠群消息收周报很乱，想要一个录入和查看周报的本地小工具。', cwd: h.cwd, autoRun: false })
  const id = created.project.id
  await h.mgr.analyzeRequirements(id, {})
  await h.mgr.confirmRequirements(id, { version: 1 })
  return id
}

async function cleanup(h) {
  await h.mgr.dispose().catch(() => {})
  await fs.rm(h.tmp, { recursive: true, force: true }).catch(() => {})
}

// 1) Codex CLI unavailable at discovery: the plan, review and final review all
// fall through to the DeepSeek backup director without trying Codex.
{
  const h = await harness({ unavailable: ['codex'] })
  try {
    const id = await begin(h)
    const planned = await h.mgr.planProject(id)
    assert.equal(planned.plan.directorId, 'dsh')
    assert.equal(planned.plan.fallbackUsed, true)
    await h.mgr.startProject(id)
    await waitFor(() => h.mgr._project(id).status === 'completed', 'scenario 1 completion')
    const p = h.mgr._project(id)
    assert.deepEqual(h.calls.map((c) => c.kind + ':' + c.agentId), ['requirements:pm', 'plan:dsh', 'work:codebuddy', 'review:dsh', 'final_review:dsh'])
    assert.equal(p.tasks[0].review.reviewerId, 'dsh')
    assert.equal(p.finalReview.reviewerId, 'dsh')
    assert.equal(p.finalReview.fallbackUsed, true)
    assert.ok(p.events.some((e) => /第一总监不可用，自动切换备用总监/.test(e.title)))
    const report = await fs.readFile(p.reportPath, 'utf8')
    assert.match(report, /备用总监接管/)
  } finally { await cleanup(h) }
}

// 2) Codex works for planning, then fails during review: the failed review run
// is preserved, DeepSeek takes over acceptance and final review, and Codex is
// cooling down for subsequent stages.
{
  const h = await harness({ fail: (agent, opts) => agent.id === 'codex' && opts.kind === 'review' })
  try {
    const id = await begin(h)
    const planned = await h.mgr.planProject(id)
    assert.equal(planned.plan.directorId, 'codex')
    assert.equal(planned.plan.fallbackUsed, false)
    await h.mgr.startProject(id)
    await waitFor(() => h.mgr._project(id).status === 'completed', 'scenario 2 completion')
    const p = h.mgr._project(id)
    assert.deepEqual(h.calls.map((c) => c.kind + ':' + c.agentId), ['requirements:pm', 'plan:codex', 'work:codebuddy', 'review:codex', 'review:dsh', 'final_review:dsh'])
    assert.equal(p.runs.find((r) => r.kind === 'review' && r.agentId === 'codex').status, 'failed')
    assert.equal(p.tasks[0].review.reviewerId, 'dsh')
    assert.equal(p.finalReview.reviewerId, 'dsh')
    const codex = h.mgr.snapshot().agents.find((a) => a.id === 'codex')
    assert.equal(codex.runtime.coolingDown, true)
    assert.match(h.mgr._directorSkipReason(h.mgr.state.agents.find((a) => a.id === 'codex')), /冷却中/)
    assert.ok(p.events.some((e) => /Codex.*工单验收失败.*自动切换总监|Codex.*工单验收失败，尝试切换总监/.test(e.title)))
  } finally { await cleanup(h) }
}

// 3) A complex task is executed by Codex itself after normal planning, then
// independently reviewed by the backup director DeepSeek, with Codex finalizing.
{
  const h = await harness({ planTasks: COMPLEX_PLAN })
  try {
    const id = await begin(h)
    const planned = await h.mgr.planProject(id)
    assert.equal(planned.tasks[0].complex, true)
    assert.equal(planned.tasks[0].assignee, 'codex')
    await h.mgr.startProject(id)
    await waitFor(() => h.mgr._project(id).status === 'completed', 'scenario 3 completion')
    const p = h.mgr._project(id)
    assert.deepEqual(h.calls.map((c) => c.kind + ':' + c.agentId), ['requirements:pm', 'plan:codex', 'work:codex', 'review:dsh', 'final_review:codex'])
    assert.equal(p.tasks[0].agentId, 'codex')
    assert.equal(p.tasks[0].review.reviewerId, 'dsh')
    assert.match(h.calls.find((c) => c.kind === 'work').prompt, /总监攻坚模式/)
  } finally { await cleanup(h) }
}

// 4) Complex work started by Codex fails mid-run: DeepSeek takes over the
// execution automatically, then self-reviews as a last-resort fallback because
// the only independent director (Codex) is cooling down; DeepSeek also finalizes.
{
  const h = await harness({ planTasks: COMPLEX_PLAN, fail: (agent, opts) => agent.id === 'codex' && opts.kind === 'work' })
  try {
    const id = await begin(h)
    await h.mgr.planProject(id)
    await h.mgr.startProject(id)
    await waitFor(() => h.mgr._project(id).status === 'completed', 'scenario 4 completion')
    const p = h.mgr._project(id)
    assert.deepEqual(h.calls.map((c) => c.kind + ':' + c.agentId), ['requirements:pm', 'plan:codex', 'work:codex', 'work:dsh', 'review:dsh', 'final_review:dsh'])
    assert.equal(p.tasks[0].agentId, 'dsh')
    assert.equal(p.tasks[0].agentName, 'DeepSeek Harness')
    assert.equal(p.tasks[0].attempts, 2)
    assert.equal(p.tasks[0].review.reviewerId, 'dsh')
    assert.equal(p.tasks[0].review.reviewerId, p.tasks[0].agentId, 'only remaining director self-reviews as documented fallback')
    assert.equal(p.finalReview.reviewerId, 'dsh')
    assert.ok(p.events.some((e) => /工单执行失败，自动切换执行者/.test(e.title)))
    assert.ok(p.events.some((e) => /组长自审中/.test(e.title)))
    const codex = h.mgr.snapshot().agents.find((a) => a.id === 'codex')
    assert.equal(codex.runtime.coolingDown, true)
  } finally { await cleanup(h) }
}

console.log('director tests passed: Codex first, DeepSeek backup; offline failover, runtime review failover, complex work by Codex, work fallback + self-review + final fallback')
