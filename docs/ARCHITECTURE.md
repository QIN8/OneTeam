# OneTeam 架构说明

> 面向二次开发者。本文描述 `dsh-oneteam@0.5.0` 的实际实现；命令、使用教程见根 [README](../README.md)。

## 1. 设计目标

OneTeam 要在 DeepSeek Harness（DSH）里完成一个真实的小型软件交付循环，而不是一次性的多模型聊天：

1. **产品经理先把需求写成 PRD，并由客户确认**，未经确认不得开发；
2. **总监拆解为可验收的工单**，每张工单必须知道验收标准；
3. **按成员能力路由执行**；每个成员有独立身份、上下文与可用性；
4. **执行与验收分离**，不通过必须带必改项返工；
5. **终验与报告**形成交付闭环；
6. **成本、用量、事件、运行记录可核查**，未知数据不伪造。

核心约束：所有状态在本机 DSH 内维护；OneTeam 不另起 HTTP 服务、不维护数据库；面板与 MCP 都只是操作同一份 `OneTeamManager` 状态的前端。

## 2. 目录与模块职责

| 文件 | 职责 |
|---|---|
| `plugin/package.json` | npm 包信息、`dsh.bundle.patch`、`dsh.client`（`platform: web`、注入的 UI 插件依赖）、exports、测试脚本 |
| `plugin/cordis.patch.yml` | DSH 配置树补丁：`insert` 一个 id 为 `dsh-oneteam`、`config: {}` 的插件块 |
| `plugin/lib/index.js` | DSH 宿主入口 `apply(ctx, config)`；路由注册、桥 token 校验 + 宿主准入交接、`bridge.json` 生命周期、`dispatch(mgr, input)` 动作分发 |
| `plugin/lib/client.js` | 浏览器端 React UI（DSH module-loader bundle），不依赖独立构建；全局 store + 轮询；注册各 UI 插槽；团队身份卡片与模型自选弹层 |
| `plugin/lib/folder-picker.js` | 系统原生文件夹选择框（Windows 用 PowerShell STA + WinForms `FolderBrowserDialog`，macOS 用 `osascript choose folder`），返回 `{ path, canceled }`；无 GUI 时提示用户粘贴绝对路径 |
| `plugin/lib/manager.js` | `OneTeamManager`：需求门禁、规划、任务调度、验收 / 返工、终验、报告、预算、事件、快照；成员模型写入校验与模型目录代理 |
| `plugin/lib/providers.js` | `ProviderHub`：各成员可用性探测与阶段执行；DSH 原生子 Agent、Codex / CodeBuddy / 豆包 CLI 适配；实时模型目录发现与缓存 |
| `plugin/lib/store.js` | `OneTeamStore`：状态加载归一化 / 迁移；串行化原子保存 |
| `plugin/lib/constants.js` | 默认成员、状态枚举及中文标签、事件过滤、默认设置 |
| `plugin/lib/prompts.js` | 需求分析、拆解、执行、验收、终验等阶段的提示词与输出格式约束 |
| `plugin/lib/route.js` | 工单与成员的路由 / 选择辅助逻辑 |
| `plugin/lib/report.js` | 项目终验报告生成 |
| `plugin/lib/usage.js` | usage 聚合（按 Agent、已知 / 未知成本、token） |
| `plugin/lib/util.js` | 路径解析、JSON 提取、超时、截断等 |
| `plugin/mcp/server.mjs` | 零依赖 stdio MCP Server（JSON-RPC 2.0），通过 HTTP 桥操作 OneTeam |
| `plugin/mcp/install.mjs` | CodeBuddy / WorkBuddy MCP 配置合并安装与卸载，WorkBuddy 信任记录 |
| `plugin/test/*` | 无网络单元测试 / 模型目录测试 / 流程测试 / 协议与安装器测试；`bridge-smoke.mjs` 与 `models-live.mjs` 需真实 DSH |

## 3. DSH 集成

### 3.1 服务端生命周期

`lib/index.js` 导出 `name = 'dsh-oneteam'`、`apply(ctx, config)`。加载时：

1. 取 `stateDir = config.stateDir || dataDir()`，确保 `projects/` 存在；
2. 创建 `OneTeamStore` → 加载旧状态并迁移 → `ProviderHub(ctx)` → `OneTeamManager(...)`；
3. 使用 `ctx.effect` 注册 dispose：中止进行中的运行并释放；
4. 在 `ctx.inject(['webServer'])` 中注册 HTTP 路由。

### 3.2 HTTP 路由与准入

- 路由常量：`ROUTE = '/dsh-oneteam/api'`，`kind: 'exact'`。`auth` 是回调：`(request) => bridgeTokenMatches(request?.headers, bridgeToken) ? 'anonymous' : 'required'`。只有携带本实例正确 `x-oneteam-token` 的请求直接进入 handler，其余交由 DSH Host 原生 `required` 策略做 Host / Origin / 会话准入（见 §4）。
- `GET` 返回服务发现信息（`{ ok: true, service: 'dsh-oneteam', route, ready, home }`）。
- `POST` body 最大 1 MB；解析 JSON 后调用 `dispatch`；成功 `{ ok: true, ...result, state: mgr.snapshot() }`，业务错误 HTTP 200 `{ ok: false, error: { code, message } }`，非业务异常 500。
- 实际 `POST /dsh-oneteam/api` 的 `action` 全集：

| 类别 | action |
|---|---|
| 状态 / 团队 | `state`、`ping`、`saveAgent`、`resetAgents`、`probeAgent`、`listAgentModels` |
| 项目 | `createProject`、`updateProject`、`deleteProject`、`setActiveProject` |
| 需求 | `analyzeRequirements`、`cancelRequirements`、`confirmRequirements` |
| 执行 | `planProject`、`addTask`、`updateTask`、`deleteTask`、`startProject`、`pauseProject`、`resumeProject`、`cancelProject`、`retryTask`、`finalReviewProject`、`getReport` |

`payload` 的字段由各 `OneTeamManager` 方法校验，错误码例如 `PRD_REQUIRED`、`PRD_UNCONFIRMED`、`PRD_STALE`、`PROJECT_BUSY`。

### 3.3 浏览器 UI 与插槽

`client.js` 是独立 bundle：

```js
window.__ModuleLoader__.load({
  id: 'dsh-oneteam',
  factory: function (require) {
    var React = require('react')
    var ReactDOM = require('react-dom')
    // ...
    return { name: 'dsh-oneteam', inject: ['slots'], apply: apply }
  },
})
```

`apply(ctx)` 中：

| 槽位 | 注册 | 作用 |
|---|---|---|
| `main` | `{ name: 'main', key: 'dsh-oneteam' }` → `MainPage` | DSH 主列全页指挥台；左侧栏选中后渲染，关闭回到会话 |
| `sidebar.panellist` | id `dsh-oneteam`, order 1, label `OneTeam` | 左侧栏固定入口图标 + 文字 |
| `sidebar.panellist.trailing` | id `dsh-oneteam` | 运行中 Agent 数量徽标 |
| `conversation.input.right` | id `dsh-oneteam-entry` | 输入框快捷按钮；点击把布局切到 OneTeam 页面 |
| `shell.overlay` | id `dsh-oneteam-panel` | 仅当宿主没有 `main` 插槽时的兜层回退 |

状态流：模块级 `store` + `listeners`；`useStore()` 用 `useState` 订阅；首次 `refresh(true)`，成功后每 1800 ms 轮询 `state`；所有变更通过 `POST /dsh-oneteam/api`，成功后用响应里的 `state` 原子更新 UI。页面包含监管总览、项目工单、团队身份、验收与报告四个标签。团队身份页的成员卡片显示当前 `model`（为空显示「自动」）；点「编辑身份 / 模型」打开弹层，点「模型选择」时按需调 `listAgentModels` 获取该成员引擎的目录（`select[aria-label="模型选择"]`，选项来自返回的 `models`，DSH 选项按 provider + model 区分），保存走 `saveAgent` 并带上 `model` / `llmProvider`；目录有 warning 时在弹层内提示但仍允许保存。

当前 OneTeam 的 `dsh.client.inject` 指向 DSH 的布局与侧边栏插件。若宿主版本没有 `main` 插槽，`shell.overlay` 仍会以遮罩层方式工作。

## 4. 桥凭证与本地安全模型

插件每次加载生成：

```
bridgeToken = crypto.randomBytes(24).toString('hex')
```

写入数据目录 `bridge.json`（权限 0600；Windows 上由 `fs` 尽力设置）：

```json
{ "version": 1, "service": "dsh-oneteam-bridge", "route": "/dsh-oneteam/api",
  "url": "http://127.0.0.1:<port>", "token": "<random>", "pid": 1234, "updatedAt": "..." }
```

准入规则（v0.3.0）：

1. `auth` 回调只检查桥 token：请求头 `x-oneteam-token` 与当前 token 长度相等后 `crypto.timingSafeEqual`，匹配则标记本次路由准入为 `anonymous` 并直接进入 handler（MCP 等本机控制端使用）；
2. 其余所有请求（包括 DSH Desktop 的面板请求）返回 `required`，由 DSH Host 自己的鉴权层处理访问来源（Host / Origin fence）与会话登录态；插件不重复实现这套策略；
3. handler 不再自行比较 `Origin.host` 与 `Host`。DSH Desktop 页面加载自 `dsh-app://`，经 Electron 宿主网关转发到本机 Host 时 `Origin` 已被剥除；旧版在应用层要求同源会返回 `403 CROSS_ORIGIN`，真机面板表现为「连接中断 / cross-origin request refused」。修复后由 Host 的原生 `required` 准入负责来源判断，插件只信任 Host 已放行的面板请求与有效桥 token。

退出 / 销毁时：只有磁盘 `bridge.json` 的 token 仍等于本实例 token 才删除文件；否则留给新实例。

推论：

- 本机任意能读取 `bridge.json` 的进程都能获得控制面凭证，因此它等同于本机管理 secret；不要放进公开文件 / 截图 / 日志；
- DSH 每次重启 token 可能变化；MCP 客户端每次调用都重新读 `bridge.json`，无需重装；
- 面板与 MCP 的权限范围就是本机 OneTeam 控制面：可运行 Agent（修改 cwd 中文件）与读写状态。
- `bridge.json` 中只有本机可读的 token 与端口；源码、文档、截图与 Git 提交都不应包含真实 token。

## 5. 状态与文件

`homeDir() = process.env.DSH_HOME || process.env.USERPROFILE || os.homedir()`（`lib/util.js`）。
`dataDir() = path.join(homeDir(), '.dsh', 'oneteam')`。

默认（Windows 未设置 `DSH_HOME` 时）：

```
%USERPROFILE%\.dsh\oneteam\
├─ state.json                 # 当前项目、工单、团队、事件、运行摘要等
├─ bridge.json                # 仅本机 HTTP 桥凭证（不要提交）
└─ projects\<projectId>\
   ├─ requirements.md         # PRD Markdown
   ├─ report.md               # 终验报告（完成后）
   └─ runs\<runId>.json       # 运行：kind、agentId、时间、状态、输出原文、usage 等
```

此外 PRD 会写到项目的 `cwd/docs/oneteam-prd.md`，方便在代码仓库中查看和版本管理。

`OneTeamStore`：

- `load()` 对旧版本文件做 schema 归一化 / 迁移（有 `version` 字段）；每个 Agent 归一化出 `model`（空字符串表示自动）与 `llmProvider`（仅 DSH 成员可能非空），老状态缺少字段时取 `DEFAULT_AGENTS` 中对应成员的默认值（`codex` 为 `gpt-6.3-astra`，其余为空）；
- `save()` 进入串行保存队列并原子落盘（临时文件 + rename），避免轮询与任务并发写坏 JSON；
- `_addEvent()` 记录带时间戳、类型、级别、标题、详情的事件供 UI 展示。

`snapshot()` 返回给 UI / API 的视图：克隆 `state.agents/projects/events` 并为每个 Agent 合并运行时统计（`_loadByAgent()` 遍历每个项目 runs 与 `aggregateUsage`）：

```
runtime: {
  status: 'offline' | 'working' | 'idle',
  available, availabilityDetail, currentTasks[], currentProjectId,
  runs, completedRuns, completedTasks,
  costUsd, knownCostRuns, unknownCostRuns,
  inputTokens, outputTokens, cacheReadTokens,
  coolingDown, cooldownUntil, lastFailure
}
```

同时聚合项目用量、预算百分比与待处理提示。

## 6. 生命周期与门禁（`lib/manager.js`）

### 6.1 需求阶段

- 新建项目：`status: 'draft'`，字段含 `name, goal, customer, cwd, budgetUsd, maxParallel, maxRework, taskMaxTurns, reviewTimeoutSec, autoRun`。`autoRun` 缺省为 `true`（v0.5.0 起全自动交付是默认；显式 `autoRun:false` 回到逐阶段手动模式），旧状态在 `store.js` 加载时补为 `true`。
- **已有项目导入（v0.4.0）**：`importProject(input)` 是独立于「新建空白项目」的入口。`_resolveExistingCwd()` 要求 `cwd` 为非空绝对路径且 `fs.stat` 为目录、`readdir` 非空；不满足分别抛 `INVALID_CWD` / `FOLDER_NOT_FOUND` / `EMPTY_PROJECT_DIR`，且**从不创建目录**。`goal` 必须非空（trim 后 ≤12000 字，`INVALID_GOAL`）；`name` 可省略，默认 `path.basename(cwd)`（Unicode 保留）。`_sameExistingDir(a,b)` 用 `realpath`（失败回落 `path.resolve`），Windows 下忽略大小写；同一目录已关联任何项目时抛 `FOLDER_ALREADY_LINKED`。成功后复用 `_makeProject` 创建默认值相同的 `draft` 项目并设置 `imported: true`、`importedAt`，加入项目列表、设为当前激活项目、写「已导入已有项目」事件并保存。`snapshot()` 保留这些字段；`importProject` 本身不调用模型。UI 成功后紧接着自动调用 `analyzeRequirements`；MCP 的 `oneteam_project import` 只负责导入并返回下一步提示，agent 再调用 `oneteam_requirements analyze`。
- **不覆盖已有文档**：需求落盘 `_writeRequirementFiles()` 写 `cwd/docs/oneteam-prd.md`；若文件已存在、内容不同且不含 OneTeam 标记 `<!-- oneteam:prd -->`，则改写 `cwd/docs/oneteam-prd-<projectId>.md`（仍返回 `requirements.workspacePath`）。OneTeam 自己的历史 PRD 仍可原位更新。
- `analyzeRequirements`：由产品经理（`agentId='pm'`，`provider='dsh'`）在独立子会话分析需求并输出结构化 PRD；无 feedback 是初版，有 feedback 生成新版本；状态 / 运行记录如 `requirements.status`、`version`、`feedback`、`markdown`、`docPath`、`workspacePath`。
- `confirmRequirements`：校验版本，记录确认人与版本。
- 门禁在 `planProject`、`startProject`、`addTask` 等入口检查；任何需求变更（项目 goal 修改 / PRD 新版本）会把 PRD 标为 `stale`，必须重新确认。
- 产品经理枚举 `isProductManager: true`，不允许设为总监，不参与普通工单自动派发。

### 6.2 规划与任务

- `planProject` 由可用总监根据已确认 PRD 生成拆解结果与工单（pending），写入 `project.plan`。解析失败 / 超时按失败处理并记录事件。
- 工单至少包含标题、说明、验收标准、执行成员、`complex` 标记等；可手工增删改（`addTask` / `updateTask` / `deleteTask`）。
- `startProject` 启动调度循环；每轮按 `maxParallel` 挑选 pending 工单交给成员。并发集合 / 计划标记 / 调度去重都在 manager 内存中管理，并通过 `_save()` 持久化状态。

### 6.3 执行、验收、返工

- `ProviderHub.run(agent, opts)` 统一返回输出文本与 usage，`opts` 带 `kind`、`prompt`、超时与中止信号；每个阶段有硬超时（`STAGE_TIMEOUTS` 与项目 `reviewTimeoutSec`）。
- 执行（`work`）完成后进入 `reviewing`；选择独立总监验收。验收提示词要求结构化 JSON：评分、结论、问题、必改项。
- 验收不通过 → `reworking`（必改项进入下一轮提示词）直到通过或超过 `maxRework` → `failed` / 阻塞；人工 `retryTask` 会把上一轮验收意见带给执行者。
- 运行被 abort 时，中断信号传给 Provider（CLI 子进程被终止 / 子 Agent 取消），记录真实错误。
- 任务终态：`completed / failed / blocked / cancelled`。项目状态：`draft, running, paused, finalizing, completed, needs_attention, cancelled`。

### 6.4 终验与报告

- `finalReviewProject` 由可用总监对照已确认 PRD 与全部工单验收结果生成终验 JSON 与总结；状态进入 `finalizing`，完成后写 `report.md` 并置 `completed`。若仍有未处理问题则 `needs_attention` 等。
- `getReport` 返回报告内容；`report.js` 负责 Markdown 装配。

### 6.5 预算与暂停

- `_budgetReached(project)`：当 `budgetUsd` 为正且聚合的**已知** `costUsd >= budgetUsd` 时为真。
- 到达上限：项目自动暂停并写「预算已用尽」事件，等待人工调高预算或终止；未上报费用不计入，不能把它当硬财务上限。
- 暂停 / 恢复 / 取消状态变更都会写事件。

### 6.6 全自动交付（v0.5.0）

目标：用户只需选择已有项目文件夹（或新建项目）并描述需求，后续无需逐阶段点击。流程为：产品经理分析 → 自动确认 PRD（仍校验版本且记录 `auto:true` 的确认来源）→ 总监拆解 → 自动开始派单 → 逐单执行与独立验收 → 返工 / 重试 → 全部通过后自动终验 → `completed` + 报告归档。

- **状态字段**：每个项目持久化 `autoRun`（默认 `true`；仅显式 `false` 进入手动模式）。`snapshot().projects[]` 带 `autoRun` 与 `runtime.autoRunning`（当前自动推进中）供 UI 展示「全自动交付推进中」。
- **推进器**：`_kickAuto(projectId)` 用 `_autoQueued` / `_autoRunning` 去重，经 `queueMicrotask` 链到 `_autoAdvance(projectId)`；后者最多循环 8 步，在项目仍为 `draft` 且 `autoRun !== false` 时依次：① 需求未完成则等待（模型失败不空转，仅宿主重启中断的 `interruptedRequirementIds` 自动重试一次）；② 需求 done 但未确认则调用 `confirmRequirements(projectId, {version, auto:true})`；③ 无工单且计划未失败则调用 `planProject`；④ 已有工单则 `startProject`，之后调度器接管。任何一步进行中或抛错都会停下等待，不重复提交。
- **钩子**：`updateProject`（draft 收尾）、`analyzeRequirements` 成功、`confirmRequirements` 成功、`planProject` 成功四处调用 `_kickAuto`；`startProject` 后由 `_schedule` / `_maybeFinalize` / `_runFinalReview` 自动继续到终验。`retryTask` 会把项目置回 `running` 并 `_schedule`，全部工单通过后自动终验。
- **失败停止点**：PRD 分析失败/取消、计划失败、模型不可用或超时/输出非法/429、预算用尽（项目 `paused`）、返工/轮次/超时上限、终验不通过或异常都会停在 `paused` / `needs_attention`（并保留事件、错误与报告），不会无限重试；人工修正后，草稿阶段计划失败显示「重试自动拆解」，全部工单已通过但终验失败显示「重试自动终验」，失败工单卡片可重试，预算用尽可提高预算后点「继续执行」。手动模式（项目设置关闭 `autoRun`）保留原来的逐阶段确认按钮与门禁。
- **宿主重启恢复**：`store.js._reconcileStale()` 对上次未收尾的自动项目记录中断向量：`running/finalizing` 自动项目置 `paused` 并记入 `interruptedAutoIds`；`planning` 记入 `interruptedPlanIds`；`requirements` 分析中记入 `interruptedRequirementIds`；中断的任务分别恢复为待执行（不丢已通过结果与历史）。插件加载完成后 `index.js` 调用 `manager.resumeAutoPilot()`：`interruptedAutoIds && paused` 的自动项目恢复为 `running` 并 `_schedule`；`draft` 的自动项目全部 `_kickAuto`（旧项目缺 `autoRun` 也视为自动）；显式 `paused`（非中断）/`cancelled`/`completed`/`autoRun:false` 不唤醒。
- **兼容性**：`createProject` / `importProject` / `updateProject` 以及 MCP 的 `oneteam_project` 接受 `autoRun`。`autoRun:false` 恢复旧版手动流程；旧状态加载时 `autoRun` 缺省为 `true`，因此已有「待派发 / 待验收 / 未终验」项目会在插件重载后自动继续。导入已有文件夹仍**不复制、不移动**原文件，只在原目录工作；`importProject` 只创建 draft 项目，UI 导入成功后立即调用 `analyzeRequirements`，MCP 调用者则按工具返回提示调用 `oneteam_requirements analyze`。

## 7. 双总监与复杂任务

- 成员字段：`isDirector`、`directorRank`（1 最高）、`provider`、`enabled`、`persona`、`model`、`llmProvider` 等；`DEFAULT_AGENTS` 定义 Codex 第一总监（rank 1，默认模型 `gpt-6.3-astra`）、DSH 备用总监（rank 2，模型默认自动继承父会话路由）。
- `_directorHealth` 是**仅运行时**的 Map（重启清除）。某总监运行失败 / 超时 / 不可达后记入 `cooldownUntil`（默认 `ONETEAM_DIRECTOR_COOLDOWN_MS = 300000`）。选择总监时跳过冷却者并写 fallback 事件；冷却后重新优先 rank 高者。
- 至少保留一名启用总监校验在 `saveAgent` / `resetAgents` 等入口。
- 复杂工单：可由总监亲自执行（`directorMode: 'engaged'`）。验收优先选另一个可用的独立总监；只有无独立总监时才启用自审兜底，并在事件与验收记录中明确标记「自审兜底」。
- 能力路由在 `route.js`；提示词模板在 `prompts.js`（按阶段 + 是否总监 + 是否复杂等选择）。

## 8. Provider 适配

公共约定：

- `ProviderHub` 探针（`probeAgent`）与正式运行分阶段 timeout；探针失败展示真实原因（CLI 缺失 / 未登录 / 超时 / 退出码 / stderr 尾部）。
- 所有 Provider 返回统一 `{ output, usage, ... }` 结构；输出可能带 Markdown / JSON / 日志，由 `util.extractJsonValue` 等容错解析。
- `STAGE_TIMEOUTS`（`providers.js`）默认：`probe 90s`、`requirements 240s`、`plan 240s`、`work 900s`、`review 900s`、`final_review 900s`。环境变量名与默认值见 README 配置表，值需在 10s–2h 内才被接受。

### 8.1 DSH 原生（`provider: 'dsh'`，PM 与备用总监）

- 调用宿主 `subagents.startActivation` 启动原生子 Agent（独立子会话，`delivery: 'caller'`）；输入消息即该阶段提示词。
- PM 的 agentId 为 `pm`，与备用总监 `dsh` 区分统计；运行记录归属对应成员。
- usage 尝试从子会话终端 / cost-meter 回填，找不到就标未知（待采集）。
- 提示词禁止子 Agent 使用 `send_message` 唤醒父会话，避免重复花费。

### 8.2 Codex CLI

- 命令：`codex exec --json --skip-git-repo-check --ephemeral -m <ONETEAM_CODEX_MODEL || 'gpt-6.3-astra'>`；非 probe 追加 `--dangerously-bypass-approvals-and-sandbox`。
- 解析 stdout 的 JSONL 事件，最后文本组装为输出；usage 字段得出 input/output/cached token；CLI 不返回成本 → `costKnown: false`（花费待采集）。

### 8.3 CodeBuddy CLI

- 命令：`codebuddy -p - --output-format json --max-turns <taskMaxTurns> --no-session-persistence`；非 probe 追加 `--permission-mode bypassPermissions --dangerously-skip-permissions`。
- 解析 JSON 结果、usage 与 `total_cost_usd`。

### 8.4 豆包 CLI

- 命令：`doubao -p - --output-format json --permission-mode <always_allow | probe 时 ask_always>`。
- 解析 JSON 结果；没有费用字段就未知。

### 8.5 外部 CLI 运行注意

- 非 probe 阶段以放权 / 跳过确认模式运行是为了无人值守完成工单；项目 `cwd` 应由用户指定为可回滚的工作区。
- 子进程输出有 capture 上限（24MB）；stderr 尾部进入错误信息。中止 / 超时会终止子进程。

### 8.6 每 Agent 模型自选与目录发现（v0.3.0）

- `DEFAULT_AGENTS` 给每个成员增加 `model: ''`（自动）与 `llmProvider: ''`，仅 `codex` 默认预选 `gpt-6.3-astra`。`OneTeamStore` 迁移兼容旧 `state.json`；无此字段的旧状态不会丢失已有身份配置。
- `ProviderHub.listModels(agent)` 返回 `{ models, defaultModel, defaultProvider?, source, warning? }`。`models` 条目含 `id`、`name`，并可选 `provider`、`description`、`efforts`、`defaultEffort`、`isDefault`、`badge`。按 `provider` 缓存 60 秒（`MODEL_CACHE_TTL_MS = 60_000`）；带 `warning` 或抛异常的结果不缓存，下一次请求会重试。
- `dsh`（`pm` 与 `dsh` 共用）：`ctx.get('llm')` 取到宿主 llm 服务后，`await llm.listProviders()` → 对每个 provider `await llm.listModels(provider)`；过滤非法 id 与不匹配的 provider，输出每个 `provider + model` 组合。默认模型/提供方从父会话 `findParentAgent().model.current()` 读取，匹配项标 `isDefault`；某个 provider 失败时汇总进 `warning`。
- `codex`：`_listCodexModels()` 在 `homeDir()/.codex/config.toml` 读取 `model` 与 `model_catalog_json`；相对 catalog 路径相对配置文件目录解析。解析 `models[]` 的 `slug`（否则 `id`）、`display_name`、`description`、`supported_reasoning_levels[].effort`、`default_reasoning_level`；默认 `model` 或 `gpt-6.3-astra` 始终保证可选（不在目录时插入并保留 warning）。
- `codebuddy`：`_listCodebuddyModels()` 运行 `codebuddy --help`（20 秒），用 `/Currently supported:\s*\(([^)]+)\)/i` 解析逗号分隔模型；解析失败回退到 v2.192.0 实测的 `CODEBUDDY_FALLBACK_MODELS`（20 个）并设置 `warning` 与 `source = 'codebuddy · v2.192.0 fallback'`。
- `doubao`：`_listDoubaoModels()` 运行 `doubao model list --json`（30 秒），支持 `{result:{models:[...]}}` 或 `{models:[...]}`；`id = id ?? model ?? value`，名称/描述/推理档位/默认标记做容错读取；无结果或非零退出返回 `warning`。
- 写入校验在 `OneTeamManager.updateAgent()`：`model` 长度 ≤ 200、`llmProvider` 长度 ≤ 100、非空均需匹配 `^[A-Za-z0-9][A-Za-z0-9._:@+\/-]{0,199}$`，否则 `INVALID_MODEL`；非 DSH 成员强制清空 `llmProvider`；DSH 成员 `model` 为空时同时清空 provider。仅当 `model`/`llmProvider` 被 touch、且目标模型非空时读取实时目录；`usableCatalog = info && !info.warning && info.models.length > 0`。目录完整可用时：
  - DSH 只传 `model`：若目录中恰好一个 provider 提供该 id，自动补齐 `llmProvider`；若多个 provider 提供且原选中的 provider 不在其中，则清空并要求显式指定；仍无 provider → `MODEL_PROVIDER_REQUIRED`；
  - 目录中不存在 `provider+model`（外部为 `model`）→ `MODEL_UNSUPPORTED`；
  - 目录有 warning（临时离线）：校验放宽为只做形状检查，允许保存并保留错误提示，避免用户被坏掉的 CLI 暂时锁死。
- 执行时：`_runExternal()` 里 Codex 优先级 `agent.model || process.env.ONETEAM_CODEX_MODEL || 'gpt-6.3-astra'`；CodeBuddy / 豆包仅 `agent.model` 非空时追加 `--model <id>`；`_runDsh()` 仅在 `agent.model && agent.llmProvider` 时传 `agentOptions: { provider: llmProvider, model }`。运行 `meta.model`、`meta.llmProvider` 和 `probeAgent()` 返回值都来自实际选择；`chosenModel`/`chosenLlmProvider` 只读当前成员，不写全局设置。
- `OneTeamManager.listAgentModels(agentId)` 对外返回 `{agentId, provider, model, llmProvider, models, defaultModel, defaultProvider, source, warning}`；`agentId` 无效抛 `AGENT_NOT_FOUND`。HTTP 新 action 为 `listAgentModels`，payload `{agentId}`；`saveAgent` 新增可接受字段 `model`、`llmProvider`；`probeAgent` 结果带实际选用模型。
- UI 自选弹层：`select[aria-label="模型选择"]`（「自动」/目录项；DSH 内部值可为 provider + model 组合），并显示 `共发现 N 个可选模型 · 来源：...` 或 warning；保存走 `saveAgent`。MCP `oneteam_agents` 新增 `models` action 并支持 `update { model, llmProvider }`；`models` 只是目录读取，`probe` 才实际调用模型并消耗 Token。
- 限制：目录只反映引擎/CLI 当前声明支持，不保证账号有权限或额度。实测 CodeBuddy `deepseek-v4.1-flash` 在目录内但真实调用返回上游 429；这是模型连通性问题，不是目录解析错误。上游新模型/新目录格式变化时按解析失败处理并显示 warning，不会伪造可用性结论。

## 9. MCP

`mcp/server.mjs`（零依赖）以 stdio JSON-RPC 2.0 提供 7 个工具：

- `oneteam_status`
- `oneteam_agents`（`list|models|update|probe|reset`；`update` 额外接受 `model`、`llmProvider`；`models` 返回目录，`probe` 真实调用模型）
- `oneteam_project`（`list|get|create|import|update|delete|activate|report`）
- `oneteam_project create|import|update` 接受 `autoRun`（默认 `true`，显式 `false` 关闭全自动交付）。`oneteam_project import` 入参：`cwd`（已存在文件夹绝对路径）、`goal`（这次需求），可选 `name`、`autoRun`；缺 `cwd` → `CWD_REQUIRED`，缺 `goal` → `GOAL_REQUIRED`；成功文案带「不复制文件」和下一步 `oneteam_requirements analyze` 提示。`create` 仍用于从零新建项目。
- `oneteam_requirements`（`analyze|confirm|cancel`）
- `oneteam_plan`
- `oneteam_tasks`（`list|add|update|delete|retry`）
- `oneteam_control`（`start|pause|resume|cancel|final_review`）

调用路径：

1. 配置发现：优先 `ONETEAM_BRIDGE_URL` + `ONETEAM_BRIDGE_TOKEN`（可选 `ONETEAM_BRIDGE_ROUTE`）；否则读 `ONETEAM_BRIDGE_FILE`，否则按 `DSH_HOME` / `USERPROFILE` / homedir 推导 `.dsh/oneteam/bridge.json`。每次调用重新读取，适配 DSH 重启后的新 token / 端口。
2. HTTP `POST bridge.url + bridge.route`，`x-oneteam-token: bridge.token`；body `{ action, payload }`。
3. 长耗时动作（`analyze`、`plan`、`probe`）在 `ONETEAM_MCP_GRACE_MS`（默认 1500ms）内等待最终结果；若未完成，返回已受理 + 操作 id（由 MCP server 维护本会话操作状态），后续用 `oneteam_status` 查询。不要重复提交同一长操作。
4. 业务错误透传为结构化错误（MCP tool result）；stdout 始终只写 JSON-RPC，调试日志在 `ONETEAM_MCP_DEBUG=1` 时写 stderr。

### 安装器 `mcp/install.mjs`

- 参数：`--target codebuddy|workbuddy|both`（默认 both）、`--dry-run`、`--uninstall`、`--json`、`--no-workbuddy-trust`、`--help`。
- CodeBuddy 配置：`%USERPROFILE%\.codebuddy\mcp.json`（必要时创建，保留其它字段，并初始化 `disabledMcpServers` 等）。
- WorkBuddy：`%USERPROFILE%\.workbuddy\mcp.json`，以及 `mcp-approvals.json` 的预信任条目。信任 key 由 WorkBuddy 所用规则计算（`sha256(command|sortedArgsJoinedByComma|sortedEnvKeysJoinedByComma[|cwd])::oneteam`）。`--no-workbuddy-trust` 则不写预信任，让用户在 WorkBuddy UI 手动点信任。
- 写入 `oneteam` 条目时，`env.ONETEAM_BRIDGE_FILE` 指向本机真实 bridge 路径（WorkBuddy 桌面进程不继承 DSH shell 环境）；保留其它 MCP server 未知字段；重复运行幂等（已存在则更新）。
- 损坏 JSON / 无效结构：报错返回，不覆盖文件。
- 测试 `mcp-install.mjs` 覆盖合并、幂等、保留未知字段、卸载、WorkBuddy 信任 key 计算；`mcp-smoke.mjs` 覆盖协议 / 工具注册。

## 10. 成本与 usage

- 每次运行存 `usage`；`aggregateUsage` / `aggregateProject` 按 agent 与 project 汇总 `costUsd`、known/unknown 计数、input/output/cache token。
- `costKnown` 语义：只有 CLI / 宿主明确返回金额才计入 `costUsd`；否则 `costKnown:false` 且 `unknownCostRuns++`。UI 用「待采集 / 未上报」显示，不估价格。
- 总览累计花费仅对已知成本求和；`budgetPct` 是 `costUsd / budgetUsd`，未知成本不抵扣预算也不冒充已花费。
- 面板的阶段调用明细来自 OneTeam 自己的 `runs`，不是对闭源 CLI 内部的侵入式抓取。

## 11. 测试与扩展

| 测试 | 覆盖 |
|---|---|
| `test/unit.mjs` | constants / util / prompts 约束（如禁止子 Agent 唤醒父会话）、核心纯逻辑 |
| `test/models.mjs` | 模型默认值与旧状态迁移、DSH/Codex/CodeBuddy/豆包目录解析、缓存 60s、更新校验（`MODEL_UNSUPPORTED` / `MODEL_PROVIDER_REQUIRED` / `INVALID_MODEL`）、探针与 MCP `models` action（无网络，fake provider） |
| `test/models-live.mjs` | 需要运行中的 DSH 与已加载插件；只读校验真实 bridge 返回的目录/当前选择，不调用模型；`--probe [agentId]` 可选真实探针（消耗 Token）；`npm run test:live:models` |
| `test/requirements.mjs` | PRD 分析、修订、确认、过期门禁与版本校验 |
| `test/director.mjs` | 双总监选帅、冷却降级、复杂任务、自审兜底、返工 / 重试 / 终验等流程（注入 fake provider） |
| `test/import-folder.mjs` | 已有项目文件夹导入（不复制/移动、重复目录拒绝、PRD 不覆盖原文件等） |
| `test/autopilot.mjs` | 全自动交付：默认 `autoRun` 走完 PRD → 自动确认 → 拆解 → 执行 → 验收 → 终验；`autoRun:false` 保留手动门禁；旧 draft 项目与宿主重启中断的 running / requirements / plan 自动续跑恢复；已 `completed` 状态不被破坏 |
| `test/mcp-smoke.mjs` | MCP JSON-RPC 初始化、tools/list、tools/call、桥 HTTP 交互（本地 fake 或真实 bridge） |
| `test/mcp-install.mjs` | 安装 / 卸载 / 幂等 / 损坏 JSON / WorkBuddy 信任 key |
| `test/bridge-smoke.mjs` | 需要运行中的 DSH 与已加载插件；验证 live bridge 的 ready / state |

扩展一个新的 Agent CLI 适配器时：

1. 在 `providers.js` 添加 spawn 参数、错误分类、输出与 usage 解析（未知费用务必保持未知）；
2. 在默认 agents 或团队 UI 中暴露该成员，确保 `route.js` / 总监选帅识别其可用性；
3. 给 fake provider 的流程测试补用例，勿依赖真实付费调用做 CI；
4. 若修改 `client.js`，保持 IIFE + `__ModuleLoader__.load` 结构，不改 DSH 插槽契约；无需打包。

## 12. 已知边界

- 当前版本按 Windows 路径 / `.cmd` CLI 适配，在 Windows 上实测；其它平台尚未验证。
- 依赖各 Agent CLI 自身的 JSON 输出与 usage 字段；上游升级输出格式可能导致解析失败，此时运行会失败并记录错误，不会编造结果。
- 模型目录依赖各引擎/CLI 本机可读取（DSH 宿主 `llm` 服务、Codex 配置与 catalog 文件、`codebuddy --help`、`doubao model list --json`）；目录读取失败会返回空列表 + `warning`，不阻塞本地配置保存，但不能据此认定模型可用。
- 模型目录 = CLI 声明支持的模型，不等于账号当下有权限或额度；实际是否可用、是否会 429/超时以真实探针与运行错误为准。当前版本不会自动做按任务成本的跨模型路由，模型选择只改变指定 Agent 使用哪个已声明的模型。
- 项目预算仅基于已上报成本；未知成本会让实际花费高于面板已知值。
- 前端交互通过轮询（1800ms）而非推送；状态更新有最多一个轮询周期的延迟。
- 具体命令参数、超时默认值与本机实测可能随版本变化，以源码中的 `providers.js`、`manager.js`、`constants.js` 为准。
