# dsh-oneteam

**OneTeam — 把一家 AI 软件公司搬进 DeepSeek Harness（DSH）的侧边栏。**

`dsh-oneteam` 是 OneTeam 的 DSH 插件包（当前 **v0.5.0**，MIT 许可证）。它提供产品经理 → PRD → 总监拆单 → 多 Agent 执行 → 独立验收 → 终验报告的工作流，并在同一个包里提供给 CodeBuddy / WorkBuddy 使用的 MCP Server。v0.5.0 起默认开启**全自动交付**。

> 完整介绍、界面截图、小白安装指令、使用教程与技术实现：见 [仓库根 README](../README.md) 与 [架构说明](../docs/ARCHITECTURE.md)。

## 安装（在 OneTeam 仓库根目录）

```powershell
# 推荐：一键安装 DSH 插件 + 自动检测并接入 CodeBuddy / WorkBuddy MCP
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Profile desktop
```

或者只安装 DSH 插件（`<仓库目录>` 替换为你本机 clone 的路径）：

```powershell
$dsh = (Get-Command dsh -ErrorAction SilentlyContinue).Source
if (-not $dsh) { $dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" }
& $dsh plugin --profile desktop add "<仓库目录>\plugin"
```

安装后**完全退出并重新打开 DeepSeek Harness**，左侧栏「插件」下方会出现 **OneTeam**；若 `dsh-oneteam` 显示为未启用，在插件管理页启用它。

要求：Windows 10/11、DeepSeek Harness Desktop、Git、Node.js 20+（MCP 安装器 / Server 需要）。

## 功能一览

- **产品经理 · PRD 门禁**：DeepSeek 产品经理把原始需求整理为结构化 PRD；未经确认、版本过期或正在分析时禁止拆解 / 开单 / 开工。
- **监管总览**：5 个可编辑身份成员的状态、当前任务、负载、验收数、花费、事件流与工单看板。
- **项目工单**：需求分析、PRD 反馈修订、客户确认、总监拆解、增删改工单、开始 / 暂停 / 恢复 / 终止、失败重试、终验与报告。
- **直接导入已有项目（v0.4.0，v0.5.0 默认全自动推进）**：在「项目工单 → 导入已有项目」选择硬盘上已有的项目文件夹并写需求即可；项目名默认取文件夹名，不复制、不搬移、不覆盖已有文件。文件夹可从原生选择框选取，也可粘贴绝对路径。空文件夹、同一文件夹重复接入都会被拒绝；MCP 提供等价的 `oneteam_project {action:"import", cwd, goal}`。
- **全自动交付（v0.5.0 默认）**：项目只需创建或导入并给出需求。若未关闭 `autoRun`，产品经理分析完成后会自动确认 PRD、总监自动拆解、自动派单执行、逐单独立验收与返工重试、全部通过后自动终验并归档报告，全程无需再点「确认 PRD / 派单 / 开始执行 / 终验」。新建项目保存后前端会立即调用 `analyzeRequirements`；已有项目导入成功同样立即分析。失败（模型不可用/超时/输出非法/429、预算用尽、返工或轮次上限、终验不通过）会停在 `paused` 或 `needs_attention` 并给出重试入口，不会无限重试。旧版项目（无 `autoRun` 字段）加载后默认自动，宿主重启中断的自动项目会自动续跑；显式暂停、终止、完成、手动模式不唤醒。项目设置或 MCP `updateProject {autoRun:false}` 可恢复逐阶段手动模式。
- **团队身份**：名称、头衔、部门、专长、工作准则可改并持久化；连接测试；恢复默认。默认团队：DeepSeek 产品经理（`pm`）、Codex · GPT-6.3（`codex`，第一总监）、DeepSeek Harness（`dsh`，备用总监 + 后端 / 算法主力）、CodeBuddy（`codebuddy`，前端 / 全栈）、豆包（`doubao`，视觉与文档）。
- **每个 Agent 模型自选**：团队成员卡片显示 `模型：...`，点「编辑身份 / 模型」打开模型下拉即可切换；可从 DSH 宿主、Codex 配置目录、CodeBuddy `--help`、豆包 `model list --json` **实时读取该引擎真实支持的模型**，也可恢复「自动」。配置按成员保存在 `state.json`，只影响该成员后续的任务，不改全局设置。Codex 第一总监默认 `gpt-6.3-astra`。
- **双总监池**：`codex` 优先，失败 / 超时 / 不可用时由 `dsh` 自动接管并记录切换事件；冷却窗口由 `ONETEAM_DIRECTOR_COOLDOWN_MS` 控制（默认 300000ms）。
- **复杂任务攻坚**：`complex` 工单可由总监亲自执行（`directorMode: 'engaged'`），验收优先由另一位独立总监做，避免自审自批。
- **原生侧边栏入口**：插件注册 DSH 的 `main`、`sidebar.panellist`、`sidebar.panellist.trailing`、`conversation.input.right` 与 `shell.overlay` 兜底插槽。点击左侧 OneTeam 打开整页指挥台。
- **成本可核查**：每次运行的耗时、状态、输出、token、费用都留痕。CLI 没上报费用 / token 时显示「待采集 / 未上报」，**不估算、不当成 0 虚报**。

## 在 CodeBuddy / WorkBuddy 中使用（MCP）

`mcp/server.mjs` 是零依赖 stdio MCP Server（JSON-RPC 2.0）。它通过 DSH 内插件注册的、带随机 token 的本地 HTTP 桥 `/dsh-oneteam/api` 读写同一份 OneTeam 状态——不另起服务，不复制数据。

前提：DeepSeek Harness 正在运行，且 `dsh-oneteam` 已加载（点开一次 OneTeam 面板确认即可）。

```powershell
node "<仓库目录>\plugin\mcp\install.mjs" --dry-run     # 预览，不写文件
node "<仓库目录>\plugin\mcp\install.mjs"               # 接入已检测到的 CodeBuddy + WorkBuddy
node "<仓库目录>\plugin\mcp\install.mjs" --target workbuddy   # 只装一个
node "<仓库目录>\plugin\mcp\install.mjs" --uninstall   # 只移除 oneteam 条目
```

- **CodeBuddy CLI** 用户级配置：`%USERPROFILE%\.codebuddy\mcp.json`。
- **WorkBuddy**：`%USERPROFILE%\.workbuddy\mcp.json` 与信任记录 `%USERPROFILE%\.workbuddy\mcp-approvals.json`。
- 安装器合并 `oneteam` 条目、保留其它服务器与未知字段、幂等；配置 JSON 损坏时直接报错不覆盖原文件。
- WorkBuddy 默认需要在 UI 里手动「信任」MCP 条目。安装器按 WorkBuddy 自身的规则写入预信任（`sha256(command|sortedArgsJoinedByComma|sortedEnvKeysJoinedByComma[|cwd])::oneteam`）；想手动信任就加 `--no-workbuddy-trust`。
- CodeBuddy 新开会话即可用；WorkBuddy 需刷新 MCP 设置或重启应用。
- 桥凭证由插件每次加载写入 `%USERPROFILE%\.dsh\oneteam\bridge.json`（若设置 `DSH_HOME`，按它的实际数据目录）；MCP 端每次调用重新读取，所以 DSH 重启或插件重载后不用重装。

### 可用工具（7 个）

| 工具 | 作用 |
|---|---|
| `oneteam_status` | 总览：连接状态、团队负载 / 花费、项目进度，以及本 MCP 会话的长后台操作 |
| `oneteam_agents` | `list` / `models`（读该成员所在引擎的真实模型目录）/ `update`（name、title、department、expertise、persona、enabled、isDirector，以及 **model、llmProvider**）/ `probe`（长耗时、真实调用模型）/ `reset` |
| `oneteam_project` | `list` / `get`（`detail:"full"` 带 PRD、交付物、验收与报告正文）/ `create` / **`import`（`cwd` 已有文件夹 + `goal` 需求，`name` 可选）** / `update` / `delete` / `activate` / `report` |
| `oneteam_requirements` | `analyze`（长耗时，可带 feedback 出新版本）/ `confirm`（可带 version 校验）/ `cancel` |
| `oneteam_plan` | 让总监基于已确认的 PRD 拆解计划与工单（长耗时） |
| `oneteam_tasks` | `list` / `add` / `update` / `delete` / `retry` |
| `oneteam_control` | `start` / `pause` / `resume` / `cancel` / `final_review` |

省略 `projectId` 时作用于当前激活项目。`analyze`、`plan`、`probe` 会先返回「已受理 + 操作 id」，不要重复提交；之后用 `oneteam_status` 或 `oneteam_project {action:"get"}` 轮询。**v0.5.0 默认全自动交付**：典型流程：`status` → `project create`（新建）或 `project import {cwd, goal}`（已有文件夹）→ `requirements analyze` → 轮询 `project get` 直到项目 `completed` 或停在需要处理的状态 → `project report`。`analyze` 成功后会自动确认 PRD、拆解、执行、验收与终验，MCP 调用者无需再手工调用 `confirm` / `plan` / `control start` / `final_review`。若要逐阶段手动控制，传 `autoRun:false` 后走旧流程：`confirm` → `plan` → 轮询 → `control start` → 轮询 → 报告。已有项目优先用 `import`：它直接在原目录工作，不需要复制文件或填新建项目表单；`import` 本身不调用模型，返回提示后仍需调用一次 `requirements analyze` 启动自动交付。

模型管理示例：`oneteam_agents {action:"models", agentId:"codex"}` 查看目录；`oneteam_agents {action:"update", agentId:"codex", model:"gpt-6.3-astra"}` 保存；`oneteam_agents {action:"probe", agentId:"codex"}` 实际调用验证。DSH 成员（`pm` / `dsh`）的模型带 provider，必须一起传 `llmProvider`，例如 `{action:"update", agentId:"dsh", model:"deepseek-v4-pro", llmProvider:"deepseek-account"}`；`model:""` 清回自动。`models` 只是读目录，不消耗模型 Token。

MCP 相关环境变量（一般无需手工设置）：

- `ONETEAM_BRIDGE_FILE`：显式指定 `bridge.json` 路径（安装器会写入条目的 `env`，方便不继承 DSH shell 环境的 WorkBuddy 桌面进程）。
- `ONETEAM_BRIDGE_URL` + `ONETEAM_BRIDGE_TOKEN`（可选 `ONETEAM_BRIDGE_ROUTE`）：绕过文件发现直连桥。
- `ONETEAM_MCP_GRACE_MS`：长耗时工具返回受理回执前等待最终结果的宽限毫秒数（默认 1500）。
- `ONETEAM_MCP_DEBUG=1`：调试日志写 stderr；stdout 始终只有 JSON-RPC。

## 数据与 API

- 状态目录：`<home>/.dsh/oneteam/`，`home = DSH_HOME || USERPROFILE || os.homedir()`；Windows 默认 `%USERPROFILE%\.dsh\oneteam\`。包含 `state.json`、`bridge.json`、`projects\<projectId>\requirements.md`、`report.md`、`runs\<runId>.json`。
- `bridge.json` 是带本机控制面 token 的敏感文件，不要提交到 Git 或分享。
- 插件注册的 HTTP 路由：`POST /dsh-oneteam/api`，请求体 `{ "action": "...", "payload": {...} }`。路由 `auth` 回调只对携带本次实例正确 `x-oneteam-token` 的请求返回 `anonymous`（MCP 等本机控制端）；其它请求交给 DSH Host 原生的 `required` 鉴权做 Host / Origin / 会话校验。v0.3.0 起 handler 不再自行比较 `Origin.host` 与 `Host`：DSH Desktop 的 `dsh-app://` 页面经 Electron 网关转发到本机 Host 时 `Origin` 已被剥掉，旧的自校验会把桌面端误判为 `403 CROSS_ORIGIN`（面板显示「连接中断 / cross-origin request refused」）。
- 动作分发：`state, ping, saveAgent, resetAgents, probeAgent, listAgentModels, createProject, importProject, pickProjectFolder, updateProject, deleteProject, setActiveProject, analyzeRequirements, cancelRequirements, confirmRequirements, planProject, addTask, updateTask, deleteTask, startProject, pauseProject, resumeProject, cancelProject, retryTask, finalReviewProject, resumeAutoPilot, getReport`。业务错误返回 HTTP 200 `{ok:false,error:{code,message}}`。完整实现见 `lib/index.js`。
- **已有项目导入（v0.4.0）与自动交付（v0.5.0）**：`importProject` 只接受已存在的非空绝对目录和 `goal`；`name` 可选（默认 `path.basename(cwd)`），`autoRun` 默认 `true`（仅显式 `false` 进入手动模式）。成功后直接建立 `status:'draft'` 项目并标记 `imported:true` / `importedAt`，不复制或移动文件；以真实路径（Windows 大小写不敏感）拒绝重复关联。`pickProjectFolder` 在 Windows 以 PowerShell `-STA` 的 WinForms `FolderBrowserDialog` 选择目录，前端也支持手动粘贴绝对路径。导入后由 UI 自动调用 `analyzeRequirements`（新建项目保存后也会自动调用），MCP 则需调用一次 `oneteam_requirements analyze`。随后自动推进器 `_kickAuto` / `_autoAdvance` 在 `draft` 阶段自动确认 PRD、拆解并启动调度，调度 / 验收 / 终验阶段自动收尾；该推进由 `manager.js` 的 `_autoQueued`/`_autoRunning` 去重，每次最多 8 步，任一阶段抛错就停下等待人工修正。失败工单重试、计划失败重试、终验重试以及预算恢复后的继续执行均有对应入口。宿主重启时 `store.js._reconcileStale()` 记录中断的自动项目与中断阶段，插件启动后 `manager.resumeAutoPilot()` 恢复自动运行；显式暂停 / 取消 / 完成 / `autoRun:false` 不自动唤醒。PRD 写入 `docs/oneteam-prd.md` 时若同名文件不是 OneTeam 文件，则另存 `docs/oneteam-prd-<projectId>.md`，不覆盖原有文档。

## Agent 适配与超时

- **DSH 原生子 Agent**（`dsh` provider）：通过宿主 `subagents.startActivation` 启动独立子 Agent；`pm` 负责需求分析，`dsh` 作为备用总监 / 后端算法主力。选中模型时传 `agentOptions:{provider: llmProvider, model}`，自动时继承父会话路由。usage 从子会话终端或宿主 cost-meter 回填；没有记录则标「待采集」。
- **Codex CLI**：`codex exec --json --skip-git-repo-check --ephemeral -m <agent.model || ONETEAM_CODEX_MODEL || gpt-6.3-astra>`；非 probe 阶段追加 `--dangerously-bypass-approvals-and-sandbox`。解析 JSONL usage；CLI 不返回费用 → 花费「待采集」。
- **CodeBuddy CLI**：`codebuddy -p - --output-format json --max-turns <taskMaxTurns>` 等；`agent.model` 非空时追加 `--model <id>`，非 probe 阶段追加 `--permission-mode bypassPermissions --dangerously-skip-permissions`。解析结果、usage 与 `total_cost_usd`。
- **豆包 CLI**：`doubao -p - --output-format json --permission-mode always_allow`（probe 用 `ask_always`）；`agent.model` 非空时追加 `--model <id>`。解析结果；未返回费用则「未上报」。

### 模型目录与校验

- `ProviderHub.listModels(agent)` 返回 `{models, defaultModel, defaultProvider?, source, warning?}`；按 provider 做 **60 秒**缓存（`MODEL_CACHE_TTL_MS=60000`），失败或带 warning 的部分结果不缓存。
- **DSH / pm**：`ctx.get('llm')` → `llm.listProviders()` → 对每个 provider `llm.listModels(provider)`；选项同时带 `provider` 与 `model`，默认取父会话当前路由。
- **Codex**：读取 `homeDir()/.codex/config.toml` 的 `model` 与 `model_catalog_json`（相对路径相对配置文件解析），解析 `slug`/`id`、显示名、描述、推理档位；不启动 Codex 子进程即可列目录（本机 5 个）。
- **CodeBuddy**：运行 `codebuddy --help`（20s）解析 `Currently supported: (...)`；失败回退到 v2.192.0 实测的 20 个模型并附 warning。
- **豆包**：运行 `doubao model list --json`（30s），兼容 `result.models` / `models`；失败附 warning。
- `updateAgent` 在写入前做实时校验：`model` 必须匹配 `^[A-Za-z0-9][A-Za-z0-9._:@+\/-]{0,199}$`（DSH 还要 `provider + model` 同时命中）；不合法 `INVALID_MODEL`，不在目录 `MODEL_UNSUPPORTED`，DSH 缺 provider `MODEL_PROVIDER_REQUIRED`；有 warning 的临时不可用时允许保存。空 `model` 清回自动。
- 目录只代表引擎/CLI 声明支持，**不保证账号额度**：本机实测 CodeBuddy `deepseek-v4.1-flash` 在目录中但返回 429；用卡片「连接测试」或 MCP `probe` 验证（会真实调用一次模型并消耗少量 Token）。

实际环境变量名与默认值（毫秒）：

| 环境变量 | 默认值 |
|---|---:|
| `ONETEAM_PROBE_TIMEOUT_MS` | 90000 |
| `ONETEAM_REQUIREMENTS_TIMEOUT_MS` | 240000 |
| `ONETEAM_PLAN_TIMEOUT_MS` | 240000 |
| `ONETEAM_WORK_TIMEOUT_MS` | 900000 |
| `ONETEAM_REVIEW_TIMEOUT_MS` | 900000 |
| `ONETEAM_FINAL_REVIEW_TIMEOUT_MS` | 900000 |
| `ONETEAM_DIRECTOR_COOLDOWN_MS` | 300000 |
| `ONETEAM_CODEX_MODEL` | `gpt-6.3-astra`（仅 `codex` 成员 `model` 为空时的兜底，成员自选优先） |

每个项目的 `taskMaxTurns` 默认 40（范围 2–120）；`reviewTimeoutSec` 默认 900 秒（范围 60–3600，复杂多文件项目建议 1200）。项目显式验收超时优先于全局默认。超时环境变量只接受 10,000–7,200,000 ms。

> 外部 Agent 在非 probe 阶段以放权 / 跳过确认的方式运行；请只把项目 `cwd` 指向你有权限、可回滚的目录。

## 开发与测试

无构建步骤：服务端为原生 ESM（Node ≥ 20），`lib/client.js` 是可直接被 DSH 加载的 module-loader bundle。

```powershell
cd plugin

npm test                           # unit + models + requirements + director + import-folder + autopilot + mcp-smoke + mcp-install
node test/bridge-smoke.mjs        # 需要运行中的 DSH 且 dsh-oneteam 已加载
npm run test:live:models           # 真实桥只读联调模型目录；不调用模型、不耗 Token
node test/models-live.mjs --probe  # 可选：实际跑连接探针（消耗少量 Token），可加 --probe <agentId>
node --check lib/index.js
node --check lib/client.js
node --check mcp/server.mjs
node --check mcp/install.mjs
```

测试无需网络和第三方 npm 包；详细模块说明见 [架构文档](../docs/ARCHITECTURE.md)。

## 许可证

[MIT](../LICENSE) © 2026 QIN8
