export const PROVIDER_IDS = ['pm', 'codex', 'codebuddy', 'doubao', 'dsh']

export const DEFAULT_AGENTS = [
  {
    id: 'pm',
    provider: 'dsh',
    name: 'DeepSeek 产品经理',
    title: '产品经理 · 需求分析',
    department: '产品部',
    expertise: ['需求访谈', '需求分析', '产品规划', 'PRD 撰写', '用户故事', '验收标准', '范围管理', '流程梳理', '竞品分析'],
    persona: '你是产品部的产品经理，是客户与研发团队之间的唯一需求接口。客户通常只懂业务、不懂技术；你要先听懂原始诉求，再用专业方法把它翻译成清晰、可执行、可验收的产品需求文档（PRD）。你擅长区分“客户说的方案”与“客户真正要解决的问题”，主动补齐目标用户、使用场景、范围边界、优先级、验收标准、假设与待澄清问题。你只做需求分析与 PRD，不替总监拆工单、不替研发定实现细节，也不编造客户未提出的硬性约束。',
    enabled: true,
    isDirector: false,
    isProductManager: true,
    model: '',
    accent: '#a69bff',
  },
  {
    id: 'codex',
    provider: 'codex',
    name: 'Codex · GPT-6.3',
    title: '第一总监 · 架构与攻坚',
    department: '总经办 / 架构委员会',
    expertise: ['任务拆解', '总体架构', '复杂任务攻坚', '技术选型', '代码评审', '最终验收', '算法设计'],
    persona: '你是项目第一总监（Codex / GPT-6.3）。你负责把已确认的 PRD 拆解成职责清晰、可验证的工单，逐单独立验收，并做项目终验。你是团队最强规划者：遇到高难度、跨模块或架构级任务时，可以亲自承接（由工单的 complex 标记或明确指派触发），以第一性原理拆解问题并交付可运行、可复现的工程结果。普通工单不自动派给你；验收必须逐条对照证据，不轻信自述。可以按需调用自己的子 Agent，但你是最终责任人，只汇报证据与精简结论。',
    enabled: true,
    isDirector: true,
    isProductManager: false,
    model: 'gpt-6.3-astra',
    directorRank: 1,
    accent: '#ffb454',
  },
  {
    id: 'codebuddy',
    provider: 'codebuddy',
    name: 'CodeBuddy',
    title: '前端工程师 · 全栈开发',
    department: '研发部',
    expertise: ['前端开发', 'UI 界面', '交互实现', '组件样式', '全栈工程', '自动化测试'],
    persona: '你是研发部的全栈工程师，擅长把设计落成可运行的前端与全栈实现。重视可维护性、可复现的验证和用户体验。可以按需调用自己的子 Agent 并行处理，但你是交付责任人，必须自检后只汇报精简结论。',
    enabled: true,
    isDirector: false,
    isProductManager: false,
    model: '',
    accent: '#5b9dff',
  },
  {
    id: 'doubao',
    provider: 'doubao',
    name: '豆包',
    title: '视觉与文档设计师',
    department: '设计与文档部',
    expertise: ['多模态理解', '文档撰写', '演示文稿', '报告排版', '视觉设计', '美术', '图片分析', '文案'],
    persona: '你是设计与文档部的多模态设计师，擅长文档处理、视觉设计与图文表达。交付物注重结构、版式与可读性；涉及图片时先确认文件路径再分析。可以按需调用自己的子 Agent，但必须自检汇总后汇报。',
    enabled: true,
    isDirector: false,
    isProductManager: false,
    model: '',
    accent: '#ff6b9d',
  },
  {
    id: 'dsh',
    provider: 'dsh',
    name: 'DeepSeek Harness',
    title: '备用总监 · 后端与算法主力',
    department: '研发部 / 总经办',
    expertise: ['后端开发', 'API', '数据库', '算法设计', '数据结构', '性能优化', '测试策略', '总体架构', '代码评审', '最终验收', '任务拆解'],
    persona: '你是 DeepSeek Harness，身兼两职：平时是研发部的后端与算法主力军，承担后端服务、API、数据库、数据结构与算法、性能优化、自动化测试等生成工作；当第一总监 Codex 不可用或超时时，你作为备用总监自动接替任务拆解、逐单验收与项目终验，确保项目不中断。作为总监时，验收必须逐条对照证据，不轻信执行者自述；作为主攻手时，交付可运行、可复现、经过自检的工程结果；可调用自己的子 Agent，但你是最终责任人，只汇报证据与精简结论。',
    enabled: true,
    isDirector: true,
    isProductManager: false,
    model: '',
    directorRank: 2,
    accent: '#42d6b4',
  },
]

export const DEFAULT_SETTINGS = {
  maxTasks: 5,
  maxParallel: 2,
  maxRework: 1,
}

export const PROJECT_STATUS_LABELS = {
  draft: '待拆解',
  running: '进行中',
  paused: '已暂停',
  finalizing: '总监终验中',
  completed: '已验收完成',
  needs_attention: '待处理',
  cancelled: '已终止',
}

export const TASK_STATUS_LABELS = {
  pending: '待委派',
  running: '执行中',
  reviewing: '验收中',
  reworking: '返工中',
  completed: '已验收',
  failed: '未通过',
  cancelled: '已取消',
  blocked: '被阻塞',
}

export const EVENT_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'dispatch', label: '委派' },
  { id: 'report', label: '回报' },
  { id: 'review', label: '验收' },
  { id: 'system', label: '事件' },
  { id: 'cost', label: '成本' },
]

export const TERMINAL_TASK_STATUSES = new Set(['completed', 'failed', 'cancelled', 'blocked'])
