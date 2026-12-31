<div align="center">

# OneTeam

**在 DeepSeek Harness 的侧边栏里，开一家 AI 软件公司。**

产品经理写 PRD · 总监拆单与验收 · 多 Agent 按能力接单 · 全程可观测

[![Version](https://img.shields.io/badge/version-0.2.0-2dd4bf)](plugin/package.json)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933)](https://nodejs.org/)

[功能特性](#功能特性) · [零基础安装](#零基础安装让-agent-自己来装) · [使用教程](#使用教程) · [MCP](#在-codebuddy--workbuddy-中使用-mcp) · [技术实现](#技术实现) · [源码结构](#源码结构)

</div>

![OneTeam 监管总览](assets/oneteam-dashboard.png)

OneTeam 是一个开源的 **DeepSeek Harness（DSH）多 Agent 协作插件**。它不是一个简单的「把几个模型拉进群聊」的聊天框，而是一套有角色、有门禁、有验收记录的软件交付流程：

> 需求 → 产品经理写 PRD → 客户确认 → 总监拆解工单 → 各 Agent 按能力执行 → 独立验收 → 返工 / 重试 → 总监终验 → 项目报告

当前版本 **v0.2.0**。主要面向 **Windows 10/11 + DeepSeek Harness Desktop**，使用 **MIT** 许可证开放全部源码。

同一套指挥台通过内置的 **MCP Server** 暴露给 **CodeBuddy** 和 **WorkBuddy** —— 你可以在这些工具的对话里直接查询团队、创建项目、推进 OneTeam 的流程。

## 功能特性

| 能力 | 说明 |
|---|---|
| 产品经理 · 需求对接 | 独立的产品经理角色（默认由 DSH 原生子 Agent 承担）把原始需求整理成结构化 PRD（Markdown）。可以查看渲染版、提交反馈生成新版本、确认后交给总监。未确认 / 已过期 / 正在分析的 PRD 不能开工。 |
| 多角色团队 | 默认内置 5 个成员：DeepSeek 产品经理、Codex（第一总监）、DeepSeek Harness（备用总监 + 后端算法主力）、CodeBuddy（前端全栈）、豆包（视觉与文档）。名称、头衔、部门、专长、工作准则都可以在「团队身份」里修改并持久化。 |
| 双总监池 | 第一总监优先负责拆解、逐单验收、终验；它离线、超时、验收失败或冷却时，备用总监自动接管。发生切换会记录事件，不会静默失败。 |
| 复杂任务攻坚 | 总监可以把复杂任务标为 `complex` 亲自下场（`directorMode: 'engaged'`），并优先由另一位总监独立验收，避免自己写自己批。 |
| 工单调度 | 项目拆解为工单后，你可以修改、补充、删除工单；按并行度自动派发。每个工单支持独立验收、自动返工、失败重试、暂停 / 恢复 / 终止。 |
| 独立验收与终验 | 每张工单都要有验收意见（分数、结论、问题、必改项）。返工次数受项目设置限制；全部处理完后由总监对照 PRD 终验并生成报告。 |
| 监管总览 | 实时看到每个成员的待命 / 工作中状态、当前任务、负载、已验收工单数、花费；跨 Agent 的事件流、当前工单看板，点击成员可查看完整调用明细。 |
| 花费与 Token 明细 | 每次运行的耗时、阶段、状态、输入 / 输出 / 缓存 token、已上报费用都留痕。**CLI 没上报的 token 或费用显示「待采集 / 未上报」，不估算、不当成 0 虚报。** |
| 原生侧边栏入口 | 插件加载后出现在 DSH 左侧栏「插件」下方，点一下就能在对话主区域打开 OneTeam 指挥台（不是弹窗遮罩）。输入框里的 `OneTeam` 快捷按钮也会跳转到这个页面。 |
| MCP 控制面 | 随插件分发的零依赖 stdio MCP Server，把 7 类 OneTeam 工具提供给 CodeBuddy / WorkBuddy。与 DSH 面板读写同一份状态，不复制数据。 |

### 默认团队

| 成员 | 默认引擎 | 默认角色 |
|---|---|---|
| DeepSeek 产品经理（`pm`） | DSH 原生子 Agent | 需求分析、撰写 PRD；不接普通工单、不能当总监 |
| Codex · GPT-6.3（`codex`） | Codex CLI | 第一总监（`directorRank=1`）：拆解、验收、终验、攻坚复杂任务 |
| DeepSeek Harness（`dsh`） | DSH 原生子 Agent | 备用总监（`directorRank=2`）+ 后端 / 算法 / 测试主力 |
| CodeBuddy（`codebuddy`） | CodeBuddy CLI | 前端工程师 · 全栈开发 |
| 豆包（`doubao`） | 豆包 CLI | 视觉与文档设计 |

这些默认值只是起点：可以在「团队身份」里改名、换人设、调整总监顺序；没有安装或登录的成员直接停用即可。**至少保留一名启用总监** 是强制校验。

## 环境要求

| 组件 | 是否必须 | 说明 |
|---|---|---|
| Windows 10/11 | 是（当前版本实测平台） | 需要 PowerShell。命令以 Windows 为例，其它系统请按实际路径调整 |
| DeepSeek Harness Desktop（DSH） | 是 | 插件宿主。先安装并登录 DSH，确认可以正常使用桌面端 |
| Git | 是 | 用于获取与更新源码 |
| Node.js **20+** | 是 | MCP 安装器 / MCP Server 需要；DSH 插件本身运行在 DSH 内 |
| Codex CLI、CodeBuddy CLI、豆包 CLI | 可选 | 想用哪个成员就装哪个，并完成该 CLI 自己的登录。没装的成员探针会显示离线，停用即可 |
| WorkBuddy | 可选 | 仅「在 WorkBuddy 里使用 MCP」时需要；它不必作为 OneTeam 成员 |
| 一个 AI Agent（能执行终端命令） | 可选 | 用于「零基础：让 Agent 自己装」。DSH、CodeBuddy、WorkBuddy 都可以 |

> 建议一开始只保留已经能用的成员。后续随时回来「团队身份 → 连接测试 / 启用」即可。

## 零基础安装：让 Agent 自己来装

**你不需要懂命令行。** 把下面整段话复制给任意能执行终端命令的 AI Agent（在 DSH 里新开一个会话即可）：

```text
请帮我在这台 Windows 电脑上安装 OneTeam（DeepSeek Harness 的多 Agent 协作插件）。请直接动手执行并验证，不要只给步骤，也不要编造成功。

仓库地址：https://github.com/QIN8/OneTeam

要求：
1. 检查 git 和 node（需要 Node.js 20 或更高）是否可用。缺少哪个就先告诉我正确的安装方法，不要猜测或编造结果。
2. 看看 %USERPROFILE%\OneTeam 是否已存在：如果已经是 OneTeam 仓库，就执行 git -C "%USERPROFILE%\OneTeam" pull --ff-only；如果不存在，就执行 git clone https://github.com/QIN8/OneTeam.git "%USERPROFILE%\OneTeam"。如果该目录存在但不是 OneTeam 仓库，不要删除里面的任何文件，改用 %USERPROFILE%\OneTeam-dsh 并在最后告诉我换了目录。
3. 在 PowerShell 里执行：
   powershell -NoProfile -ExecutionPolicy Bypass -File "%USERPROFILE%\OneTeam\install.ps1" -Profile desktop
   （如果第 2 步用了备用目录，把路径换成实际克隆目录。）
4. 这个脚本会安装 DSH 插件；如果检测到本机有 CodeBuddy 或 WorkBuddy，也会把 OneTeam MCP 接入。若脚本或命令报错，请读懂报错并修复后重试一次；无法解决就原样告诉我报错，不要把失败说成成功。
5. 完成后请告诉我：你实际执行的命令、安装结果、哪些可选成员当前不可用；并提醒我完全退出并重新打开 DeepSeek Harness，在左侧栏「插件」下方检查是否出现 OneTeam。

注意：不要输出、上传或分享任何 token、密码、%USERPROFILE%\.dsh\oneteam\bridge.json 或其它凭证；不要删除我电脑上已有的文件；不要安装或登录新的 AI 服务。
```

Agent 执行完后，你只要做两件事：

1. **完全退出并重新打开 DeepSeek Harness**（只刷新浏览器页面也可以试一次）。
2. 看左侧栏「插件」下方是否出现 **OneTeam**，点它，看到深色指挥台就成功了。

如果没看到 OneTeam：打开 DSH 的「插件」管理页，确认 `dsh-oneteam` 已安装且已启用；还是不行就把 Agent 报告里的报错原样发给它继续排查。

### 手动安装（也可以自己动手）

```powershell
# 1) 把源码放到本机任意目录；下面用 %USERPROFILE%\OneTeam 举例
cd $env:USERPROFILE
git clone https://github.com/QIN8/OneTeam.git
cd .\OneTeam

# 2) 一键脚本：安装 DSH 插件，并自动接入检测到的 CodeBuddy / WorkBuddy
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Profile desktop

# 3) 完全退出并重新打开 DeepSeek Harness，左侧栏应出现 OneTeam
```

不想用脚本的话，核心只有这两步：

```powershell
# 找到 dsh：优先 PATH 里的 dsh，否则用 DSH Desktop 默认安装路径
$dsh = (Get-Command dsh -ErrorAction SilentlyContinue).Source
if (-not $dsh) { $dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" }
& $dsh plugin --profile desktop add "$env:USERPROFILE\OneTeam\plugin"
```

然后**完全退出并重新打开 DSH Desktop**。若在「插件」页看到 `dsh-oneteam` 但未启用，手动启用即可。

### 只接入 CodeBuddy / WorkBuddy（MCP）

确保 DeepSeek Harness 正在运行、插件已加载（打开一次 OneTeam 面板即可确认）：

```powershell
# 先预览会改哪些文件
node "$env:USERPROFILE\OneTeam\plugin\mcp\install.mjs" --dry-run

# 默认同时接 CodeBuddy + WorkBuddy（不存在配置的客户端会报错提示）
node "$env:USERPROFILE\OneTeam\plugin\mcp\install.mjs"

# 只装其中一个
node "$env:USERPROFILE\OneTeam\plugin\mcp\install.mjs" --target codebuddy
node "$env:USERPROFILE\OneTeam\plugin\mcp\install.mjs" --target workbuddy

# 从两端移除 oneteam 条目（其它 MCP 配置保留）
node "$env:USERPROFILE\OneTeam\plugin\mcp\install.mjs" --uninstall
```

- CodeBuddy CLI 新开一个会话即可使用 OneTeam 工具。
- WorkBuddy 需要刷新 MCP 设置，或重启 WorkBuddy。首次可能需要你手动点一次「信任」；安装器默认会按 WorkBuddy 自己的规则写入信任记录，若想手动信任，安装时加 `--no-workbuddy-trust`。
- 安装器是幂等的：重复运行只更新 `oneteam` 条目，保留其它 MCP 服务器与未知字段；配置文件是损坏的 JSON 时会报错退出，不覆盖原文件。

### 更新与卸载

```powershell
# 更新：拉取代码后在 DSH 插件页重载 dsh-oneteam，或重启 DSH
cd "$env:USERPROFILE\OneTeam"
git pull --ff-only

# 卸载 MCP 集成（如果装过）
node "$env:USERPROFILE\OneTeam\plugin\mcp\install.mjs" --uninstall

# 从 DSH 的 desktop profile 卸载插件（或在 DSH 插件管理页操作）
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $dsh plugin --profile desktop remove dsh-oneteam
```

## 使用教程

### 1. 打开与认识界面

在 DSH 左侧栏点击 **OneTeam**。指挥台有四个标签页：

- **监管总览**：团队状态、运行中工单、当前项目、协作事件、累计花费；下方是 Agent 网络卡片，点成员或「明细」可看每个 Agent 的阶段运行、耗时、输出、token、费用。
- **项目工单**：新建项目、需求分析、PRD、总监拆解、任务看板、执行控制、报告。
- **团队身份**：编辑成员身份、工作准则、启用状态；做连接测试；恢复默认团队。
- **验收与报告**：历史项目、逐单验收意见、最终验收与 Markdown 报告。

### 2. 先确认团队在线

进入 **团队身份**：

1. 把没有安装或暂时不想用的成员关掉（例如先只用 DeepSeek 产品经理 + Codex + DeepSeek Harness）。
2. 对要用的成员点连接测试；失败时看真实原因（未登录 / 找不到 CLI / 超时），修好再启用。
3. 想换名字、职责、专长或人设，直接编辑保存。想换第一总监：打开成员的「总监」开关并调整顺序；产品经理不能被设为总监。
4. 所有人设修改只影响后续任务，不会动已完成项目的历史记录。

### 3. 新建项目

在 **项目工单 → 新建项目** 填写：

| 字段 | 说明 | 建议 |
|---|---|---|
| 项目名称 / 客户 | 仅用于展示与归档，可留空客户 | 起一个好辨认的名字 |
| 原始需求 | 用大白话写你要做什么、给谁用、验收标准是什么 | 可以直接贴上你的想法，产品经理会整理成 PRD |
| 工作目录 | **必须已存在的绝对路径**；所有 Agent 都在这个目录里读写代码与产物 | 专门新建一个空目录或独立 Git 仓库，不要指向存放隐私资料的大目录 |
| 预算（USD，`budgetUsd`） | 可选。已知花费达到上限时项目会自动暂停并等待你处理；只累计已上报的花费，未上报的会单独标注，因此不是硬上限承诺 | 新手可以先不填 |
| 并行工单 | 同一时间最多跑几张工单 | 建议 1–2，先跑通再提高 |
| 返工上限 | 单张工单验收不过时最多返工几次 | 默认 1 通常够用 |
| 每单最多轮次（`taskMaxTurns`） | 执行 Agent 一次任务最多可用的轮次，默认 **40**，范围 2–120 | 默认 40；复杂任务可到 60 或更多 |
| 单次验收超时（`reviewTimeoutSec`） | 总监验收 / 终验的单次超时秒数，默认 **900**，范围 60–3600 | 复杂多文件项目建议 **1200** |

> ⚠️ 工作目录中的所有文件都可能被 Agent 读取或修改。请只把有权限、可回滚的目录交给它；建议先 `git init` / 做一次提交。

### 4. 产品经理写 PRD → 你确认

1. 点 **开始需求分析**（或类似「让产品经理分析需求」按钮）。等它跑完；开始只是受理，进度看事件流或状态。
2. 阅读生成的 PRD：目标、用户故事、功能需求、验收标准等。不认可就在反馈框写修改意见，让产品经理生成 **新版本**。
3. 满意后点 **确认 PRD**。从这一刻起，总监才能拆解、项目才能开工。
4. 门禁规则：没有已确认 PRD、正在分析、PRD 版本过期时，拆解和开工都会被拒绝（`PRD_REQUIRED` / `PRD_UNCONFIRMED` / `PRD_STALE` 等错误会告诉你原因）。修改已确认的 PRD 会重新进入待确认状态。

### 5. 总监拆解 → 执行 → 逐单验收

1. PRD 确认后让 **总监拆解项目**。第一总监优先；它不可用时会自动落到备用总监。
2. 看生成的工单（标题、描述、验收标准、执行人、是否复杂），可以手工增删改、调整执行人或复杂任务标记。
3. 点 **开始执行**。调度器按并行度派单：每个工单先由执行成员完成，再由独立总监验收；验收不过会带必改项返工，超过返工次数或仍不过则记为失败。
4. 随时可以 **暂停 / 恢复 / 终止** 整个项目；单张失败工单可以 **重试**（上一轮验收意见会一并带回去）。总监执行过的工单优先由另一位总监验收；只有团队里没有独立总监时才在明确标注的情况下自审。
5. 如果某个总监离线 / 超时 / 失败，它进入冷却，备用总监接管；事件流里会记录这次切换。

### 6. 终验、报告、复盘

- 工单处理完后可以 **总监终验**（也可手动触发）。终验对照 PRD 总结完成度、遗漏与结论。
- 在 **验收与报告** 查看逐单验收结果，打开或导出 Markdown 报告（同时保存在项目数据目录中）。
- 在 **监管总览** 点任意 Agent 卡片或花费数字，可以查看每次阶段运行的耗时、状态、输出预览、usage 与费用来源。未知值显示「待采集 / 未上报」。

### 常见问题

| 现象 | 排查 |
|---|---|
| 侧边栏没有 OneTeam | 确认插件 `dsh-oneteam` 已安装并启用；完全退出并重启 DSH；确保 DSH 版本带有 `main` 与 `sidebar.panellist` 布局插槽（本版本在 DSH Desktop 实测） |
| 某个成员离线 | 在「团队身份 → 连接测试」看原因：CLI 没装、没登录或超时。装好 / 登录后重试；不用的成员直接停用 |
| 工单卡住或轮次用尽 | 任务默认最多 40 轮；把 `taskMaxTurns` 调到 60，或把需求拆成更小工单后重试 |
| 验收超时 | 复杂多文件项目把 `reviewTimeoutSec` 调到 1200；也可设置环境变量调整全局默认超时（见下表） |
| 花费显示「待采集」 | 该 Agent CLI 没返回费用（例如 Codex 只返回 token 用量）。OneTeam 不估算、不伪造 |
| WorkBuddy 看不到 MCP 工具 | 先确认 DSH 正在运行且打开过 OneTeam；再执行 `node "$env:USERPROFILE\OneTeam\plugin\mcp\install.mjs" --dry-run` 检查配置；在 WorkBuddy 刷新 MCP 设置或重启 |
| CodeBuddy 看不到工具 | 新开一个 CodeBuddy 会话；检查 `%USERPROFILE%\.codebuddy\mcp.json` 是否包含 `oneteam` |

## 在 CodeBuddy / WorkBuddy 中使用 MCP

OneTeam 不只是 DSH 里的面板：随插件分发的 `plugin/mcp/server.mjs` 是一个 **零依赖的 stdio MCP Server（JSON-RPC 2.0）**。它通过 DSH 内 `dsh-oneteam` 插件注册的带凭证 HTTP 桥读写同一份 OneTeam 状态，不另起服务、不复制数据。

```text
CodeBuddy / WorkBuddy ──stdio(MCP)──▶ plugin/mcp/server.mjs
                                      │ 每次调用读取 bridge.json（URL + token）
                                      ▼
DSH 宿主中的 OneTeam HTTP 桥 ◀── HTTP POST /dsh-oneteam/api
                                      ▼
                                OneTeamManager（同一份状态）
```

### 配置位置

- **CodeBuddy CLI**：`%USERPROFILE%\.codebuddy\mcp.json` 的 `mcpServers.oneteam`。
- **WorkBuddy**：`%USERPROFILE%\.workbuddy\mcp.json` 的 `mcpServers.oneteam`；以及 WorkBuddy 的 MCP 信任记录 `%USERPROFILE%\.workbuddy\mcp-approvals.json`。
- 实际发现路径会尊重 `DSH_HOME` / `USERPROFILE`。安装器会把找到的桥文件路径写入 MCP 条目的 `env.ONETEAM_BRIDGE_FILE`，因此 WorkBuddy 桌面进程不继承 shell 环境也能找到 DSH 的桥。
- 桥凭证由插件每次加载时生成并写到 `%USERPROFILE%\.dsh\oneteam\bridge.json`；MCP 端每次调用都会重新读取，所以 DSH 重启或插件重载后**不用重装 MCP**。文件权限由插件设为仅当前用户可读写（0600），不要把它提交到任何仓库或发给别人。

### 7 个 MCP 工具

| 工具 | 作用 |
|---|---|
| `oneteam_status` | 总览：连接状态、团队负载 / 花费、项目进度，以及本 MCP 会话的后台长操作 |
| `oneteam_agents` | `list` / `update`（name、title、department、expertise、persona、enabled、isDirector）/ `probe`（长耗时）/ `reset` |
| `oneteam_project` | `list` / `get`（`detail:"full"` 带 PRD、交付物、验收与报告正文）/ `create` / `update` / `delete` / `activate` / `report` |
| `oneteam_requirements` | `analyze`（长耗时，可带 `feedback` 出新版本）/ `confirm`（可带 `version` 校验）/ `cancel` |
| `oneteam_plan` | 让总监基于已确认的 PRD 拆解计划与工单（长耗时） |
| `oneteam_tasks` | `list` / `add` / `update` / `delete` / `retry` |
| `oneteam_control` | `start` / `pause` / `resume` / `cancel` / `final_review` |

使用提示：

- 省略 `projectId` 时作用于当前激活项目。
- `analyze`、`plan`、`probe` 是长耗时操作：工具会先返回「已受理 + 操作 id」，**不要重复提交**；随后用 `oneteam_status` 或 `oneteam_project {action:"get"}` 轮询结果。
- 典型流程：`oneteam_status` → `oneteam_project {action:"create"}` → `oneteam_requirements {action:"analyze"}` → 轮询 → `confirm` → `oneteam_plan` → 轮询 → `oneteam_control {action:"start"}` → 持续轮询 → `oneteam_project {action:"report"}`。
- 在 WorkBuddy 里第一次使用前，请确认它信任了 `oneteam` 这个 MCP 条目（设置页刷新 / 点信任，或重跑安装脚本）。

## 技术实现

> 下面的内容面向想读源码、二次开发或提交 PR 的同学。更细的模块说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

### 总体架构

```text
┌──────────────────────────────── DSH Desktop ────────────────────────────────┐
│  Web UI: plugin/lib/client.js（DSH 模块加载器 bundle，React.createElement）  │
│    ├─ sidebar.panellist  → OneTeam 图标 / 入口                                │
│    ├─ sidebar.panellist.trailing → 工作中 Agent 数量徽标                       │
│    ├─ conversation.input.right → 输入框快捷按钮（跳转）                        │
│    ├─ main（key=dsh-oneteam） → 全页指挥台，替代遮罩兜底                       │
│    └─ 每 1800ms 轮询 state，交互动作 POST /dsh-oneteam/api                    │
│                                  │                                            │
│  plugin/lib/index.js（DSH 插件入口，ctx.inject(['webServer'])）                │
│    ├─ 注册精确路由 /dsh-oneteam/api，自校验同源或 x-oneteam-token               │
│    └─ 写 bridge.json（随机 token），供 MCP 侧发现                              │
│                                  ▼                                            │
│  OneTeamManager（manager.js）—— 流程状态机 / 门禁 / 调度 / 验收 / 报告          │
│    ├─ ProviderHub（providers.js）── DSH 子 Agent、Codex、CodeBuddy、豆包 CLI   │
│    ├─ OneTeamStore（store.js）── state.json、PRD、报告、runs/<runId>.json      │
│    └─ prompts.js / route.js / report.js / usage.js / constants.js / util.js   │
└───────────────────────────────────────────────────────────────────────────────┘
          ▲ HTTP + x-oneteam-token
          │
plugin/mcp/server.mjs（零依赖 stdio MCP Server，JSON-RPC 2.0）
          ▲ stdio MCP
CodeBuddy CLI / WorkBuddy
```

### 1. 插件如何挂进 DSH

- `plugin/package.json` 声明 `"dsh": { "bundle": { "patch": "./cordis.patch.yml" }, "client": { "platform": "web", ... } }`。`cordis.patch.yml` 用一条 `insert` 把 id 为 `dsh-oneteam` 的插件块加入 DSH 配置树。
- 服务端入口 `lib/index.js` 的 `apply(ctx, config)` 创建 `OneTeamStore` → `ProviderHub` → `OneTeamManager`，通过 `ctx.effect` 管理释放；`ctx.inject(['webServer'])` 注册 `/dsh-oneteam/api`。
- 浏览器端 `lib/client.js` 是一个**无需单独构建**的 DSH 模块加载器 bundle：`window.__ModuleLoader__.load({ id: 'dsh-oneteam', factory(require) { const React = require('react'); ... } })`，导出 `name`、`inject: ['slots']` 和 `apply`。
- `apply` 里通过 `slots.inject('main', () => slots.register({ name: 'main', key: 'dsh-oneteam' }, MainPage))` 把指挥台挂进主列；同时注册 `sidebar.panellist`（图标入口）、`sidebar.panellist.trailing`（工作徽标）、`conversation.input.right`（输入框快捷入口）和 `shell.overlay`（宿主没有 `main` 插槽时的兜底）。
- 所以 OneTeam 是 DSH 的一等公民页面：从侧边栏点开是整页，不需要 iframe，也不另起端口。

### 2. HTTP API、同源校验与桥凭证

- `lib/index.js` 导出 `dispatch(mgr, input)`，按 `action` 分发（节选）：

  - 状态 / 团队：`state`、`ping`、`saveAgent`、`resetAgents`、`probeAgent`
  - 项目：`createProject`、`updateProject`、`deleteProject`、`setActiveProject`
  - 需求：`analyzeRequirements`、`cancelRequirements`、`confirmRequirements`
  - 执行：`planProject`、`addTask`、`updateTask`、`deleteTask`、`startProject`、`pauseProject`、`resumeProject`、`cancelProject`、`retryTask`、`finalReviewProject`、`getReport`

- 成功响应 `{ ok: true, ...result, state: mgr.snapshot() }`；业务错误以 HTTP 200 `{ ok: false, error: { code, message } }` 返回，便于客户端显示具体门禁原因。
- 路由注册为精确匹配 `/dsh-oneteam/api`、`auth: 'anonymous'`，但 handler 自己做准入：请求头 `x-oneteam-token` 与本次插件实例的随机 token 以 `crypto.timingSafeEqual` 比较；没有 token 时只允许 `Origin` 与 `Host` 同源的浏览器请求，跨源直接 `403 CROSS_ORIGIN`。
- 插件加载时用 `crypto.randomBytes(24).toString('hex')` 生成桥 token，写到数据目录的 `bridge.json`：

```json
{
  "version": 1,
  "service": "dsh-oneteam-bridge",
  "route": "/dsh-oneteam/api",
  "url": "http://127.0.0.1:<port>",
  "token": "<每次加载随机生成>",
  "pid": 12345,
  "updatedAt": "2026-01-01T00:00:00.000Z"
}
```

- 卸载时只有 `bridge.json` 里的 token 仍是本次实例的 token 才删除文件，避免误删新实例的凭证。
- **安全边界**：`bridge.json` 就是本机控制面的凭证。不要提交、不要截图外发；如果你换端口或换 profile，MCP 端每次调用自动重新发现。

### 3. 数据模型与持久化

- `lib/util.js`：`homeDir()` 取 `DSH_HOME || USERPROFILE || os.homedir()`，`dataDir()` 为 `<homeDir>/.dsh/oneteam`。默认即 `%USERPROFILE%\.dsh\oneteam\`。
- `OneTeamStore`（`lib/store.js`）：加载时归一化 / 迁移旧版本字段；保存走串行队列与原子写入（临时文件 + 替换），避免轮询、任务回写并发导致状态写坏。
- `state.json` 保存团队身份、项目、工单、事件、运行摘要、当前激活项目等；`snapshot()` 为每个 Agent 附加运行时字段：`available / availabilityDetail / status (offline|working|idle) / currentTasks / runs / completedRuns / completedTasks / costUsd / knownCostRuns / unknownCostRuns / inputTokens / outputTokens / cacheReadTokens / coolingDown / cooldownUntil / lastFailure`。
- 每个项目在 `projects/<projectId>/` 下有 `requirements.md`（PRD Markdown）、`report.md`（终验报告）和 `runs/<runId>.json`（完整运行记录、输出原文与 usage）。PRD 也会写到工作目录的 `docs/oneteam-prd.md`。
- 每轮运行记录包含 `kind`（`requirements` / `plan` / `work` / `review` / `final_review` / `probe`）、`agentId`、起止时间、状态、错误、usage、输出预览 / 完整输出。未知花费保留 `costKnown: false`。

### 4. 生命周期与状态机

```text
draft ──analyzeRequirements──▶ requirements.status: running（分析中）──▶ done（待确认的 PRD 版本）
  │                                        │
  │                               confirmRequirements（校验版本，过期/未确认则门禁拒绝）
  ▼
已确认 PRD ──planProject──▶ 工单列表（pending）──startProject──▶ running
                                                      │
                 ┌────────────────────────────────────┘
                 ▼
  pending ─▶ running（ProviderHub 执行）─▶ reviewing（独立总监验收）
                  ▲                             │
                  └──── reworking ◀──── 不通过 / 必改项（受 maxRework 限制）
                                                │
                                                ▼
                                           completed / failed / blocked / cancelled
                                                      │
全部处理完 ──finalReviewProject──▶ finalizing ──▶ completed（报告写入 report.md）
项目级状态：draft / running / paused / finalizing / completed / needs_attention / cancelled
```

- **PRD 门禁**：`PRD_REQUIRED`（还没 PRD）、`PRD_UNCONFIRMED`（未确认）、`PRD_STALE`（确认后又有新版本）等会阻止拆单、开工或手工建单。需求变更必须重新确认。
- **规划**：`planProject` 由当前可用总监按已确认的 PRD 产出结构化计划与工单（`complex` 标记、验收标准等）。解析失败 / 超时按失败处理，不会编造计划。
- **调度**：`maxParallel` 控制并发；每个阶段都有硬超时（见环境变量表）。暂停、取消会向在跑运行发出中断信号，并记录事件。
- **验收 / 返工**：验收提示词要求输出结构化 JSON（分数、结论、问题、必改项），对执行结果做独立检查；不通过进入返工，必须带上必改项；超过上限记失败。人工重试会把上一轮意见带给执行者。
- **终验**：总监对照 PRD 与各工单验收结果生成最终总结并写 `report.md`，面板「验收与报告」展示并可导出。

### 5. 双总监、能力路由与复杂任务

- 成员有 `isDirector` / `directorRank` 字段。默认 `codex`（rank 1）第一优先，`dsh`（rank 2）备用。`pm` 是产品经理，强制不能当总监、不参与普通工单自动派发。
- `ProviderHub` 对每个成员做可用性探测并缓存结果；`OneTeamManager` 在需要总监时选择当前可用、未冷却且优先级最高的总监。
- **健康冷却**：总监一次失败 / 超时 / 不可达会被记入运行时的 `_directorHealth`，冷却窗口默认 **300000 ms（5 分钟）**，可通过 `ONETEAM_DIRECTOR_COOLDOWN_MS` 调整。冷却中后续阶段自动绕过它，并触发 `fallbackUsed` 事件；冷却结束重新尝试原第一总监。
- **避免自审**：总监执行过的工单，验收优先选另一位可用的独立总监。只有团队里没有独立总监时才走自审兜底，并在事件/记录中明确标注。
- **复杂任务**：`complex` 工单可由总监亲自执行（`directorMode: 'engaged'`），失败后回落到其他可用成员（优先 DeepSeek）；提示词与角色能力在 `prompts.js` / `route.js` 中按阶段选择。
- 子 Agent 边界：DSH 子 Agent 虽然以 `delivery: 'caller'` 启动，宿主仍可能给它 `send_message` 工具；如果它主动给父 Agent 发消息，会重新唤醒父会话、重复消耗 token。OneTeam 的各阶段提示词都明确禁止调用 `send_message` 唤醒父会话，并在单元测试里断言。

### 6. Provider 适配层（`lib/providers.js`）

| 成员 / provider | 启动方式 | 结果与用量解析 |
|---|---|---|
| `pm`、备用总监 / 后端 `dsh` | 通过宿主 DSH 的 `subagents.startActivation` 原生启动子 Agent（独立身份、独立上下文与子会话），以 caller delivery 返回 | 记录阶段输出；尝试从子会话终端 usage 或宿主 cost-meter 账本回填；账本没有条目时显示「待采集」 |
| `codex` | `codex exec --json --skip-git-repo-check --ephemeral -m <ONETEAM_CODEX_MODEL>`；非 probe 阶段再加 `--dangerously-bypass-approvals-and-sandbox` | 解析 JSONL 事件与 usage（input/output/cached）；CLI 不返回费用 → `costKnown:false`、花费「待采集」，不估算 |
| `codebuddy` | `codebuddy -p - --output-format json ...`（非 probe 带放权 / 跳过确认参数） | 解析 JSON 结果、usage 与 `total_cost_usd` |
| `doubao` | `doubao -p - --output-format json --permission-mode always_allow`（probe 用 `ask_always`） | 解析 JSON 结果；未返回费用则显示「未上报」 |

- 外部 CLI 的输出可能很大，Provider 有输出上限；超时 / 中止有明确错误码（如 `TIMEOUT` / `ABORTED`），stderr 尾部会进入错误信息，方便排查。
- 没有安装或登录的 CLI 探针失败会给出真实原因；团队页可将该成员停用。
- Codex 默认模型 `gpt-6.3-astra`，可用 `ONETEAM_CODEX_MODEL` 覆盖。

### 7. Token 与成本口径（`lib/usage.js`）

- 每次运行结束后把 `usage`（`inputTokens`、`outputTokens`、`cacheReadTokens`、`costUsd`、`costKnown` 等）写进运行记录；`snapshot()` 按 `agentId` 聚合出花费、运行次数、已知 / 未知成本次数、token 汇总。
- **未知就是未知**：Codex 只上报 token、没有费用；DSH / PM 在宿主账本无记录时也是未知。未知成本不会按 0 计入总额，也不使用外部价格表估算；面板显示「待采集 / 未上报」。
- 预算控制只根据已上报的 `costUsd` 与 `budgetUsd`：达到上限时项目会自动暂停并等待人工处理（提高预算或终止）；因为存在未知成本，它不是财务意义上的硬上限。
- 不读取闭源 CLI 的内部隐私，只统计 OneTeam 亲自启动并记录到的阶段运行与它们主动输出的 usage。

### 8. MCP Server 与安装器

- `plugin/mcp/server.mjs` 仅用 Node 标准库实现 stdio JSON-RPC 2.0：注册 7 个工具、发送 `tools/list` / `tools/call` 结果。不依赖 npm 包，也不需要构建。
- 每次工具调用前按 `ONETEAM_BRIDGE_URL` + `ONETEAM_BRIDGE_TOKEN`，或自动查找 bridge 文件（`ONETEAM_BRIDGE_FILE`，否则按 `DSH_HOME` / `USERPROFILE` / homedir 推导的 `.dsh/oneteam/bridge.json`）；对 `POST /dsh-oneteam/api` 带 `x-oneteam-token` 调 `dispatch` 对应动作。DSH 重启后自动读到新 token / 端口。
- 长耗时工具（`analyze`、`plan`、`probe`）在 `ONETEAM_MCP_GRACE_MS`（默认 1500ms）内等结果；没等到就返回已受理和操作 id，随后用 `oneteam_status` 轮询。stdout 只发送 JSON-RPC，调试日志在 `ONETEAM_MCP_DEBUG=1` 时走 stderr。
- `plugin/mcp/install.mjs`：读写 `%USERPROFILE%\.codebuddy\mcp.json` 与 `%USERPROFILE%\.workbuddy\mcp.json`；保留其它 server 与未知字段，幂等更新 `oneteam` 条目。对 WorkBuddy 还会按它自身的规则计算条目 hash 并写入 `mcp-approvals.json`（不写则需要在 UI 手动信任；`--no-workbuddy-trust` 可关闭预信任）。`--dry-run` 不写文件；`--json` 给自动化用。

### 9. 前端实现要点

- `lib/client.js` 不引入打包器：使用全局 `window.__ModuleLoader__.load`，`require('react')` / `require('react-dom')` 由 DSH 提供；全部 UI 用 `React.createElement` 写在一个 bundle 文件里。
- 全局 store 是 `{ open, data, connected, error, tab, busy, toast, agentDetailId }`，通过简单订阅 + `useStore` 驱动渲染；每 1800ms 轮询 `state` 并处理断连。所有交互都走同一个 `/dsh-oneteam/api`，不直接在浏览器里访问各 Agent CLI。
- 当 DSH 布局服务存在时，`slots.register('main', { key: 'dsh-oneteam' })` 与 sidebar 选中状态单向联动：从 side bar 点 OneTeam，`MainPage` 渲染为整页；关闭按钮回到会话。若宿主不支持 `main`，才使用 `shell.overlay` 回退。
- 敏感操作（取消项目、删除项目等）有确认；PRD 有专用渲染（Markdown 转义后展示）；Agent 输出只做文本 / Markdown 展示，不会执行其中的 HTML / 脚本。

### 10. 开源版本说明与安全建议

- OneTeam 本身不访问外部网络：只有你启用的 Agent CLI 与其模型供应商通信；它们会把你的需求、代码与输出按各自服务的规则发送到云端处理。
- 在非 probe 阶段，Codex / CodeBuddy / 豆包会以放权 / 跳过确认的参数运行（这是让它们无人值守完成工单所必需的）。因此**务必把项目工作目录指向独立、可回滚、你愿意让 Agent 修改的目录**，不要指向家目录、系统目录或含密钥的目录。
- 不要把 `%USERPROFILE%\.dsh\oneteam\`（尤其是 `bridge.json`、`state.json`、`runs/`）提交到 Git 或放进公开的 issue 附件；其中的运行输出可能包含你的源码与提示词。
- 建议给工作目录先做一次 Git 提交，出问题可以 `git diff` / `git restore` 审阅或回滚 Agent 的改动。

## 源码结构

```text
OneTeam/
├─ README.md                    # 你正在看的文件
├─ LICENSE                      # MIT
├─ install.ps1                  # Windows 一键安装脚本（DSH 插件 + 自动 MCP 接入）
├─ docs/
│  └─ ARCHITECTURE.md           # 更详细的模块与流程说明
├─ assets/
│  └─ oneteam-dashboard.png     # README 展示的界面截图
├─ .gitignore
└─ plugin/                      # npm 包 dsh-oneteam@0.2.0
   ├─ package.json              # DSH bundle / client 声明、脚本、exports
   ├─ cordis.patch.yml          # 把 dsh-oneteam 插入 DSH 配置树
   ├─ README.md                 # 插件包说明
   ├─ lib/
   │  ├─ index.js               # DSH 插件入口：路由、鉴权、bridge.json、dispatch
   │  ├─ client.js              # 浏览器端：DSH 模块加载器 bundle + React UI
   │  ├─ manager.js             # OneTeamManager：需求门禁、规划、调度、验收、终验
   │  ├─ providers.js           # ProviderHub：DSH 子 Agent / Codex / CodeBuddy / 豆包
   │  ├─ store.js               # OneTeamStore：加载迁移、串行原子保存
   │  ├─ constants.js           # 默认成员、状态标签、常量
   │  ├─ prompts.js             # 产品经理 / 规划 / 执行 / 验收 / 终验提示词
   │  ├─ route.js               # 成员与工单路由
   │  ├─ report.js              # 项目报告生成
   │  ├─ usage.js               # token / 成本聚合
   │  └─ util.js                # 路径、JSON 提取、超时等工具
   ├─ mcp/
   │  ├─ server.mjs             # 零依赖 stdio MCP Server（7 个工具）
   │  └─ install.mjs            # CodeBuddy / WorkBuddy 配置与信任安装器
   └─ test/
      ├─ unit.mjs               # 核心单元测试
      ├─ requirements.mjs       # 需求 / PRD 流程测试
      ├─ director.mjs           # 双总监 / 调度 / 验收流程测试
      ├─ mcp-smoke.mjs          # MCP 协议与工具烟测
      ├─ mcp-install.mjs        # MCP 安装器测试（合并、幂等、信任）
      └─ bridge-smoke.mjs       # 需要运行中的 DSH 的桥冒烟测试
```

## 配置参考

一般无需手工设置环境变量。下面都是**实际源码中的名字与默认值**（毫秒）：

| 环境变量 | 默认值 | 作用 |
|---|---:|---|
| `ONETEAM_PROBE_TIMEOUT_MS` | 90000 | 成员连接探测超时 |
| `ONETEAM_REQUIREMENTS_TIMEOUT_MS` | 240000 | 产品经理需求分析超时 |
| `ONETEAM_PLAN_TIMEOUT_MS` | 240000 | 总监拆解计划超时 |
| `ONETEAM_WORK_TIMEOUT_MS` | 900000 | 单张工单执行超时 |
| `ONETEAM_REVIEW_TIMEOUT_MS` | 900000 | 验收默认超时（项目 `reviewTimeoutSec` 优先） |
| `ONETEAM_FINAL_REVIEW_TIMEOUT_MS` | 900000 | 终验默认超时（项目 `reviewTimeoutSec` 优先） |
| `ONETEAM_DIRECTOR_COOLDOWN_MS` | 300000 | 总监失败后的冷却窗口，默认 5 分钟 |
| `ONETEAM_CODEX_MODEL` | `gpt-6.3-astra` | Codex CLI 使用的模型 |
| `ONETEAM_MCP_GRACE_MS` | 1500 | MCP 长耗时工具返回受理回执前等待结果的宽限 |
| `ONETEAM_MCP_DEBUG` | 未设置 | 设为 `1` 时 MCP 调试日志写 stderr |
| `ONETEAM_BRIDGE_FILE` | 自动发现 | 显式指定 bridge.json 路径（MCP 端） |
| `ONETEAM_BRIDGE_URL` + `ONETEAM_BRIDGE_TOKEN` | 未设置 | 绕过文件发现直连桥；可选 `ONETEAM_BRIDGE_ROUTE` |

> 超时类环境变量在启动 DSH 前设置。超时必须在 10,000–7,200,000 ms 内才生效；项目里显式设置的 `reviewTimeoutSec` 优先于验收 / 终验的全局默认。

常用项目设置：

- `taskMaxTurns`：2–120，默认 **40**；建议复杂工单使用 60 或拆小工单。
- `reviewTimeoutSec`：60–3600，默认 **900**；复杂多文件项目建议 **1200**。
- `maxParallel`：同时执行的工单数，建议 1–2。
- `maxRework`：单工单自动返工上限，默认 1。
- `budgetUsd`：可选的已上报花费预算（USD）；已知花费达到上限时项目自动暂停，等待你调高预算或终止；未知成本不计入，非硬上限。

## 开发与测试

本仓库**没有构建步骤**：`plugin/lib/client.js` 直接是 DSH 可加载的 bundle，服务端是原生 ESM（Node ≥ 20）。修改源码后：

```powershell
cd plugin

# 单元测试 + 需求流程 + 双总监流程 + MCP 烟测 + 安装器测试
npm test

# 可选：在 DSH 正在运行且 dsh-oneteam 已加载时，测真实 HTTP 桥
node test/bridge-smoke.mjs

# 语法检查（提交前建议）
node --check lib/index.js
node --check lib/client.js
node --check lib/manager.js
node --check lib/providers.js
node --check mcp/server.mjs
node --check mcp/install.mjs

# 只预览 MCP 安装器会做什么（不改任何文件）
node mcp/install.mjs --dry-run
```

测试使用 Node 内置 `node:test` 与手写断言，不依赖网络或外部 npm 包；`bridge-smoke` 需要真实运行中的 DSH。`test/requirements.mjs`、`test/director.mjs`、`test/mcp-smoke.mjs`、`test/mcp-install.mjs` 分别覆盖 PRD 门禁、总监切换 / 返工 / 终验、MCP 协议、配置合并与 WorkBuddy 信任计算。

欢迎提 Issue 和 PR：

1. Fork 仓库，从 `main` 建一个分支；
2. 改代码 + 加 / 更新测试；
3. 提交前跑 `cd plugin; npm test` 和 `node --check`；
4. 提交 PR，写清楚动机、改动与验证方式。

当前已知方向（非承诺）：

- Linux / macOS 的平台适配与测试；
- 更多 Agent CLI 适配器（例如接入其他支持 JSON 输出的命令行 Agent）；
- 英文 README 与更多截图 / 示例项目；
- 预算与成本估算增强（仍会区分未知值，不伪造）；
- 更好的报告导出与可观测性。

## 许可证

[MIT](LICENSE) © 2026 QIN8

如果 OneTeam 对你有帮助，欢迎点一个 Star ⭐；也欢迎把你用它交付的第一个小项目发到 Issues 里。
