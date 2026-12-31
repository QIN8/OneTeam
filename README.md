<div align="center">

# OneTeam

**在 DeepSeek Harness 的侧边栏里，开一家 AI 软件公司。**

产品经理写 PRD · 总监拆单与验收 · 多 Agent 按能力接单 · 全程可观测

[![Version](https://img.shields.io/badge/version-0.5.0-2dd4bf)](plugin/package.json)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20-339933)](https://nodejs.org/)

[功能特性](#功能特性) · [零基础安装](#零基础安装让-agent-自己来装) · [使用教程](#使用教程) · [MCP](#在-codebuddy--workbuddy-中使用-mcp) · [技术实现](#技术实现) · [源码结构](#源码结构)

</div>

![OneTeam 监管总览](assets/oneteam-dashboard.png)

OneTeam 是一个开源的 **DeepSeek Harness（DSH）多 Agent 协作插件**。它不是一个简单的「把几个模型拉进群聊」的聊天框，而是一套有角色、有门禁、有验收记录的软件交付流程：

> 选择已有项目或新建项目 → 描述需求 → 产品经理写 PRD → 自动确认（默认）→ 总监拆解工单 → 各 Agent 按能力执行 → 独立验收 → 返工 / 重试 → 总监终验 → 项目报告

当前版本 **v0.5.0**：默认 **全自动交付** —— 你只需要选好已有项目文件夹并写需求，PRD 分析完成后不用再手动点确认、拆解、开始、验收、终验，OneTeam 会一路自动推进到项目报告。主要面向 **Windows 10/11 + DeepSeek Harness Desktop**，使用 **MIT** 许可证开放全部源码。

同一套指挥台通过内置的 **MCP Server** 暴露给 **CodeBuddy** 和 **WorkBuddy** —— 你可以在这些工具的对话里直接查询团队、创建项目、推进 OneTeam 的流程。

## 功能特性

| 能力 | 说明 |
|---|---|
| 产品经理 · 需求对接 | 独立的产品经理角色（默认由 DSH 原生子 Agent 承担）把原始需求整理成结构化 PRD（Markdown）。可以查看渲染版、提交反馈生成新版本、确认后交给总监。未确认 / 已过期 / 正在分析的 PRD 不能开工。 |
| 全自动交付（v0.5.0） | **默认开启**。你只负责选项目并描述需求；PRD 生成后自动确认、总监自动拆单、调度器自动派单与逐单验收、通过后自动终验归档。只有模型报错、预算耗尽、返工/轮次超限等才停下等处理；也可在项目设置关闭自动、改回逐阶段手动确认。 |
| 已有项目直接导入 | 不用再从空白项目表单开始：在「项目工单 → 导入已有项目」选一个硬盘上已有的项目文件夹，写一句“要在这个项目里做什么”，OneTeam 就以文件夹名关联它并直接启动全自动交付（PRD 分析 → 自动确认 → 自动拆解 → 自动执行验收 → 自动终验）。**不复制、不搬移原文件夹，也不覆盖已有源码或文档**；同一个文件夹不会重复接入。 |
| 多角色团队 | 默认内置 5 个成员：DeepSeek 产品经理、Codex（第一总监）、DeepSeek Harness（备用总监 + 后端算法主力）、CodeBuddy（前端全栈）、豆包（视觉与文档）。名称、头衔、部门、专长、工作准则都可以在「团队身份」里修改并持久化。 |
| 每个 Agent 模型自选 | 每个成员独立选择模型：团队身份卡片显示当前模型，点「编辑身份 / 模型」从该引擎实际报告的模型目录里选择并保存；也支持恢复自动、连通测试与 MCP 远程修改。第一总监 Codex 默认使用 **gpt-6.3-astra**。 |
| 双总监池 | 第一总监优先负责拆解、逐单验收、终验；它离线、超时、验收失败或冷却时，备用总监自动接管。发生切换会记录事件，不会静默失败。 |
| 复杂任务攻坚 | 总监可以把复杂任务标为 `complex` 亲自下场（`directorMode: 'engaged'`），并优先由另一位总监独立验收，避免自己写自己批。 |
| 工单调度 | 项目拆解为工单后，你可以修改、补充、删除工单；按并行度自动派发。每个工单支持独立验收、自动返工、失败重试、暂停 / 恢复 / 终止。 |
| 独立验收与终验 | 每张工单都要有验收意见（分数、结论、问题、必改项）。返工次数受项目设置限制；全部处理完后由总监对照 PRD 终验并生成报告。 |
| 监管总览 | 实时看到每个成员的待命 / 工作中状态、当前任务、负载、已验收工单数、花费；跨 Agent 的事件流、当前工单看板，点击成员可查看完整调用明细。 |
| 花费与 Token 明细 | 每次运行的耗时、阶段、状态、输入 / 输出 / 缓存 token、已上报费用都留痕。**CLI 没上报的 token 或费用显示「待采集 / 未上报」，不估算、不当成 0 虚报。** |
| 原生侧边栏入口 | 插件加载后出现在 DSH 左侧栏「插件」下方，点一下就能在对话主区域打开 OneTeam 指挥台（不是弹窗遮罩）。输入框里的 `OneTeam` 快捷按钮也会跳转到这个页面。 |
| MCP 控制面 | 随插件分发的零依赖 stdio MCP Server，把 7 类 OneTeam 工具提供给 CodeBuddy / WorkBuddy。与 DSH 面板读写同一份状态，不复制数据。 |

### 默认团队

| 成员 | 默认引擎 | 默认角色 | 默认模型 |
|---|---|---|---|
| DeepSeek 产品经理（`pm`） | DSH 原生子 Agent | 需求分析、撰写 PRD；不接普通工单、不能当总监 | 自动（继承父会话路由） |
| Codex · GPT-6.3（`codex`） | Codex CLI | 第一总监（`directorRank=1`）：拆解、验收、终验、攻坚复杂任务 | `gpt-6.3-astra` |
| DeepSeek Harness（`dsh`） | DSH 原生子 Agent | 备用总监（`directorRank=2`）+ 后端 / 算法 / 测试主力 | 自动（继承父会话路由） |
| CodeBuddy（`codebuddy`） | CodeBuddy CLI | 前端工程师 · 全栈开发 | 自动（CLI 默认） |
| 豆包（`doubao`） | 豆包 CLI | 视觉与文档设计 | 自动（CLI 默认） |

这些默认值只是起点：可以在「团队身份」里改名、换人设、调整总监顺序；没有安装或登录的成员直接停用即可。**至少保留一名启用总监** 是强制校验。

### 给每个 Agent 自选模型

每个成员独立保存自己的模型。`model` 是具体模型 id，空字符串表示「自动」：Codex 自动时回落到 `ONETEAM_CODEX_MODEL`（默认 `gpt-6.3-astra`）；CodeBuddy / 豆包自动时不传 `--model`，使用各自 CLI 的默认模型；DSH 成员自动时继承父会话当前路由。DSH 的模型是 **provider + model** 二元组，所以 `pm` / `dsh` 还单独保存 `llmProvider`。

![每个 Agent 的模型自选弹层](assets/oneteam-models.png)

1. 打开左侧栏 **OneTeam → 团队身份**；每张成员卡片会显示 `模型：gpt-6.3-astra`、`模型：自动` 等当前状态。
2. 点该成员的 **编辑身份 / 模型**，在「模型选择」里选一个该引擎真实报告的模型（或「自动」），然后 **保存配置**。只影响当前成员后续的需求分析 / 规划 / 执行 / 验收调用，不会改其他 Agent，也不会改 DSH 全局模型设置。
3. 切换模型后建议点一次该成员的 **连接测试**（或 MCP `oneteam_agents {action:"probe", agentId:"..."}`）验证登录、额度和参数。连通探针会真实调用一次模型，会消耗少量 Token。

模型目录来自引擎自身，不是统一写死的清单：

| 成员 / 引擎 | 目录来源 | 本机实测（2026-12-31） |
|---|---|---|
| `pm`、`dsh`（DSH 原生） | 调用宿主 `llm.listProviders()`，再对每个 provider 调 `llm.listModels(provider)`；选项带 provider | 12 个 provider / model 路由；默认 `deepseek-account/deepseek-flash` |
| `codex`（Codex CLI） | 读 `<home>/.codex/config.toml` 的 `model_catalog_json`（相对路径相对于配置文件解析），读取其中的 `slug` / `id`、显示名、描述与推理档位；目录缺失时回退到配置的 `model` 或 `gpt-6.3-astra` | 5 个模型，含 `gpt-6.2-astra`、`gpt-6.3-astra` |
| `codebuddy`（CodeBuddy CLI） | 运行 `codebuddy --help`，解析 `Currently supported: (...)`；解析失败时用 v2.192.0 实测的兜底清单并显示 warning | 20 个模型 |
| `doubao`（豆包 CLI） | 运行 `doubao model list --json`，读取返回的模型列表 | 20 个模型 |

目录按引擎缓存 60 秒；失败 / 部分成功（带 `warning`）的结果不缓存，修好 CLI 或配置后再打开就会重新读取。保存时会实时校验：

- 目录完整可用时，`model` 必须在当前引擎目录中（DSH 还要求 `provider + model` 同时匹配），否则返回 `MODEL_UNSUPPORTED`；DSH 缺 `llmProvider` 返回 `MODEL_PROVIDER_REQUIRED`。
- 目录读取失败只能说明当前拿不到完整清单：界面仍允许保存并显示 warning，不会因为某个 CLI 临时没启动就锁死配置。
- 非法模型 id 返回 `INVALID_MODEL`；空 `model` 清回自动。普通任务由各自 Agent 执行；模型选择不改变双总监路由、验收与门禁规则。

实测探针（只代表当次）：`codex/gpt-6.3-astra`、`codebuddy/hy4std`、`doubao/seed-lite-7b`、`dsh/deepseek-account+deepseek-v4-pro` 均返回 OK。CodeBuddy 的 `deepseek-v4.1-flash` 虽然在目录中，实测被上游返回 429 频率限制；因此 **目录列的是 CLI 声明支持的模型，不保证账号当下有额度**，以连接测试为准。

MCP 侧也可以查看和修改（详见 [MCP 章节](#在-codebuddy--workbuddy-中使用-mcp)）：

```text
oneteam_agents {action:"models", agentId:"codex"}
oneteam_agents {action:"update", agentId:"codex", model:"gpt-6.3-astra"}
oneteam_agents {action:"update", agentId:"codex", model:""}
oneteam_agents {action:"update", agentId:"dsh", model:"deepseek-v4-pro", llmProvider:"deepseek-account"}
oneteam_agents {action:"probe", agentId:"codex"}
```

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
3. 想换名字、职责、专长、人设或模型：点 **编辑身份 / 模型** 修改并保存；模型下拉来自该引擎的真实目录，选「自动」恢复默认。想换第一总监：打开成员的「总监」开关并调整顺序；产品经理不能被设为总监。
4. 身份与模型修改只影响后续任务，不会动已完成项目的历史记录；已在运行的任务不会中途换模型。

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
| 全自动交付（`autoRun`） | **默认勾选**。需求分析完成后自动确认 PRD、自动拆单、自动派单、逐单验收并自动终验归档；取消勾选则恢复逐阶段手动确认模式 | 新手保持勾选；只想做需求分析或想逐段审阅时取消 |

> ⚠️ 工作目录中的所有文件都可能被 Agent 读取或修改。请只把有权限、可回滚的目录交给它；建议先 `git init` / 做一次提交。

### 3.1 已有项目：选文件夹、说需求，不用重新创建（v0.4.0）

如果代码 / 文档项目已经在硬盘里，不需要再填项目名、客户、工作目录等初始化表单：

![导入已有项目：选文件夹，说需求](assets/oneteam-import.png)

1. 打开 **项目工单 → 导入已有项目**（空列表页和工具栏都有入口）。
2. 点 **选择文件夹…**，在系统文件夹选择框里选中已有项目；没有桌面环境或脚本调用时，也可以直接把绝对路径粘贴到输入框。文件夹名会自动作为项目名，需要的话可以改。
3. 在 **「这次想在这个项目里做什么？」** 写清需求。下方 **全自动交付（推荐）** 默认勾选；点 **导入并自动推进交付**。
4. OneTeam 会直接关联原文件夹（不复制、不移动、不改已有文件），并立即让产品经理为这次需求生成 PRD。之后 **默认全自动**：分析完成自动确认 PRD → 自动拆单 → 自动派单执行 → 逐单验收 → 终验归档，**不用再手动点确认、拆解、开始执行或提交终验**。想逐阶段检查，就在导入前取消勾选，或导入后到「项目设置」关闭。

- 空文件夹、不存在的路径和非绝对路径会被拒绝；同一个文件夹（含 `..`、尾斜杠、Windows 大小写变体）不能重复接入。
- 原目录中只有 Agent 后续任务自己写入的产物会改变；PRD 若遇到已有的 `docs/oneteam-prd.md` 且不是 OneTeam 生成的文件，会另存为 `docs/oneteam-prd-<projectId>.md`，不覆盖你的原文件。
- 导入记录带 `imported: true` / `importedAt`，默认执行参数仍可在项目设置里修改。导入本身不调用模型、不消耗 Token；点「导入并自动推进交付」（手动模式下按钮为「导入并生成 PRD」）后才会触发生成 PRD 的产品经理调用。
- 在 CodeBuddy / WorkBuddy 里也能一步导入：`oneteam_project {action:"import", cwd:"D:\\code\\my-app", goal:"给已有项目加订单导出"}`，再调 `oneteam_requirements {action:"analyze", projectId:"<返回的 id>"}`。不传 `autoRun:false` 时，分析完成后会自动确认并推进到终验。

### 4. 全自动交付（v0.5.0 默认）：选项目、说需求，然后等交付

默认每个项目都带 `autoRun: true`。推荐用法只有两步：

1. **已有项目**：点「导入已有项目」→ 选文件夹 → 写需求 → 确认。**新建项目**：填好项目表单（全自动交付默认勾选）保存，产品经理会自动开始分析需求。你不需要另点「开始执行」。
2. 看进度即可。OneTeam 在后台自动串起这些阶段，并在事件流逐步记录：

```
产品经理分析并产出 PRD
   → 策略自动确认 PRD（confirmedBy:"auto"，事件「全自动推进：已自动确认 PRD」）
   → 总监自动拆单（首拆 Codex 优先，失败切 DeepSeek）
   → 调度器自动派单、执行、独立总监验收、必要时返工 / 重试
   → 全部通过后自动终验、写 report.md、项目 completed
```

- **PRD 自动确认仍走同一套版本门禁**：只有 `status:done`、数据齐全、未过期的最新版本才会被自动确认；策略只是替客户点了确认，不会跳过版本校验。
- **不会无限重跑**：某个模型的调用真实失败（离线 / 超时 / 输出不合法 / 429）会停止并保留错误与工单，等你在「团队身份」修模型或连通性后重试；预算达到 `budgetUsd` 会暂停；返工超过 `maxRework`、轮次超过 `taskMaxTurns`、验收超时等按原规则标记失败或阻塞；失败/暂停/终止/已完成的项目不会被自动重启。
- **旧项目直接续跑**：升级到 v0.5.0 后，旧状态文件里没有 `autoRun` 字段的项目按默认开启处理。重新加载插件时：
  - `draft` 项目：已有确认 PRD 就自动确认/拆单/启动；已经有工单的自动开始派发（已完成的工单不会重做）。
  - 上次宿主退出时仍在 `running` 或 `finalizing` 的项目：未完成工单回到待委派（已完成、已验收通过的历史保留），调度器继续未完成部分并自动终验。
  - 需求分析或总监拆解被重启打断的：只对这类中断自动重试一次。
  - 你**显式暂停**或设为手动模式（`autoRun:false`）的项目、已 `cancelled` / `completed` 的项目：不会被自动唤醒，仍按原状态保留。
- **随时接管**：项目卡有「暂停 / 恢复 / 终止」；工单完成后仍可展开看交付物与验收意见。想回到逐阶段手动点，打开「项目设置 → 编辑项目设置」取消 **全自动交付（推荐）**，保存后仅影响尚未推进的步骤。自动模式正常推进时不显示「开始执行」；失败停住时会显示「重试自动拆解」「重试自动终验」或工单卡片的重试入口，修好模型后点对应按钮即可续跑；切回手动后恢复逐阶段按钮。
- **旧的手动模式仍完整保留**：`autoRun:false` 时仍按下面的逐阶段步骤操作。

### 5. 手动模式（可选）：逐阶段确认

如果关闭了全自动交付：

1. 在需求区点 **让产品经理分析需求**，等它完成；阅读 PRD，不认可就写反馈生成 **新版本**，满意后点 **确认 PRD，交给总监拆解**。门禁规则不变：没有已确认 PRD（`PRD_REQUIRED`）、未确认（`PRD_UNCONFIRMED`）、正在分析或 PRD 过期（`PRD_STALE`）都会拒绝拆解和开工。
2. 点 **总监按 PRD 智能拆解**（第一总监优先；不可用时自动落到备用总监），看生成的工单并可手工增删改、调整执行人或复杂任务标记。
3. 点 **开始执行**。调度器按并行度派单：每个工单先由执行成员完成，再由独立总监验收；验收不过会带必改项返工，超过返工次数或仍不过则记为失败。单张失败工单可以重试（上一轮验收意见会一并带回去）。总监执行过的工单优先由另一位总监验收；只有团队里没有独立总监时才在明确标注的情况下自审。
4. 工单全部通过后，手动点 **提交总监终验**。若某个总监离线 / 超时 / 失败，它进入冷却，备用总监接管；事件流里会记录这次切换。

### 6. 终验、报告、复盘

- 自动模式下工单逐单验收通过后会自动 **总监终验**；手动模式可随时点「提交总监终验」。终验对照 PRD 总结完成度、遗漏与结论。
- 在 **验收与报告** 查看逐单验收结果，打开或导出 Markdown 报告（同时保存在项目数据目录中）。
- 在 **监管总览** 点任意 Agent 卡片或花费数字，可以查看每次阶段运行的耗时、状态、输出预览、usage 与费用来源。未知值显示「待采集 / 未上报」。

### 常见问题

| 现象 | 排查 |
|---|---|
| 侧边栏没有 OneTeam | 确认插件 `dsh-oneteam` 已安装并启用；完全退出并重启 DSH；确保 DSH 版本带有 `main` 与 `sidebar.panellist` 布局插槽（本版本在 DSH Desktop 实测） |
| 某个成员离线 | 在「团队身份 → 连接测试」看原因：CLI 没装、没登录或超时。装好 / 登录后重试；不用的成员直接停用 |
| 模型下拉为空或显示 warning | 该引擎暂时读不到目录：确认对应 CLI 已安装且能在终端运行 `--help`；DSH 成员需宿主 `llm` 服务可用；Codex 检查 `.codex/config.toml` 的 `model_catalog_json` 路径。修复后重新打开弹层即可，失败结果不被缓存 |
| 保存模型报 `MODEL_UNSUPPORTED` / `MODEL_PROVIDER_REQUIRED` | 模型不在该引擎当前目录里：重新打开下拉选择；DSH 成员要选带 provider 的条目，同时传入 `llmProvider` |
| 模型能选中但连接测试失败 | 目录只代表 CLI 声明支持，不代表账号有权限或有额度。看连接测试的真实错误（例如 429 频率限制、未登录）；换一个模型或等额度恢复 |
| 工单卡住或轮次用尽 | 任务默认最多 40 轮；把 `taskMaxTurns` 调到 60，或把需求拆成更小工单后重试 |
| 验收超时 | 复杂多文件项目把 `reviewTimeoutSec` 调到 1200；也可设置环境变量调整全局默认超时（见下表） |
| 花费显示「待采集」 | 该 Agent CLI 没返回费用（例如 Codex 只返回 token 用量）。OneTeam 不估算、不伪造 |
| 全自动交付停住了 | 看项目顶部状态与事件流：模型失败 / 离线 / 429、预算达到上限、返工或轮次超限、需求为空/拆解失败时会停下等处理。修好对应模型或参数后，点「重试全自动交付」或重试失败工单；也可在「项目设置」关闭全自动交付改为手动推进 |
| 想恢复以前的逐阶段确认 | 「项目设置 → 编辑项目设置」取消「全自动交付（推荐）」并保存；已有项目也可通过 MCP `updateProject { autoRun:false }` 关闭 |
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
| `oneteam_agents` | `list` / `models`（查某个成员所在引擎的真实模型目录）/ `update`（name、title、department、expertise、persona、enabled、isDirector、**model、llmProvider**）/ `probe`（长耗时）/ `reset` |
| `oneteam_project` | `list` / `get`（`detail:"full"` 带 PRD、交付物、验收与报告正文）/ `create` / **`import`（`cwd` 已有文件夹 + `goal` 需求）** / `update` / `delete` / `activate` / `report` |
| `oneteam_requirements` | `analyze`（长耗时，可带 `feedback` 出新版本）/ `confirm`（可带 `version` 校验）/ `cancel` |
| `oneteam_plan` | 让总监基于已确认的 PRD 拆解计划与工单（长耗时） |
| `oneteam_tasks` | `list` / `add` / `update` / `delete` / `retry` |
| `oneteam_control` | `start` / `pause` / `resume` / `cancel` / `final_review` |

使用提示：

- 省略 `projectId` 时作用于当前激活项目。
- `analyze`、`plan`、`probe` 是长耗时操作：工具会先返回「已受理 + 操作 id」，**不要重复提交**；随后用 `oneteam_status` 或 `oneteam_project {action:"get"}` 轮询结果。
- 典型流程：`oneteam_status` → `oneteam_project {action:"create"}`（新建）**或 `{action:"import", cwd, goal}`（已有文件夹直接接入）** → `oneteam_requirements {action:"analyze"}` → 轮询 → `confirm` → `oneteam_plan` → 轮询 → `oneteam_control {action:"start"}` → 持续轮询 → `oneteam_project {action:"report"}`。
- 模型管理：`oneteam_agents {action:"models", agentId:"codex"}` 查看目录 → `oneteam_agents {action:"update", agentId:"codex", model:"gpt-6.3-astra"}` 保存 → 可再 `oneteam_agents {action:"probe", agentId:"codex"}` 验证。DSH 成员必须同时给 `llmProvider`（如 `{action:"update", agentId:"dsh", model:"deepseek-v4-pro", llmProvider:"deepseek-account"}`）；`model:""` 恢复自动。`models` 只是读目录，`probe` 是唯一会实际调用模型并消耗 Token 的动作。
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
│    ├─ 注册精确路由 /dsh-oneteam/api；有效 x-oneteam-token 放行，其余交给宿主鉴权 │
│    └─ 写 bridge.json（随机 token），供 MCP 侧发现                              │
│                                  ▼                                            │
│  OneTeamManager（manager.js）—— 流程状态机 / 门禁 / 调度 / 验收 / 报告          │
│    ├─ ProviderHub（providers.js）── DSH 子 Agent、Codex、CodeBuddy、豆包 CLI + 模型目录 │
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

### 2. HTTP API、宿主准入与桥凭证

- `lib/index.js` 导出 `dispatch(mgr, input)`，按 `action` 分发（节选）：

  - 状态 / 团队：`state`、`ping`、`saveAgent`、`resetAgents`、`probeAgent`、`listAgentModels`
  - 项目：`createProject`、`importProject`、`pickProjectFolder`、`updateProject`、`deleteProject`、`setActiveProject`
  - 需求：`analyzeRequirements`、`cancelRequirements`、`confirmRequirements`
  - 执行：`planProject`、`addTask`、`updateTask`、`deleteTask`、`startProject`、`pauseProject`、`resumeProject`、`cancelProject`、`retryTask`、`finalReviewProject`、`getReport`

- 成功响应 `{ ok: true, ...result, state: mgr.snapshot() }`；业务错误以 HTTP 200 `{ ok: false, error: { code, message } }` 返回，便于客户端显示具体门禁原因。
- 路由注册为精确匹配 `/dsh-oneteam/api`，`auth: (request) => bridgeTokenMatches(request?.headers, bridgeToken) ? 'anonymous' : 'required'`：只有携带本次插件实例正确 `x-oneteam-token` 的请求（MCP 等本机控制端）直接进入 handler，其它请求一律交给 DSH Host 原生的 `required` 准入层处理 Host / Origin / 会话鉴权。token 的比较使用 `crypto.timingSafeEqual`。
- **v0.3.0 修复真机「连接中断 / cross-origin request refused」**：DSH Desktop 的 Electron 页面以 `dsh-app://` 加载，经宿主网关转发到本机 Host 时 `Origin` 已被剥掉，旧版在 handler 里再要求 `Origin.host === Host` 会把它误判为跨源并返回 `403 CROSS_ORIGIN`。现在插件不再重复做应用层同源比较，由 Host 的 `required` 策略负责来源准入；插件只信任 Host 已放行且有桥 token 的请求。本地直连、MCP 与 DSH Desktop 都走这一条路由。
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
- `state.json` 保存团队身份、项目、工单、事件、运行摘要、当前激活项目等；`snapshot()` 为每个 Agent 附加运行时字段：`available / availabilityDetail / status (offline|working|idle) / currentTasks / runs / completedRuns / completedTasks / costUsd / knownCostRuns / unknownCostRuns / inputTokens / outputTokens / cacheReadTokens / coolingDown / cooldownUntil / lastFailure`。每个 Agent 持久化 `model`（模型 id，空字符串为「自动」），DSH 成员另有 `llmProvider`；旧版 `state.json` 没有模型字段时，加载迁移用 `constants.js` 的默认成员补齐（`codex` 为 `gpt-6.3-astra`，其余为自动），不会因为升级把已知能用的模型改坏。
- 每个项目在 `projects/<projectId>/` 下有 `requirements.md`（PRD Markdown）、`report.md`（终验报告）和 `runs/<runId>.json`（完整运行记录、输出原文与 usage）。PRD 也会写到工作目录的 `docs/oneteam-prd.md`；若该位置已有非 OneTeam 文件，则改写 `docs/oneteam-prd-<projectId>.md` 以免覆盖。
- **已有项目导入（v0.4.0）**：`importProject({ cwd, goal, name? })` 只接受已存在的绝对目录，要求目录非空且 `goal` 非空；不调用 `mkdir`、不复制、不移动文件。校验后以 `path.basename(cwd)`（或传入的 `name`）为项目名创建 `draft` 项目记录，标记 `imported: true`、`importedAt`，并检查同一真实路径是否已关联项目（Windows 下大小写不敏感）。`pickProjectFolder` 在 Windows 通过 PowerShell `-STA` 的 WinForms `FolderBrowserDialog` 取目录，也提供手动输入绝对路径的兜底。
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
| `pm`、备用总监 / 后端 `dsh` | 通过宿主 DSH 的 `subagents.startActivation` 原生启动子 Agent（独立身份、独立上下文与子会话），以 caller delivery 返回；选中模型时传 `agentOptions: {provider: llmProvider, model}`，自动时继承父会话路由 | 记录阶段输出；尝试从子会话终端 usage 或宿主 cost-meter 账本回填；账本没有条目时显示「待采集」 |
| `codex` | `codex exec --json --skip-git-repo-check --ephemeral -m <agent.model \|\| ONETEAM_CODEX_MODEL \|\| gpt-6.3-astra>`；非 probe 阶段再加 `--dangerously-bypass-approvals-and-sandbox` | 解析 JSONL 事件与 usage（input/output/cached）；CLI 不返回费用 → `costKnown:false`、花费「待采集」，不估算 |
| `codebuddy` | `codebuddy -p - --output-format json ...`（非 probe 带放权 / 跳过确认参数）；`agent.model` 非空时追加 `--model <id>`，自动不传 | 解析 JSON 结果、usage 与 `total_cost_usd` |
| `doubao` | `doubao -p - --output-format json --permission-mode always_allow`（probe 用 `ask_always`）；`agent.model` 非空时追加 `--model <id>`，自动不传 | 解析 JSON 结果；未返回费用则显示「未上报」 |

- 外部 CLI 的输出可能很大，Provider 有输出上限；超时 / 中止有明确错误码（如 `TIMEOUT` / `ABORTED`），stderr 尾部会进入错误信息，方便排查。
- 没有安装或登录的 CLI 探针失败会给出真实原因；团队页可将该成员停用。
- Codex 第一总监默认 `gpt-6.3-astra`；`ONETEAM_CODEX_MODEL` 只在 `codex` 成员自己的 `model` 为空（自动）时作为兜底。三个外部 CLI 的运行参数、`meta.model` 与探针使用同一个 `chosen.model`，所以界面显示、实际调用与运行记录一致。

#### 模型目录发现、缓存与校验（v0.3.0）

- 数据结构与接口：`ProviderHub.listModels(agent)` 返回 `{models, defaultModel, defaultProvider?, source, warning?}`。`models` 的条目至少包含 `id`、`name`，可选 `provider`、`description`、`efforts`、`isDefault`。`OneTeamManager.listAgentModels(agentId)` 对外暴露它；`updateAgent` 在写入前做实时校验，`saveAgent` HTTP action 接受 `model` 与 `llmProvider`。列表按 provider 缓存 60 秒（`MODEL_CACHE_TTL_MS = 60_000`）；失败或带 `warning` 的部分结果不缓存。
- `dsh` / `pm`：从宿主 `ctx.get('llm')` 取服务，`await llm.listProviders()` 后对每个 provider `await llm.listModels(provider)`。条目的 `id` 是模型 id、`provider` 是 provider id；默认值取父会话当前路由。选项的唯一键是 `provider + '/' + model`。校验要求 `provider + model` 同时命中；只传 `model` 时若全目录恰好一个 provider 有它则自动补齐 `llmProvider`，否则返回 `MODEL_PROVIDER_REQUIRED`。
- `codex`：`_listCodexModels` 读取 `homeDir()/.codex/config.toml` 的 `model` 与 `model_catalog_json`（相对路径相对配置文件目录解析），解析目录里的 `slug`/`id`、`display_name`、`description` 和 `supported_reasoning_levels[].effort`；`source` 为目录文件路径。没有目录时把配置的 `model`（或 `gpt-6.3-astra`）作为唯一条目并附 `warning`。不启动 Codex 子进程即可列出（本机目录 5 个模型）。
- `codebuddy`：`_listCodebuddyModels` 执行 `codebuddy --help`（20 秒超时），用 `/Currently supported:\s*\(([^)]+)\)/` 解析逗号分隔清单；启动失败或解析不到时回退到 v2.192.0 实测的 `CODEBUDDY_FALLBACK_MODELS`（20 个）并附 `warning`，`source` 标明是 CLI 还是 fallback。
- `doubao`：`_listDoubaoModels` 执行 `doubao model list --json`（30 秒超时），兼容 `result.models` / `models` 包装，读取 `id|model|value`、名称、描述、推理档位与默认标记；失败返回 `warning` 与空列表。
- 模型 id 形状校验：`^[A-Za-z0-9][A-Za-z0-9._:@+\/-]{0,199}$`；`llmProvider` 最长 100 且用同一正则，不合法统一返回 `INVALID_MODEL`。目录完整可用时保存不在目录里的模型返回 `MODEL_UNSUPPORTED`；目录不完整（有 `warning`）时允许保存并让用户看到提示，避免临时离线锁死配置。空 `model` 总是允许，表示恢复自动，同时清空 `llmProvider`。
- 路由与隔离：每个 `agent.model`/`agent.llmProvider` 是成员级配置，Manager 只读当前成员的这两项组装参数，不修改 DSH 全局设置，也不改其他成员的模型。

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
│  ├─ oneteam-dashboard.png     # README 展示的监管总览截图
│  ├─ oneteam-models.png        # 每个 Agent 的模型自选弹层截图
│  └─ oneteam-import.png        # 已有项目导入弹层截图（v0.4.0）
├─ .gitignore
└─ plugin/                      # npm 包 dsh-oneteam@0.4.0
   ├─ package.json              # DSH bundle / client 声明、脚本、exports
   ├─ cordis.patch.yml          # 把 dsh-oneteam 插入 DSH 配置树
   ├─ README.md                 # 插件包说明
   ├─ lib/
   │  ├─ index.js               # DSH 插件入口：路由、鉴权、bridge.json、dispatch
   │  ├─ client.js              # 浏览器端：DSH 模块加载器 bundle + React UI
   │  ├─ manager.js             # OneTeamManager：需求门禁、规划、调度、验收、终验
   │  ├─ folder-picker.js        # 系统原生文件夹选择框（Windows WinForms / macOS osascript）
   │  ├─ providers.js           # ProviderHub：四类引擎 + 实时模型目录发现、缓存、探测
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
      ├─ models.mjs             # 模型默认值 / 迁移 / 目录 / 校验 / 缓存 / 探针测试
      ├─ models-live.mjs        # 真实 DSH 桥上的只读模型目录校验（--probe 可选）
      ├─ requirements.mjs       # 需求 / PRD 流程测试
      ├─ director.mjs           # 双总监 / 调度 / 验收流程测试
      ├─ import-folder.mjs      # 已有项目导入 / 重复校验 / 中文目录 / 不覆盖原文件 / PRD 分析测试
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
| `ONETEAM_CODEX_MODEL` | `gpt-6.3-astra` | 仅当 `codex` 成员自己的 `model` 为空（自动）时的 Codex CLI 兜底模型；成员卡片选择的模型优先 |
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

# 单元测试 + 模型目录测试 + 需求流程 + 双总监流程 + 已有项目导入 + MCP 烟测 + 安装器测试
npm test

# 可选：在 DSH 正在运行且 dsh-oneteam 已加载时，测真实 HTTP 桥
node test/bridge-smoke.mjs

# 真实 DSH 桥上的模型目录联调：默认只读，不调用模型、不耗 Token
npm run test:live:models
# 可选：额外跑一次真实探针（会实际调用模型并消耗少量 Token），也可只测一个成员
node test/models-live.mjs --probe codex

# 语法检查（提交前建议）
node --check lib/index.js
node --check lib/client.js
node --check lib/manager.js
node --check lib/providers.js
node --check lib/folder-picker.js
node --check mcp/server.mjs
node --check mcp/install.mjs

# 只预览 MCP 安装器会做什么（不改任何文件）
node mcp/install.mjs --dry-run
```

测试使用 Node 内置 `node:test` 与手写断言，不依赖网络或外部 npm 包；`bridge-smoke` 与 `models-live` 需要真实运行中的 DSH（`models-live` 默认不调用模型，只有加 `--probe` 才消耗 Token）。`test/models.mjs` 用假的 ProviderHub / 子进程覆盖模型默认值、旧状态迁移、目录解析、缓存、校验、更新与探针；`test/import-folder.mjs` 覆盖已有目录导入、重复路径 / 空目录 / 非法目标拒绝、中文目录名、已有文件不被修改以及导入后 PRD 分析落盘；`test/requirements.mjs`、`test/director.mjs`、`test/mcp-smoke.mjs`、`test/mcp-install.mjs` 分别覆盖 PRD 门禁、总监切换 / 返工 / 终验、MCP 协议、配置合并与 WorkBuddy 信任计算。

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
