import { parseModelJson, clampInt, truncate, normalizeNewlines } from './util.js'
import { routeSummary, directorOf, workerAgents } from './route.js'
import { TASK_STATUS_LABELS } from './constants.js'

export function identityBlock(agent) {
  return [
    '## 你的身份',
    '你是「' + agent.name + '」，在 OneTeam 虚拟软件公司担任「' + agent.title + '」，所属「' + (agent.department || '未指定部门') + '」。',
    '擅长领域：' + ((agent.expertise || []).join('、') || '未指定'),
    '工作准则：' + (agent.persona || '对交付负责。'),
  ].join('\n')
}

function joinList(value, fallback = '（未列明）') {
  return Array.isArray(value) && value.length ? value.join('；') : fallback
}

/**
 * Compact PRD context injected into downstream prompts. Keeping it to the
 * actionable parts (instead of the full Markdown document) avoids paying for
 * the same prose on every worker/reviewer call.
 */
export function prdContextForPrompt(project, maxFr = 12) {
  const req = project?.requirements
  const d = req?.data
  if (!req || req.status !== 'done' || !d || typeof d !== 'object') return ''
  const lines = [
    '## 产品需求文档（PRD，已确认版本 v' + (req.version || 1) + '）',
    req.workspacePath ? '完整 PRD：' + req.workspacePath + '（只读参考；以客户原始需求与已确认内容为准）' : '',
    req.stale ? '注意：PRD 生成后项目目标已更新，以下内容可能滞后；以最新项目目标和客户反馈为准，并在交付/验收中说明发现的差异。' : '',
    '标题：' + (d.title || '产品需求文档'),
    '摘要：' + truncate(d.summary || '（无）', 500),
    '目标用户：' + truncate(joinList(d.targetUsers), 500),
    '核心目标：' + truncate(joinList(d.goals), 500),
    '成功指标：' + truncate(joinList(d.successMetrics), 500),
    '本期范围（做）：' + truncate(joinList(d.scopeIn), 700),
    '本期不做：' + truncate(joinList(d.scopeOut), 500),
  ].filter(Boolean)
  if (Array.isArray(d.userStories) && d.userStories.length) {
    lines.push('用户故事：')
    for (const [i, s] of d.userStories.slice(0, 8).entries()) lines.push('  ' + (i + 1) + '. ' + truncate(s, 240))
  }
  const frs = Array.isArray(d.functionalRequirements) ? d.functionalRequirements.slice(0, maxFr) : []
  if (frs.length) {
    lines.push('功能需求（必须逐条落实，P0 优先）：')
    for (const fr of frs) {
      lines.push(
        '  - ' + (fr.id || 'FR') + ' [' + (fr.priority || 'P1') + '] ' + (fr.title || '') + '：' +
        truncate(fr.description || '', 360) +
        (fr.acceptance ? '；验收要点：' + truncate(fr.acceptance, 220) : ''),
      )
    }
    if (Array.isArray(d.functionalRequirements) && d.functionalRequirements.length > maxFr) {
      lines.push('  （其余 ' + (d.functionalRequirements.length - maxFr) + ' 条请阅读完整 PRD）')
    }
  }
  lines.push('非功能要求：' + truncate(joinList(d.nonFunctionalRequirements), 500))
  lines.push('验收标准（整体）：' + truncate(joinList(d.acceptanceCriteria), 900))
  lines.push('已声明假设：' + truncate(joinList(d.assumptions, '（无）'), 500))
  lines.push('待澄清问题（不阻塞当前交付；按假设推进，在交付/验收中如实标注风险）：' + truncate(joinList(d.openQuestions, '（无）'), 500))
  return lines.join('\n')
}

export function buildPlanPrompt({ project, agents, load = null, agent = null, unavailableIds = [] }) {
  const director = agent || directorOf(agents)
  const prd = prdContextForPrompt(project)
  const note = unavailableIds && unavailableIds.length
    ? ['', '### 代理总监说明', '第一总监当前不可用，本次由「' + director.name + '」作为备用总监代行拆解与验收。当前不可用成员：' + unavailableIds.join('、') + '。不要把这些成员列入可指派对象，也不要把普通工单指派给第一总监；复杂任务由你自行承接或交给仍可用的主攻手。']
    : []
  return [
    identityBlock(director),
    '',
    '## 当前任务：项目拆解（只规划，不执行）',
    '你现在是项目总监。产品经理已经完成需求分析、客户已经确认了 PRD。请严格依据已确认的 PRD，把交付范围拆成可独立交付、可独立验收的工单，并分配给最擅长的执行组长。',
    '',
    '### 项目',
    '名称：' + project.name,
    '目标：' + project.goal,
    '工作目录：' + project.cwd,
    '预算：' + (project.budgetUsd ? '已知成本上限 $' + project.budgetUsd : '未设置成本上限') + '；最多并行 ' + project.maxParallel + ' 个工单。',
    '',
    ...(prd ? [prd, ''] : []),
    '### 当前可用团队（角色可由用户随时修改，按当前画像路由）',
    routeSummary(agents, load, unavailableIds),
    ...note,
    '',
    '### 拆解规则',
    '1. 拆成 1–' + 5 + ' 个工单，合起来足以达成客户已确认的 PRD 范围与项目目标；不要为凑人头硬拆，也不要遗漏 P0 功能需求或擅自扩大范围。',
    '2. 按实际专长分配：前端/交互/界面优先给 codebuddy；文档/演示/排版/视觉/图片/图文理解优先给 doubao；后端/API/数据库/数据结构/算法/性能/测试策略优先给 dsh（生成主力军）；第一总监 codex 只在复杂攻坚工单中亲自参与；产品经理 pm 只做需求分析，绝不可被指派任何执行工单。',
    '3. 每张工单必须有明确的交付物（deliverable）和可核查的验收标准（acceptance）；验收标准要具体，不要写“做好即可”。',
    '4. 独立工作尽量并行；有真实前置关系才写 dependsOn，值为 tasks 数组中的 0-based 下标（只能引用排在前面的工单）。',
    '5. 所有工单共享工作目录；需要落盘时在交付物中写清相对文件名，避免互相覆盖。',
    '6. 不要执行任何工具或修改文件；不要调用子 Agent；只输出结果。',
    '7. 不要调用 send_message 或任何向 lead、父会话、其他 Agent 发送消息的工具；OneTeam 会直接读取你的最终回复。向父会话发消息会唤醒它重复工作并浪费 token。',
    '8. 每张工单的 description 与 acceptance 要与 PRD 的需求编号/验收要点对齐（可在描述中写覆盖的 FR 编号）；若发现 PRD 内有待澄清问题，采用 PRD 已声明的假设并在描述中沿用，不要停下来提问。',
    '9. **复杂任务机制**：仅把真正高难度、跨模块、架构级、算法突破或关键疑难任务标为 "complex":true（没有把握时保持 false，不要滥用）。普通工单的 assignee 用擅长成员 id 或 auto，禁止把普通工单交给 codex。复杂任务可 `"assignee":"codex"` 由第一总监亲自攻坚；若复杂任务以后端/算法为主，可 `"assignee":"dsh"`（DeepSeek 主力）并标 complex:true；也可 assignee:"auto" 交给可用总监池。若本次由备用总监代行且 codex 不可用，复杂任务由 dsh 承接。',
    '10. 执行者可能是总监：总监亲自执行的工单，验收时会优先交给另一位可用总监；你只需照常拆单、标清交付物与验收标准。',
    '',
    '### 输出格式（严格 JSON，不要 Markdown 代码围栏，不要额外文字）',
    '{"summary":"不超过60字的拆解思路","tasks":[{"title":"工单标题","description":"要做什么、范围与约束","deliverable":"明确的交付物，如文件路径或可运行结果","acceptance":"逐条可核查的验收标准","assignee":"auto 或团队成员 id","complex":false,"dependsOn":[]}]}',
  ].join('\n')
}

export function buildWorkPrompt({ project, task, agent, isRework = false }) {
  const prd = prdContextForPrompt(project)
  const lines = [
    identityBlock(agent),
    '',
    '## 你的工作模式',
    '你是这张工单的执行组长，直接对交付负责。你可以自己动手完成全部工作；如果任务确实较大，也可以调用你自己的子 Agent 并行处理子问题，但子 Agent 的成果由你验收、整合，你只向项目总监提交一份精简汇报。不要调用其他部门成员，也不要修改工作目录以外的文件。',
    '通信约定：不要调用 send_message 向 lead、父会话或其他 Agent 发送消息，也不要请求父会话处理你的任务。OneTeam 直接读取你本次运行的最终回复；唤醒父会话只会造成重复工作与额外 token 消耗。',
    '',
    '## 项目',
    '项目名称：' + project.name,
    '项目目标：' + project.goal,
    '工作目录（你的 cwd）：' + project.cwd,
    '',
    ...(prd ? [prd, ''] : []),
    '## 工单',
    '标题：' + task.title,
    '任务说明：' + (task.description || '按标题与验收标准完成。'),
    '交付物：' + (task.deliverable || '完成后在汇报中给出结果或文件路径。'),
    '验收标准：' + (task.acceptance || '交付物真实、完整、可核查。'),
    ...(agent.isDirector && task.complex ? ['', '## 总监攻坚模式', '这张工单被标记为复杂任务，需要总监级亲自参与执行。你以总监身份直接负责本工单的攻坚与交付；普通工单不由总监承接。完成后仍按流程提交执行简报并接受逐条验收（优先由另一位总监独立评审）。'] : []),
    '',
    '## 执行要求',
    '1. 实际完成工单，不要只给计划或建议；客户已确认 PRD，实现须覆盖与工单相关的需求及验收要点。需要写文件时把成果保存在工作目录内，并在汇报里给出路径。若工单与 PRD 存在冲突，按不缩小已确认范围、且更有利于用户目标的方式处理，并在汇报的“风险”中说明。',
    '2. 完成后自己先验证（运行测试、检查文件、复核内容），不要声称未执行的验证。',
    '3. 不要删除或覆盖与本工单无关的文件。工作目录可能由多个并行工单共享：其他工单的产物由对应负责人修改，你只写自己工单的交付物。',
    '4. 完成前清理你为本工单创建的临时测试脚本、夹具等过程文件，最终只保留工单要求的交付物与既有文件；不要把临时脚本当成交付。',
    '5. 最终回复只写给项目总监的一页以内简报（≤220 字），不要粘贴完整代码或全文大段输出。简报格式：',
    '   - 完成：做了什么',
    '   - 交付：产物/文件路径或结论',
    '   - 自检：实际执行了哪些验证、结果如何',
    '   - 风险：遗留问题（没有则写“无”）',
  ]
  if (isRework && task.review) {
    lines.push(
      '',
      '## 上一轮验收未通过 — 必须返工',
      '总监结论：' + (task.review.reason || '未通过'),
      '验收评分：' + (task.review.score ?? '—'),
      '必须修改：' + ((task.review.requiredChanges || []).length ? task.review.requiredChanges.map((x, i) => '(' + (i + 1) + ') ' + x).join('；') : task.review.issues?.join('；') || '按原验收标准补齐'),
      '上一轮你的汇报（供对照）：' + truncate(task.workerReport || '（无）', 900),
      '请回到工作目录实际修复问题，补齐证据后重新汇报。不要只解释或争辩；如确实无法完成某条，也要如实说明。',
    )
  }
  return lines.join('\n')
}

export function buildReviewPrompt({ project, task, agent, evidence, timeoutSec }) {
  const prd = prdContextForPrompt(project)
  return [
    identityBlock(agent),
    '',
    '## 当前任务：独立验收（只读检查，不修改文件）',
    '你是项目总监，现在只对下面这张工单做验收。执行组长已经汇报并结束。请独立、怀疑性地核对验收标准；不要轻信汇报里的自述，也不要替执行者修复。若要确认关键事实，可只读查看工作目录中的相关文件或证据。',
    '验收时间盒：最长约 ' + Math.max(1, Math.round((Number(timeoutSec) || 900) / 60)) + ' 分钟。请优先按验收标准抽查关键交付物与必要的最小验证；不要重跑执行者的全套测试，不要逐行通读长篇文档或源码；证据足够即下结论，证据不足则明确指出缺口。',
    '注意：工作目录由多个工单共享，同一时间可能有其他工单在执行并产生文件变化。下面的文件变化清单只是线索，可能混入其他工单的产出；只把与本工单交付物直接相关的变化归责于本工单。不要因为其他工单的文件改动或临时文件而判本工单不通过；只有当冲突直接影响本工单交付物的验收标准，或本工单自身交付内容/汇报存在虚假声明时，才计入 issues。',
    '通信约定：不要调用 send_message 或任何向 lead、父会话、其他 Agent 发送消息的工具；不要唤醒父会话。你的唯一交付就是本次运行的最终回复（JSON），OneTeam 会直接读取。',
    '',
    '## 项目',
    '名称：' + project.name,
    '目标：' + project.goal,
    '工作目录：' + project.cwd,
    '',
    ...(prd ? [prd, ''] : []),
    '## 被验收工单',
    '标题：' + task.title,
    '任务说明：' + (task.description || '—'),
    '交付物要求：' + (task.deliverable || '—'),
    '验收标准：' + (task.acceptance || '交付物真实、完整、可核查。'),
    '执行组长：' + evidence.workerAgentLabel,
    '这是第 ' + evidence.attempt + ' 次执行' + (evidence.isRework ? '（含返工）' : '') + '。',
    '',
    '## 执行组长提交的简报',
    truncate(evidence.workerReport || '（空）', 1800),
    '',
    '## 可观测证据',
    '本次运行耗时：' + evidence.elapsedSec + ' 秒；已知花费：' + (evidence.costKnown ? '$' + evidence.costUsd : '未上报') + '。',
    '工作目录相对本次运行开始时的文件变化：',
    evidence.changedFiles || '（未检测到新增或修改的文件；若本工单是纯文本结论，请直接审查简报；若要求落盘文件，需严格核查）',
    '交付物路径检查：' + evidence.deliverableCheck,
    '',
    '## 判定规则',
    '1. 逐条对照验收标准，并核对已确认 PRD 中与本工单相关的需求/验收要点是否真实覆盖；只有证据充分时才判 pass。必须有实际交付；只有计划、空泛声明或明显缺项应判 reject。',
    '2. 纯文本/分析类工单，简报本身可视为交付；需要文件的工单，检查对应文件是否存在且内容满足要求。',
    '3. 不要求完美，但也不能放水：影响目标达成的关键缺口必须写进 requiredChanges，让返工可执行。',
    '4. 只输出 JSON，不要 Markdown 围栏或解释文字；issues 与 requiredChanges 用中文字符串数组，每条尽量具体、简短。',
    '',
    '输出格式：{"verdict":"pass 或 reject","score":0到100的整数,"reason":"不超过80字的验收结论","issues":["发现的问题"],"requiredChanges":["若未通过，必须修改的事项；通过则为空数组"]}',
  ].join('\n')
}

export function buildFinalPrompt({ project, agent, totals, directorName, timeoutSec }) {
  const prd = prdContextForPrompt(project)
  const taskLines = project.tasks.map((t, i) => {
    return (i + 1) + '. [' + (TASK_STATUS_LABELS[t.status] || t.status) + '] ' + t.title + ' — 执行组长：' + (t.agentName || t.agentId || '未记录') +
      '；返工 ' + (t.reworkCount || 0) + ' 次；总监评分 ' + (t.review?.score ?? '—') +
      '；验收结论：' + (t.review?.reason || '—')
  }).join('\n')
  return [
    identityBlock(agent),
    '',
    '## 当前任务：项目终验（只读抽查，不修改文件）',
    '所有工单都已验收通过。请你作为项目总监做最终验收：确认整体交付覆盖项目目标、各工单结论一致、没有明显缺口。可以只读抽查工作目录里的关键交付物；不要重新执行工单，不要修改文件。',
    '验收时间盒：最长约 ' + Math.max(1, Math.round((Number(timeoutSec) || 900) / 60)) + ' 分钟。只抽查最能证明整体目标达成的关键交付物，不重做各工单的完整验收，不逐行通读长文；足以判断时立即给出结论。',
    '通信约定：不要调用 send_message 或任何向 lead、父会话、其他 Agent 发送消息的工具；不要唤醒父会话。你的唯一交付就是本次运行的最终回复（JSON），OneTeam 会直接读取。',
    '',
    '## 项目',
    '名称：' + project.name,
    '目标：' + project.goal,
    '工作目录：' + project.cwd,
    '',
    ...(prd ? [prd, ''] : []),
    '## 工单验收摘要',
    taskLines || '（无工单）',
    '',
    '## 成本与用量',
    '已知总花费：$' + Number(totals.costUsd || 0).toFixed(4) + '；未上报费用的运行：' + (totals.unknownCostRuns || 0) + ' 次；已知输入 tokens：' + (totals.inputTokens ?? '未知') + '；输出 tokens：' + (totals.outputTokens ?? '未知') + '。',
    '预算：' + (project.budgetUsd ? '$' + project.budgetUsd : '未设置') + '。',
    '',
    '## 判定规则',
    '仅当整体交付足以达成项目目标、且已确认 PRD 的关键范围（尤其 P0 功能与整体验收标准）被真实覆盖时判 pass；如果关键目标未被覆盖、交付物缺失或验收结论存在矛盾，判 reject 并给出具体 followUps。不要因为个别小瑕疵否定全部，也不要因为已经通过初审就无条件放行。',
    '只输出 JSON，不要 Markdown 围栏：{"verdict":"pass 或 reject","score":0到100的整数,"reason":"不超过100字的终验结论","issues":["遗留问题"],"followUps":["若 reject，需跟进的具体事项"]}',
  ].join('\n')
}

function asStringList(value, max = 8) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean).slice(0, max)
  if (typeof value === 'string' && value.trim()) return [value.trim()]
  return []
}

export function parsePlanResponse(text, { agents, maxTasks = 5, unavailableIds = [] }) {
  const obj = parseModelJson(text)
  if (!obj || !Array.isArray(obj.tasks)) throw new Error('拆解结果不是有效的 JSON：缺少 tasks 数组')
  const enabled = workerAgents(agents)
  const blocked = new Set(unavailableIds || [])
  const rawTasks = obj.tasks.filter((t) => t && typeof t === 'object').slice(0, maxTasks)
  if (!rawTasks.length) throw new Error('拆解结果没有可用工单')
  const tasks = rawTasks.map((raw, index) => {
    const title = String(raw.title || '').trim().slice(0, 120) || ('工单 ' + (index + 1))
    const assigneeRaw = typeof raw.assignee === 'string' ? raw.assignee.trim() : ''
    const assignee = assigneeRaw && enabled.some((a) => a.id === assigneeRaw) && !blocked.has(assigneeRaw) ? assigneeRaw : 'auto'
    const complex = raw.complex === true || raw.complexity === 'complex' || assignee === 'codex'
    const deps = Array.isArray(raw.dependsOn)
      ? raw.dependsOn.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n < index)
      : []
    return {
      title,
      description: String(raw.description || '').trim().slice(0, 3000),
      deliverable: String(raw.deliverable || '').trim().slice(0, 1500),
      acceptance: String(raw.acceptance || '').trim().slice(0, 2000),
      assignee,
      complex,
      dependsOnIndices: [...new Set(deps)],
    }
  })
  return { summary: String(obj.summary || '').trim().slice(0, 240), tasks }
}

function normalizeVerdict(value) {
  if (value === true) return 'pass'
  if (value === false) return 'reject'
  const s = String(value ?? '').trim().toLowerCase()
  if (['pass', 'passed', 'approve', 'approved', '通过', '合格', 'accept'].includes(s)) return 'pass'
  if (['reject', 'rejected', 'fail', 'failed', '不通过', '未通过', '返工', '拒绝'].includes(s)) return 'reject'
  return null
}

export function parseReviewResponse(text) {
  const obj = parseModelJson(text)
  if (!obj) throw new Error('验收回复不是有效的 JSON')
  const verdict = normalizeVerdict(obj.verdict)
  if (!verdict) throw new Error('验收回复缺少可识别的 verdict（pass/reject）')
  return {
    verdict,
    score: clampInt(obj.score, 0, 100, verdict === 'pass' ? 80 : 40),
    reason: String(obj.reason || '').trim().slice(0, 600) || (verdict === 'pass' ? '符合验收标准。' : '未达到验收标准。'),
    issues: asStringList(obj.issues, 10),
    requiredChanges: asStringList(obj.requiredChanges ?? obj.required_changes, 10),
  }
}

export function parseFinalResponse(text) {
  const obj = parseModelJson(text)
  if (!obj) throw new Error('终验回复不是有效的 JSON')
  const verdict = normalizeVerdict(obj.verdict)
  if (!verdict) throw new Error('终验回复缺少可识别的 verdict（pass/reject）')
  return {
    verdict,
    score: clampInt(obj.score, 0, 100, verdict === 'pass' ? 85 : 50),
    reason: String(obj.reason || '').trim().slice(0, 800) || (verdict === 'pass' ? '项目终验通过。' : '项目终验未通过。'),
    issues: asStringList(obj.issues, 12),
    followUps: asStringList(obj.followUps ?? obj.follow_ups, 12),
  }
}

// ---------------------------------------------------------------------------
// Product manager: requirement discovery → structured PRD → archived Markdown
// ---------------------------------------------------------------------------

function plainText(value, max = 600) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.replace(/\r\n/g, '\n').trim().slice(0, max)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map((x) => plainText(x, 160)).filter(Boolean).join('；').slice(0, max)
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => {
        const t = plainText(v, 160)
        return t ? (k + '：' + t) : ''
      })
      .filter(Boolean).join('；').slice(0, max)
  }
  return ''
}

function textList(value, maxItems = 12, maxLen = 400) {
  const raw = Array.isArray(value) ? value : (value === null || value === undefined || value === '' ? [] : [value])
  return raw.map((x) => plainText(x, maxLen)).filter(Boolean).slice(0, maxItems)
}

function normalizePriority(value) {
  const s = String(value ?? '').trim()
  const m = s.match(/p\s*([0-2])/i)
  if (m) return 'P' + m[1]
  if (/高|紧急|必须|核心|最高|urgent|high|critical|must/i.test(s)) return 'P0'
  if (/低|可选|nice|low|optional/i.test(s)) return 'P2'
  return 'P1'
}

function normalizeUserStory(raw) {
  if (raw === null || raw === undefined) return ''
  if (typeof raw === 'string') return plainText(raw, 420)
  if (typeof raw !== 'object') return ''
  const role = plainText(raw.role ?? raw.asA ?? raw.as ?? raw.who ?? raw.user, 80)
  const want = plainText(raw.want ?? raw.iWant ?? raw.need ?? raw.action ?? raw.story ?? raw.feature, 240)
  const benefit = plainText(raw.benefit ?? raw.soThat ?? raw.value ?? raw.goal ?? raw.outcome, 180)
  const priority = raw.priority ? '（' + normalizePriority(raw.priority) + '）' : ''
  if (role || want || benefit) {
    return ('作为' + (role || '用户') + '，我希望' + (want || '（待补充）') + (benefit ? '，以便' + benefit : '') + priority).slice(0, 460)
  }
  return plainText(raw, 420)
}

function normalizeFunctionalRequirements(value) {
  const raw = Array.isArray(value) ? value : (value ? [value] : [])
  const out = []
  for (let i = 0; i < raw.length && out.length < 20; i++) {
    const item = raw[i]
    const fallbackId = 'FR-' + String(out.length + 1).padStart(2, '0')
    if (typeof item === 'string') {
      const text = plainText(item, 500)
      if (text) out.push({ id: fallbackId, title: text.slice(0, 50), description: text, priority: 'P1', acceptance: '' })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const title = plainText(item.title ?? item.name ?? item.summary, 120)
    const description = plainText(item.description ?? item.detail ?? item.details ?? item.requirement ?? item.story, 700)
    if (!title && !description) continue
    out.push({
      id: plainText(item.id ?? item.code ?? item.ref, 20) || fallbackId,
      title: title || description.slice(0, 50),
      description: description || title,
      priority: normalizePriority(item.priority ?? item.level ?? item.must),
      acceptance: plainText(item.acceptance ?? item.acceptanceCriteria ?? item.acceptance_criteria ?? item.criteria, 380),
    })
  }
  return out
}

export function buildRequirementPrompt({ project, agent, previous = null, feedback = '', feedbackHistory = [] }) {
  const lines = [
    identityBlock(agent),
    '',
    '## 当前任务：客户需求对接与 PRD 撰写',
    '你是 OneTeam 的产品经理，客户（需求提出者）通常只懂业务、不懂技术。你的职责是把客户原始诉求翻译成专业、完整、可执行、可验收的产品需求文档（PRD），供项目总监拆单和研发/设计团队使用。',
    '',
    '### 客户与项目',
    '客户：' + (project.customer || '内部业务客户（非技术背景）'),
    '项目名称：' + project.name,
    '客户原始需求（原话，最重要的事实来源）：',
    project.goal,
  ]
  if (previous && previous.data && typeof previous.data === 'object') {
    lines.push(
      '',
      '### 上一版 PRD（v' + (previous.version || 1) + '，JSON）',
      '客户已经看过上一版并给出下方补充反馈。请在保留仍然有效的目标、范围与需求的前提下修订，不要把已确认内容无故删掉或改题。',
      JSON.stringify(previous.data),
    )
  }
  if (feedback) {
    lines.push(
      '',
      '### 客户本次补充反馈（最高优先级）',
      feedback,
      '',
      '请逐条吸收本反馈，并同步更新受影响的需求、优先级、范围、验收标准、假设和待澄清问题；未受影响的内容保持稳定。',
    )
  } else if (!previous || !previous.data) {
    lines.push(
      '',
      '这是首次需求分析：请独立完成从客户原话到 PRD 的专业转化。不要向客户反问后再交空白文档；对不明确处采用合理假设并在 PRD 中标注，同时列入 openQuestions。',
    )
  }
  if (Array.isArray(feedbackHistory) && feedbackHistory.length) {
    lines.push(
      '',
      '### 历史客户补充（供理解上下文）',
      ...feedbackHistory.slice(-6).map((h) => '- ' + (h.at ? h.at + '：' : '') + truncate(h.text || '', 600)),
    )
  }
  lines.push(
    '',
    '### 产品经理工作方法',
    '1. **先问题后方案**：识别客户真正要解决的业务问题、目标用户与核心场景；把客户口头方案当作线索，不机械照抄；保留客户明确提出的业务约束与合规要求。',
    '2. **专业转化**：补齐背景、目标用户、痛点、目标与成功指标、范围边界（本期做/本期不做）、用户故事、功能需求、非功能需求、验收标准、假设、待澄清问题与风险。',
    '3. **可执行、可验收**：每条功能需求有唯一编号（FR-01…）、标题、说明、优先级（P0/P1/P2）与验收要点；描述用研发和设计能直接理解并实现的业务语言，避免空泛口号。',
    '4. **范围克制**：围绕一个可交付的 MVP，明确不做什么；不要为显得完整而堆砌与原始需求无关的功能。',
    '5. **不越权**：不替项目总监拆工单、不指定负责人、不写具体技术架构或实现代码；若客户原话包含明确技术栈/部署/性能等约束，可作为非功能需求原样保留。',
    '6. **诚实标注**：不得编造客户未说过的事实；推断性的内容写入 assumptions；确实影响方案选择但信息不足的写入 openQuestions，同时给出能让团队先推进的默认假设。',
    '7. **修订模式**：若客户反馈与上一版冲突，以最新反馈为准，并在 openQuestions/risks 里说明取舍；保持版本内容完整，而不是只输出变更片段。',
    '8. 使用简体中文，面向业务人员可读，同时足够专业；全文控制在约 1500–3500 个汉字，避免重复啰嗦以节省后续调用 token。',
    '9. 只输出最终 JSON；不要调用工具、子 Agent 或 send_message/向 lead 发送消息；OneTeam 会直接读取你的回复。',
    '',
    '### 输出格式（严格 JSON，不要 Markdown 代码围栏，不要额外解释文字；所有字段都要出现）',
    '{"title":"PRD标题（简洁、业务化）","summary":"不超过160字的需求摘要","background":"业务背景、现状与为什么要做（不超过300字）","targetUsers":["目标用户角色：描述"],"painPoints":["用户痛点/业务问题"],"goals":["产品/业务目标（可度量优先）"],"successMetrics":["成功指标/如何判断达成"],"scopeIn":["本期必须做的范围"],"scopeOut":["本期明确不做/后续迭代"],"userStories":["作为…，我希望…，以便…（优先级P0/P1/P2）"],"functionalRequirements":[{"id":"FR-01","title":"功能需求标题","description":"具体功能行为、输入输出或业务规则","priority":"P0","acceptance":"可验证的验收要点"}],"nonFunctionalRequirements":["性能/兼容/可用性/隐私等约束；无则空数组"],"acceptanceCriteria":["整体验收时逐条核查的标准"],"assumptions":["做出但尚待确认的假设"],"openQuestions":["需要客户进一步确认但不阻塞本次交付的问题"],"risks":["交付/范围/体验风险"]}',
    '硬性要求：title、summary、background 必填；scopeIn 与 functionalRequirements 至少各 1 条；functionalRequirements 中 id 从 FR-01 起按顺序编号，priority 只能取 P0、P1、P2；每条验收标准必须可被第三方核查。',
  )
  return lines.join('\n')
}

export function parseRequirementResponse(text) {
  const obj = parseModelJson(text)
  if (!obj || Array.isArray(obj) || typeof obj !== 'object') {
    throw new Error('需求分析结果不是有效的 PRD JSON 对象')
  }
  const raw = obj
  const userStoriesRaw = Array.isArray(raw.userStories) ? raw.userStories : (raw.userStories ? [raw.userStories] : [])
  const data = {
    title: plainText(raw.title ?? raw.name ?? raw.prdTitle, 120) || '产品需求文档',
    summary: plainText(raw.summary ?? raw.overview ?? raw.abstract, 900),
    background: plainText(raw.background ?? raw.context ?? raw.businessBackground, 1500),
    targetUsers: textList(raw.targetUsers ?? raw.users ?? raw.personas, 10, 360),
    painPoints: textList(raw.painPoints ?? raw.pain_points ?? raw.problems, 10, 360),
    goals: textList(raw.goals ?? raw.objectives, 10, 360),
    successMetrics: textList(raw.successMetrics ?? raw.success_metrics ?? raw.metrics, 10, 300),
    scopeIn: textList(raw.scopeIn ?? raw.scope_in ?? raw.inScope, 14, 320),
    scopeOut: textList(raw.scopeOut ?? raw.scope_out ?? raw.outOfScope, 14, 320),
    userStories: userStoriesRaw.map(normalizeUserStory).filter(Boolean).slice(0, 12),
    functionalRequirements: normalizeFunctionalRequirements(raw.functionalRequirements ?? raw.functional_requirements ?? raw.features),
    nonFunctionalRequirements: textList(raw.nonFunctionalRequirements ?? raw.non_functional_requirements ?? raw.nfr, 14, 360),
    acceptanceCriteria: textList(raw.acceptanceCriteria ?? raw.acceptance_criteria, 16, 360),
    assumptions: textList(raw.assumptions, 12, 360),
    openQuestions: textList(raw.openQuestions ?? raw.open_questions ?? raw.questions, 12, 360),
    risks: textList(raw.risks, 12, 360),
  }
  if (!String(raw.title ?? '').trim() && !data.summary && !data.functionalRequirements.length && !data.userStories.length) {
    throw new Error('需求分析结果不是有效的 PRD：缺少 title、summary、functionalRequirements 或 userStories')
  }
  if (!data.summary && !data.functionalRequirements.length) {
    throw new Error('需求分析结果缺少 summary 或 functionalRequirements，无法形成可执行 PRD')
  }
  return data
}

function oneLine(value) {
  return plainText(value, 2000).replace(/\s*\n+\s*/g, ' ')
}

function markdownBullet(value, fallback = '（无）') {
  if (!Array.isArray(value) || !value.length) return '- ' + fallback
  return value.map((x) => '- ' + oneLine(x)).join('\n')
}

function markdownNumbered(value, fallback = '（无）') {
  if (!Array.isArray(value) || !value.length) return '- ' + fallback
  return value.map((x, i) => (i + 1) + '. ' + oneLine(x)).join('\n')
}

export function renderRequirementMarkdown({ project, data, version = 1, pm = null, feedbackHistory = [], generatedAt = null, confirmedAt = null, confirmedBy = null }) {
  const d = data || {}
  const author = pm && pm.name ? pm.name + (pm.title ? '（' + pm.title + '）' : '') : (project.requirements?.authorName || 'DeepSeek 产品经理')
  const lines = [
    '<!-- oneteam:prd -->',
    '# ' + oneLine(d.title || ((project.name || '项目') + ' 产品需求文档')) + '（PRD v' + version + '）',
    '',
    '> **文档类型**：产品需求文档（PRD）',
    '> **版本**：v' + version,
    '> **产品经理**：' + author,
    '> **生成时间**：' + (generatedAt || '—'),
    '> **确认状态**：' + (confirmedAt ? (confirmedBy === 'auto' ? '全自动推进已确认（' + confirmedAt + '）' : '客户已确认（' + confirmedAt + '）') : '待客户确认'),
    '> **项目**：' + (project.name || '—') + (project.id ? '（' + project.id + '）' : ''),
    '',
    '## 一、客户原始需求',
    '',
    ...String(project.goal || '（空）').split(/\r?\n/).map((line) => '> ' + line),
    '',
    '## 二、需求摘要',
    '',
    d.summary || '（无）',
    '',
    '### 业务背景',
    '',
    d.background || '（无）',
    '',
    '## 三、目标用户与痛点',
    '',
    '### 目标用户',
    '',
    markdownBullet(d.targetUsers),
    '',
    '### 核心痛点',
    '',
    markdownBullet(d.painPoints),
    '',
    '## 四、目标与成功指标',
    '',
    '### 产品/业务目标',
    '',
    markdownBullet(d.goals),
    '',
    '### 成功指标',
    '',
    markdownBullet(d.successMetrics),
    '',
    '## 五、范围边界',
    '',
    '### 本期做（In Scope）',
    '',
    markdownBullet(d.scopeIn),
    '',
    '### 本期不做（Out of Scope）',
    '',
    markdownBullet(d.scopeOut),
    '',
    '## 六、用户故事',
    '',
    markdownNumbered(d.userStories),
    '',
    '## 七、功能需求',
    '',
  ]
  const frs = Array.isArray(d.functionalRequirements) ? d.functionalRequirements : []
  if (!frs.length) {
    lines.push('- （无）', '')
  } else {
    for (const fr of frs) {
      lines.push('### ' + (fr.id || 'FR') + ' · ' + oneLine(fr.title || '功能需求') + ' · ' + (fr.priority || 'P1'))
      lines.push('')
      lines.push(oneLine(fr.description || '（无说明）'))
      lines.push('')
      lines.push('- **验收要点**：' + oneLine(fr.acceptance || '以整体验收标准及对应工单验收标准为准。'))
      lines.push('')
    }
  }
  lines.push(
    '## 八、非功能需求',
    '',
    markdownBullet(d.nonFunctionalRequirements),
    '',
    '## 九、验收标准',
    '',
    markdownNumbered(d.acceptanceCriteria),
    '',
    '## 十、假设、风险与待澄清问题',
    '',
    '### 假设',
    '',
    markdownBullet(d.assumptions),
    '',
    '### 风险',
    '',
    markdownBullet(d.risks),
    '',
    '### 待客户澄清（不阻塞交付，先按假设推进）',
    '',
    markdownBullet(d.openQuestions),
    '',
    '## 十一、版本与客户补充记录',
    '',
    '- v' + version + ' · 初始需求分析' + (generatedAt ? ' · ' + generatedAt : '') + (confirmedAt ? (confirmedBy === 'auto' ? ' · 已自动确认' : ' · 已获客户确认') : ''),
  )
  if (Array.isArray(feedbackHistory) && feedbackHistory.length) {
    for (const h of feedbackHistory) {
      lines.push('- ' + (h.version ? 'v' + h.version + ' · ' : '') + '客户补充' + (h.at ? '（' + h.at + '）' : '') + '：' + oneLine(h.text || ''))
    }
  }
  lines.push('')
  return lines.join('\n')
}

export function cleanPromptForLog(prompt, max = 1000) {
  return truncate(normalizeNewlines(prompt), max)
}
