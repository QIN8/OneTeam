/**
 * Deterministic, zero-token routing. Explicit assignee wins; otherwise score the
 * task card against each enabled agent's editable role profile.
 */
const KEYWORD_ALIASES = {
  '前端开发': ['前端', '页面', '网页', 'frontend', 'html', 'css', 'javascript', 'typescript', 'react', 'vue', '组件'],
  'UI 界面': ['ui', '界面', '布局', '交互效果', '原型'],
  '交互实现': ['交互', '动画', '响应式', '可用性'],
  '全栈工程': ['全栈', '全栈开发', '工程化', '脚手架', '部署页面'],
  '自动化测试': ['前端测试', 'e2e', '组件测试'],
  '文档撰写': ['文档', 'doc', 'docx', 'word', '说明', '说明书', '手册', 'prd', '需求文档', '纪要', '纪要', '白皮书', '方案书', '合同', '简历'],
  '演示文稿': ['ppt', 'pptx', '幻灯片', 'slides', 'slide', 'keynote', '演示文稿', '路演'],
  '报告排版': ['排版', '格式', '模板', '目录', '页眉页脚', '美化文档'],
  '多模态理解': ['多模态', '图文', '读图', '图片内容', '图片理解'],
  '视觉设计': ['视觉', '海报', '封面', '配色', '设计稿', '版式', 'ui 设计', '品牌设计'],
  '美术': ['美术', '插画', '绘制', '图标', '角色设计', '场景图'],
  '图片分析': ['图片', '截图', '图像', '看图', 'ocr', '识别图'],
  '文案': ['文案', '宣传语', 'slogan', '标题创作', '营销文案'],
  '任务拆解': ['拆解', '规划', '计划', '排期'],
  '总体架构': ['总体架构', '系统架构', '架构设计', '技术选型', '方案设计', '架构'],
  '后端开发': ['后端', 'backend', 'api', '接口', '服务端', '服务器', 'node.js', 'python', 'java', 'go ', 'rust', '命令行工具', 'cli 工具'],
  'API': ['api', 'rest', 'graphql', 'openapi', '接口文档', '接口设计', 'http 接口'],
  '数据库': ['数据库', 'sql', 'mysql', 'postgres', 'sqlite', 'mongodb', 'redis', '建表', '迁移脚本', '数据模型'],
  '算法设计': ['算法', '复杂度', '排序', '搜索', '动态规划', '贪心', '图论', '递归', '哈希', '数论', 'leetcode'],
  '数据结构': ['数据结构', '链表', '栈', '队列', '树', '堆', '图', '哈希表', '并查集', '线段树'],
  '性能优化': ['性能', '优化', '缓存', '并发', '吞吐', '延迟', '基准测试', 'benchmark', 'profile', '瓶颈'],
  '复杂任务攻坚': ['复杂', '攻坚', '架构改造', '重构', '迁移', '跨模块', '端到端', '关键路径', '疑难'],
  '技术选型': ['技术选型', '选型', '技术方案', '架构评审', '方案评审'],
  '测试策略': ['测试策略', '测试计划', '集成测试', '回归测试', '压力测试', '压力测试', '验收方案', '质量保障'],
  '代码评审': ['评审', '代码审查', 'review', '审计代码'],
  '最终验收': ['终验', '最终验收', '验收'],
}

export function enabledAgents(agents) {
  return (agents || []).filter((a) => a && a.enabled !== false)
}

export function productManagerOf(agents) {
  return enabledAgents(agents).find((a) => a.isProductManager === true) || null
}

// The PM owns requirement analysis only; execution / review staff are workers.
export function workerAgents(agents) {
  return enabledAgents(agents).filter((a) => !a.isProductManager)
}

export function directorOf(agents) {
  return directorCandidates(agents)[0] || null
}

// Enabled directors are a pool. Lower directorRank goes first; unranked
// members added by the user are appended in team order.
export function directorCandidates(agents) {
  return workerAgents(agents)
    .filter((a) => a.isDirector)
    .map((agent, index) => ({ agent, index, rank: Number.isFinite(Number(agent.directorRank)) ? Number(agent.directorRank) : 100 + index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((x) => x.agent)
}

// Prefer an independent director for task acceptance. If the worker is also a
// director, another enabled director reviews first; when none exists, fall back
// to the pool (self-review) so a one-director team can still finish.
export function reviewerCandidates(agents, workerId = null) {
  const all = directorCandidates(agents)
  const independent = all.filter((a) => a.id !== workerId)
  // Independent reviewers come first; if every independent director is
  // unavailable, _runDirectorFallback may still reach the worker-director as
  // the last-resort self-review path.
  return [...independent, ...all.filter((a) => !independent.includes(a))]
}

export function agentLabel(agent) {
  if (!agent) return '未指派'
  return agent.name + (agent.title ? '（' + agent.title + '）' : '')
}

function taskText(task) {
  return [task?.title, task?.description, task?.deliverable, task?.acceptance].filter(Boolean).join('\n').toLowerCase()
}

export function routeTask(agents, task, load = null) {
  const complex = task?.complex === true || task?.complexity === 'complex'
  // Codex (directorRank 1) is the first director and only takes part in
  // execution for explicitly complex work. DeepSeek (rank 2) stays in the
  // normal routing pool because it is also the main backend/algorithm engineer.
  const enabled = workerAgents(agents).filter((a) => complex || !(a.isDirector && a.directorRank === 1))
  if (!enabled.length) return null
  const explicit = enabled.find((a) => a.id === task?.assignee)
  if (explicit) return explicit
  const text = taskText(task)
  const scored = enabled.map((agent) => {
    let score = 0
    const roleText = [agent.title, agent.department, ...(agent.expertise || [])].filter(Boolean).join(' ').toLowerCase()
    // Editable expertise tags are the primary signal.
    for (const tag of agent.expertise || []) {
      const t = String(tag).trim().toLowerCase()
      if (!t) continue
      if (text.includes(t)) score += 3
      const aliases = KEYWORD_ALIASES[tag] || []
      for (const alias of aliases) {
        if (alias && text.includes(alias)) score += 2
      }
    }
    // Role title / department words are a weaker fallback signal.
    for (const part of String(agent.title || '').split(/[·/、,，\s]+/)) {
      const p = part.trim().toLowerCase()
      if (p.length >= 2 && text.includes(p)) score += 1
    }
    if (!score && roleText && text.includes(String(agent.id).toLowerCase())) score += 1
    return { agent, score }
  })
  const top = Math.max(...scored.map((s) => s.score))
  if (top > 0) {
    const tied = scored.filter((s) => s.score === top)
    tied.sort((a, b) => {
      const la = load instanceof Map ? (load.get(a.agent.id) || 0) : 0
      const lb = load instanceof Map ? (load.get(b.agent.id) || 0) : 0
      if (la !== lb) return la - lb
      return enabled.indexOf(a.agent) - enabled.indexOf(b.agent)
    })
    return tied[0].agent
  }
  if (complex) return enabled.find((a) => a.isDirector && a.directorRank === 1) || enabled.find((a) => a.isDirector) || enabled[0]
  return enabled.find((a) => !a.isDirector) || enabled[0]
}

export function validateTaskAssignee(agents, assignee) {
  if (!assignee || assignee === 'auto') return 'auto'
  return workerAgents(agents).some((a) => a.id === assignee) ? assignee : null
}

export function routeSummary(agents, load = null, unavailableIds = []) {
  const unavailable = new Set(unavailableIds || [])
  return enabledAgents(agents).map((a) => {
    const isDir = a.isDirector
    const isPm = a.isProductManager === true
    const rankText = a.directorRank === 1 ? '当前是第一总监（主拆解/验收；仅复杂工单可亲自攻坚）' : (a.directorRank === 2 ? '备用总监 + 后端与算法主力（第一总监不可用时自动接替）' : '总监池成员')
    return (
      '- id=' + a.id + ' | ' + a.name + ' | ' + a.title + ' | 部门：' + a.department +
      ' | 擅长：' + (a.expertise || []).join('、') +
      (isDir ? ' | ' + rankText : '') +
      (isPm ? ' | 当前是产品经理（只负责需求分析与 PRD，不承接执行工单，不得指派工单）' : '') +
      (unavailable.has(a.id) ? ' | 当前不可用（本阶段请勿指派）' : '') +
      (load instanceof Map ? ' | 当前进行中：' + (load.get(a.id) || 0) : '')
    )
  }).join('\n')
}
