import { PROJECT_STATUS_LABELS, TASK_STATUS_LABELS } from './constants.js'
import { truncate } from './util.js'

function mdCell(v) {
  return String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 400)
}

function fmtUsd(n) {
  return '$' + Number(n || 0).toFixed(4)
}

function fmtInt(n) {
  return n === null || n === undefined ? '未知' : String(n)
}

export function renderReport({ project, state, usage, now }) {
  const directors = (state.agents || [])
    .filter((a) => a.isDirector)
    .map((agent, index) => ({ agent, index, rank: Number.isFinite(Number(agent.directorRank)) ? Number(agent.directorRank) : 100 + index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((x) => x.agent)
  const director = directors[0]
  const pm = (state.agents || []).find((a) => a.isProductManager)
  const statusLabel = PROJECT_STATUS_LABELS[project.status] || project.status
  const lines = []
  lines.push('# OneTeam 项目验收报告')
  lines.push('')
  lines.push('- 项目：' + project.name + '（`' + project.id + '`）')
  lines.push('- 状态：**' + statusLabel + '**')
  lines.push('- 生成时间：' + now)
  lines.push('- 工作目录：`' + project.cwd + '`')
  lines.push('- 项目总监：' + (director ? director.name + '（' + director.title + ' · 第一总监）' : '未记录'))
  if (directors.length > 1) lines.push('- 备用总监（总监池）：' + directors.slice(1).map((a) => a.name + '（' + a.title + '）').join('；'))
  lines.push('- 产品经理：' + (project.requirements?.authorName || (pm ? pm.name + '（' + pm.title + '）' : '未记录')))
  lines.push('')
  lines.push('## 1. 项目目标')
  lines.push('')
  lines.push(project.goal || '（未填写）')
  lines.push('')
  lines.push('## 2. 产品需求文档（PRD）')
  lines.push('')
  const req = project.requirements
  if (req && req.status === 'done' && req.markdown) {
    lines.push('- 版本：v' + req.version + ' · 状态：' + (req.stale ? '**已过期，需重新分析与确认**' : (req.confirmedAt ? '**客户已确认**（' + req.confirmedAt + '）' : '待客户确认')))
    lines.push('- 产品经理：' + (req.authorName || pm?.name || '未记录') + (req.authorTitle ? '（' + req.authorTitle + '）' : ''))
    if (req.workspacePath) lines.push('- 工作区文档：`' + req.workspacePath + '`')
    if (req.docPath) lines.push('- 数据目录存档：`' + req.docPath + '`')
    lines.push('')
    lines.push(String(req.markdown).replace(/^<!--\s*oneteam:prd\s*-->\s*\r?\n?/, '').trim())
  } else {
    lines.push('尚无已完成的产品需求文档（当前状态：' + (req?.status || '未开始') + '）。')
    if (req?.error) lines.push('- 最近一次错误：' + req.error)
  }
  lines.push('')
  lines.push('## 3. 验收结论')
  lines.push('')
  if (project.finalReview) {
    const fr = project.finalReview
    const verdictText = fr.verdict === 'pass' ? '通过' : (fr.verdict === 'reject' ? '未通过' : '终验异常')
    lines.push('- 项目终验：**' + verdictText + '**' + (fr.score !== undefined ? ' · 评分 ' + fr.score + '/100' : ''))
    lines.push('- 终验说明：' + (fr.reason || '—'))
    lines.push('- 终验执行：' + (fr.reviewerName || director?.name || '项目总监') + (fr.runId ? ' · run `' + fr.runId + '`' : '') + (fr.fallbackUsed ? '（第一总监不可用，由备用总监接管）' : ''))
    if (fr.issues?.length) {
      lines.push('- 终验发现的问题：')
      for (const x of fr.issues) lines.push('  - ' + x)
    }
    if (fr.followUps?.length) {
      lines.push('- 需跟进事项：')
      for (const x of fr.followUps) lines.push('  - ' + x)
    }
  } else if (project.status === 'cancelled') {
    lines.push('项目已被用户终止，未进入项目终验。')
  } else if (project.status === 'needs_attention') {
    lines.push('存在未通过或阻塞的工单，项目尚未通过总监终验。请按下方明细处理并重试相关工单。')
  } else {
    lines.push('项目尚未完成终验。')
  }
  lines.push('')
  lines.push('## 4. 工单与验收明细')
  lines.push('')
  if (!project.tasks.length) lines.push('（暂无工单）')
  project.tasks.forEach((t, i) => {
    lines.push('### 4.' + (i + 1) + ' ' + t.title)
    lines.push('')
    lines.push('- 执行组长：' + (t.agentName || t.agentId || '未记录'))
    if (t.complex === true) lines.push('- 工单级别：**复杂工单（总监可亲自参与攻坚）**')
    lines.push('- 状态：**' + (TASK_STATUS_LABELS[t.status] || t.status) + '**')
    lines.push('- 尝试次数：' + (t.attempts || 0) + ' 次 · 返工 ' + (t.reworkCount || 0) + ' 次')
    lines.push('- 任务说明：' + (t.description || '—'))
    lines.push('- 交付物要求：' + (t.deliverable || '—'))
    lines.push('- 验收标准：' + (t.acceptance || '—'))
    if (t.error) lines.push('- 错误/阻塞原因：' + t.error)
    lines.push('')
    lines.push('**组长汇报（存档节选）**')
    lines.push('')
    lines.push(t.workerReport ? truncate(t.workerReport, 1800) : '（尚未提交）')
    lines.push('')
    if (t.review) {
      const rv = t.review
      lines.push('**总监验收：' + (rv.verdict === 'pass' ? '通过' : '未通过') + '** · ' + (rv.score ?? '—') + '/100 · ' + (rv.reviewerName || '总监'))
      lines.push('')
      lines.push('- 结论：' + (rv.reason || '—'))
      if (rv.issues?.length) {
        lines.push('- 发现的问题：')
        for (const x of rv.issues) lines.push('  - ' + x)
      }
      if (rv.requiredChanges?.length) {
        lines.push('- 必须修改：')
        for (const x of rv.requiredChanges) lines.push('  - ' + x)
      }
      lines.push('')
    }
    lines.push('---')
    lines.push('')
  })
  lines.push('## 5. 成本与用量')
  lines.push('')
  lines.push('- 已知花费合计：**' + fmtUsd(usage.costUsd) + '**（' + usage.knownCostRuns + ' 笔已上报）')
  lines.push('- 未上报费用的运行：' + usage.unknownCostRuns + ' 笔（Doubao 未提供费用字段、Codex 仅上报 token、DSH 账本未落账或调用失败时不计入已知花费）')
  lines.push('- 已知输入 tokens：' + fmtInt(usage.inputReportedRuns ? usage.inputTokens : null) + '；输出 tokens：' + fmtInt(usage.outputReportedRuns ? usage.outputTokens : null))
  lines.push('- 预算上限：' + (project.budgetUsd ? fmtUsd(project.budgetUsd) + '（按已知花费校验）' : '未设置'))
  lines.push('')
  lines.push('| Agent | 角色 | 运行 | 已上报费用 | 未上报运行 | 输入 tokens | 输出 tokens |')
  lines.push('|---|---|---:|---:|---:|---:|---:|')
  for (const a of state.agents || []) {
    const u = usage.byAgent[a.id] || { runs: 0, costUsd: 0, unknownCostRuns: 0, inputReportedRuns: 0, outputReportedRuns: 0, inputTokens: 0, outputTokens: 0 }
    lines.push('| ' + mdCell(a.name) + ' | ' + mdCell(a.title) + ' | ' + u.runs + ' | ' + fmtUsd(u.costUsd) + ' | ' + u.unknownCostRuns + ' | ' + fmtInt(u.inputReportedRuns ? u.inputTokens : null) + ' | ' + fmtInt(u.outputReportedRuns ? u.outputTokens : null) + ' |')
  }
  lines.push('')
  lines.push('## 6. 运行记录')
  lines.push('')
  lines.push('| 时间 | 阶段 | Agent | 状态 | 费用 | 备注 |')
  lines.push('|---|---|---|---|---:|---|')
  for (const r of project.runs.slice(-80)) {
    const cost = r.usage && r.usage.costKnown ? fmtUsd(r.usage.costUsd) : (r.status === 'completed' || r.status === 'failed' ? '未上报' : '—')
    const note = r.error || (r.output ? r.output.split('\n').filter(Boolean)[0] || '' : '')
    lines.push('| ' + mdCell(r.startedAt) + ' | ' + mdCell(r.kind) + ' | ' + mdCell(r.agentName || r.agentId) + ' | ' + mdCell(r.status) + ' | ' + cost + ' | ' + mdCell(truncate(note, 120)) + ' |')
  }
  if (!project.runs.length) lines.push('| — | — | — | — | — | 尚无运行记录 |')
  lines.push('')
  lines.push('## 7. 事件时间线')
  lines.push('')
  for (const e of project.events.slice(-60)) {
    lines.push('- `' + e.at + '` · [' + e.type + '] **' + e.title + '**' + (e.detail ? ' — ' + truncate(e.detail.replace(/\s+/g, ' '), 300) : ''))
  }
  if (!project.events.length) lines.push('（暂无事件）')
  lines.push('')
  lines.push('> 本报告由 OneTeam 插件根据实际运行记录自动生成。未上报费用不等于零费用；组长汇报与总监判定均为对应模型会话的真实输出。')
  lines.push('')
  return lines.join('\n')
}
