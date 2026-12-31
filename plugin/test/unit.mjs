import assert from 'node:assert/strict'
import { parseReviewResponse, parseFinalResponse, parsePlanResponse, buildPlanPrompt, buildWorkPrompt, buildReviewPrompt, buildFinalPrompt } from '../lib/prompts.js'
import { routeTask, directorOf, directorCandidates, reviewerCandidates } from '../lib/route.js'
import { DEFAULT_AGENTS } from '../lib/constants.js'
import { aggregateUsage } from '../lib/usage.js'
import { extractJsonValue } from '../lib/util.js'
import { parseCodebuddy, parseDoubao, parseCodex } from '../lib/providers.js'
import { OneTeamManager } from '../lib/manager.js'

const agents = DEFAULT_AGENTS
assert.equal(directorOf(agents).id, 'codex')
assert.deepEqual(directorCandidates(agents).map((a) => a.id), ['codex', 'dsh'])
assert.equal(routeTask(agents, { title: '写前端页面', assignee: 'auto' }).id, 'codebuddy')
assert.equal(routeTask(agents, { title: '整理产品需求文档并做PPT', assignee: 'auto' }).id, 'doubao')
assert.equal(routeTask(agents, { title: '实现后端API和数据库迁移', assignee: 'auto' }).id, 'dsh')
assert.equal(routeTask(agents, { title: '画一张海报', assignee: 'auto' }).id, 'doubao')
assert.equal(routeTask(agents, { title: '随便做点东西', assignee: 'codebuddy' }).id, 'codebuddy')
// Codex is reserved for explicitly complex work; DeepSeek stays the normal
// backend/algorithm owner and Codex cannot be routed on an ordinary task.
assert.equal(routeTask(agents, { title: '实现后端API和数据库迁移', assignee: 'auto' }).id, 'dsh')
assert.equal(routeTask(agents, { title: '实现后端算法服务', assignee: 'auto' }).id, 'dsh')
assert.equal(routeTask(agents, { title: '电商系统微服务架构改造', assignee: 'auto', complex: true }).id, 'codex')
assert.equal(routeTask(agents, { title: '电商系统微服务架构改造', assignee: 'codebuddy', complex: true }).id, 'codebuddy')
assert.equal(routeTask(agents, { title: '分布式算法攻坚', assignee: 'dsh', complex: true }).id, 'dsh')
assert.equal(routeTask(agents, { title: '写前端页面', assignee: 'codex', complex: false }).id, 'codebuddy')
assert.deepEqual(reviewerCandidates(agents, 'codebuddy').map((a) => a.id), ['codex', 'dsh'])
assert.deepEqual(reviewerCandidates(agents, 'codex').map((a) => a.id), ['dsh', 'codex'])
assert.deepEqual(reviewerCandidates(agents, 'dsh').map((a) => a.id), ['codex', 'dsh'])

const reviewFence = '```json\n{"verdict":"pass","score":91,"reason":"OK","issues":[],"requiredChanges":[]}\n```'
assert.equal(parseReviewResponse(reviewFence).verdict, 'pass')
assert.equal(parseReviewResponse('验收结果：\n{"verdict":"reject","score":35,"reason":"缺交付","issues":["没有文件"],"requiredChanges":["创建 README.md"]}').issues[0], '没有文件')
assert.throws(() => parseReviewResponse('{"verdict":"maybe"}'), /verdict/)
assert.equal(parseFinalResponse('{"verdict":"reject","score":50,"reason":"缺","issues":["a"],"followUps":["b"]}').followUps[0], 'b')
const plan = parsePlanResponse('prefix {"summary":"s","tasks":[{"title":"a","assignee":"codebuddy","dependsOn":[]},{"title":"b","assignee":"x","dependsOn":[0,5]}]}', { agents, maxTasks: 5 })
assert.equal(plan.tasks.length, 2)
assert.equal(plan.tasks[1].assignee, 'auto')
assert.deepEqual(plan.tasks[1].dependsOnIndices, [0])
assert.equal(extractJsonValue('logs\n[{"type":"result","result":"hello"}]\ntail', 'array')[0].result, 'hello')
const cb = parseCodebuddy(JSON.stringify([{ type: 'system' }, { type: 'result', subtype: 'success', result: 'OK', total_cost_usd: 0.0123, usage: { input_tokens: 100, output_tokens: 3, cache_read_input_tokens: 40 } }]))
assert.equal(cb.text, 'OK')
assert.equal(cb.usage.costKnown, true)
assert.equal(cb.usage.costUsd, 0.0123)
assert.equal(cb.usage.inputTokens, 100)
const db = parseDoubao(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: { type: 'text', content: 'OK' } }))
assert.equal(db.text, 'OK')
assert.equal(db.usage.costKnown, false)
const cx = parseCodex([
  '{"type":"thread.started","thread_id":"thr_1"}',
  '{"type":"item.completed","item":{"type":"agent_message","phase":"final_answer","text":"OK from codex"}}',
  '{"type":"turn.completed","usage":{"input_tokens":16785,"cached_input_tokens":3840,"output_tokens":5}}',
].join('\n'))
assert.equal(cx.text, 'OK from codex')
assert.equal(cx.usage.costKnown, false)
assert.equal(cx.usage.inputTokens, 16785)
assert.equal(cx.usage.outputTokens, 5)
assert.equal(cx.usage.cacheReadTokens, 3840)
assert.equal(cx.meta.threadId, 'thr_1')
assert.throws(() => parseCodex('{"type":"turn.completed"}'), /agent_message/)
// Plan parsing honours unavailable directors and normalizes complex flags.
const planComplex = parsePlanResponse(JSON.stringify({
  summary: 'complex plan',
  tasks: [
    { title: 'critical', assignee: 'codex', complex: true, dependsOn: [] },
    { title: 'backend', assignee: 'dsh', dependsOn: [] },
  ],
}), { agents, maxTasks: 5, unavailableIds: ['codex'] })
assert.equal(planComplex.tasks[0].assignee, 'auto')
assert.equal(planComplex.tasks[0].complex, true)
assert.equal(planComplex.tasks[1].assignee, 'dsh')
const usage = aggregateUsage([
  { agentId: 'codebuddy', status: 'completed', usage: { costUsd: 0.5, costKnown: true, inputTokens: 10, outputTokens: 5 } },
  { agentId: 'doubao', status: 'completed', usage: { costUsd: 0, costKnown: false } },
  { agentId: 'dsh', status: 'running', usage: null },
])
assert.equal(usage.costUsd, 0.5)
assert.equal(usage.unknownCostRuns, 1)
assert.equal(usage.byAgent.codebuddy.inputTokens, 10)
assert.equal(usage.byAgent.doubao.costUsd, 0)

// Manual retry keeps a prior director review so the first retried run is a
// targeted rework; a failure with no review starts clean.
function fakeManager(t) {
  const state = { agents: [], projects: [{ id: 'p1', status: 'needs_attention', maxRework: 2, tasks: [t] }] }
  const store = { state, save: async () => {}, _addEvent() {} }
  const mgr = new OneTeamManager({ ctx: null, store, providers: {}, stateDir: '.', projectsDir: '.' })
  let scheduled = 0
  mgr._schedule = () => { scheduled++ }
  return { mgr, task: t, scheduled: () => scheduled }
}
{
  const f = fakeManager({
    id: 't1', title: 'doc', status: 'failed', error: 'max rework',
    review: { verdict: 'reject', score: 78, requiredChanges: ['fix A'] }, workerReport: 'old report', reworkCount: 1,
  })
  await f.mgr.retryTask('p1', 't1')
  assert.equal(f.task.status, 'pending')
  assert.equal(f.task.reworkCount, 0)
  assert.equal(f.task.error, null)
  assert.deepEqual(f.task.review.requiredChanges, ['fix A'])
  assert.equal(f.task.workerReport, 'old report')
  assert.equal(f.scheduled(), 1)
}
{
  const f = fakeManager({
    id: 't2', title: 'ui', status: 'failed', error: 'no JSON', review: null, workerReport: 'partial', reworkCount: 0,
  })
  await f.mgr.retryTask('p1', 't2')
  assert.equal(f.task.status, 'pending')
  assert.equal(f.task.review, null)
  assert.equal(f.task.workerReport, '')
}

// Review timeout is project-level (default 900s), bounded, and reflected in prompts.
{
  const f = fakeManager({ id: 't3', title: 'doc', status: 'failed', review: null })
  const fields = f.mgr._parseProjectFields({ name: 'p', goal: 'g' }, true)
  assert.equal(fields.reviewTimeoutSec, 900)
  assert.equal(f.mgr._parseProjectFields({ reviewTimeoutSec: 5 }, false).reviewTimeoutSec, 60)
  assert.equal(f.mgr._parseProjectFields({ reviewTimeoutSec: 99999 }, false).reviewTimeoutSec, 3600)
  assert.equal(f.mgr._parseProjectFields({ reviewTimeoutSec: 'abc' }, false).reviewTimeoutSec, 900)
  assert.equal(f.mgr._reviewTimeoutMs({ reviewTimeoutSec: 840 }), 840000)
  assert.equal(f.mgr._reviewTimeoutMs({}), 900000)
  const rp = buildReviewPrompt({
    project: { name: 'p', goal: 'g', cwd: 'C:/w' }, task: { title: 't' },
    agent: DEFAULT_AGENTS.find((a) => a.id === 'dsh'), timeoutSec: 900,
    evidence: { workerAgentLabel: 'CodeBuddy', attempt: 1, isRework: false, workerReport: 'ok', elapsedSec: 1, costKnown: false, costUsd: 0, changedFiles: 'x', deliverableCheck: 'ok' },
  })
  assert.match(rp, /验收时间盒：最长约 15 分钟/)
  assert.match(rp, /不要重跑执行者的全套测试/)
  const fp = buildFinalPrompt({
    project: { name: 'p', goal: 'g', cwd: 'C:/w', tasks: [] },
    agent: DEFAULT_AGENTS.find((a) => a.id === 'dsh'), totals: {}, timeoutSec: 1800,
  })
  assert.match(fp, /验收时间盒：最长约 30 分钟/)
  assert.match(fp, /不重做各工单的完整验收/)
  // DSH 子 Agent 不得用 send_message 唤醒父会话重复工作（会绕过 OneTeam 的调度/账本并浪费 token）。
  const pp = buildPlanPrompt({ project: { name: 'p', goal: 'g', cwd: 'C:/w', maxParallel: 2 }, agents })
  const wp = buildWorkPrompt({
    project: { name: 'p', goal: 'g', cwd: 'C:/w' },
    task: { title: 't', description: 'd', deliverable: 'x', acceptance: 'a' },
    agent: DEFAULT_AGENTS.find((a) => a.id === 'codebuddy'), isRework: false,
  })
  for (const [name, text] of [['plan', pp], ['work', wp], ['review', rp], ['final', fp]]) {
    assert.match(text, /send_message/, name + ' prompt must explicitly forbid send_message to parent')
    assert.match(text, /父会话/, name + ' prompt must explain the parent-session boundary')
  }
}
console.log('unit tests passed: review timeout + prompt timebox + parent-message isolation cases included')
