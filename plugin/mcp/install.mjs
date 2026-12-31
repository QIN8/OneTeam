#!/usr/bin/env node
// OneTeam MCP installer — registers this plugin's stdio MCP server (`mcp/server.mjs`)
// in the user-level MCP configuration of CodeBuddy and/or WorkBuddy.
//
// Usage:
//   node mcp/install.mjs                       # install for both CodeBuddy + WorkBuddy
//   node mcp/install.mjs --target codebuddy    # only CodeBuddy
//   node mcp/install.mjs --target workbuddy    # only WorkBuddy
//   node mcp/install.mjs --dry-run             # show what would change
//   node mcp/install.mjs --uninstall           # remove from both
//   node mcp/install.mjs --json                # machine-readable result
//
// Zero dependencies. Only touches the `oneteam` entry; all other servers are preserved.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER_PATH = path.join(HERE, 'server.mjs')
const SERVER_NAME = 'oneteam'
const TARGETS = ['codebuddy', 'workbuddy']
const LABELS = { codebuddy: 'CodeBuddy', workbuddy: 'WorkBuddy' }

const HELP = `OneTeam MCP 安装器 —— 把 OneTeam 工具接入 CodeBuddy / WorkBuddy

用法:
  node mcp/install.mjs [选项]

选项:
  --target <name>      codebuddy | workbuddy | both（默认 both）
  --dry-run            只展示将要做出的改动，不写文件
  --uninstall          从所选客户端中移除 oneteam 条目（保留其它 MCP 服务器）
  --no-workbuddy-trust 不预先写入 WorkBuddy 的 MCP 信任记录（默认会写；
                       写完后 WorkBuddy 无需再点「信任」）
  --json               以 JSON 输出结果
  -h, --help           显示帮助

配置位置:
  CodeBuddy  %USERPROFILE%\\.codebuddy\\mcp.json   （可用 CODEBUDDY_CONFIG_DIR 覆盖目录）
  WorkBuddy  %USERPROFILE%\\.workbuddy\\mcp.json    （可用 WORKBUDDY_CONFIG_DIR 覆盖目录）
             %USERPROFILE%\\.workbuddy\\mcp-approvals.json（MCP 信任记录）

安装后:
  - CodeBuddy:  新开会话即可，或运行 \`codebuddy mcp list\` 确认出现 oneteam。
  - WorkBuddy:  在 MCP 设置里刷新/重启 WorkBuddy 后即可看到 oneteam（已信任）。
  - 需要 DeepSeek Harness 正在运行并已加载 dsh-oneteam 插件（桥接凭证由插件生成）。
  - 自定义 DSH_HOME 时，安装器会把实际 bridge.json 的路径写进 oneteam 的 env
    （ONETEAM_BRIDGE_FILE），保证两个客户端都能找到它。
`

function parseArgs(argv) {
  const opts = { target: 'both', dryRun: false, uninstall: false, json: false, trustWorkbuddy: true, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--uninstall') opts.uninstall = true
    else if (arg === '--json') opts.json = true
    else if (arg === '--no-workbuddy-trust') opts.trustWorkbuddy = false
    else if (arg === '--target' || arg.startsWith('--target=')) {
      let value
      if (arg.includes('=')) value = arg.slice(arg.indexOf('=') + 1)
      else value = argv[++i]
      if (!value) throw new Error('--target 需要一个值：codebuddy | workbuddy | both')
      opts.target = String(value).toLowerCase()
    } else if (arg.startsWith('-')) {
      throw new Error(`未知选项：${arg}`)
    } else {
      throw new Error(`无法识别的参数：${arg}`)
    }
  }
  if (!['both', ...TARGETS].includes(opts.target)) throw new Error(`--target 只能是 codebuddy | workbuddy | both，收到：${opts.target}`)
  return opts
}

function configDirFor(target) {
  if (target === 'codebuddy') {
    const dir = process.env.CODEBUDDY_CONFIG_DIR && process.env.CODEBUDDY_CONFIG_DIR.trim()
    return path.resolve(dir || path.join(os.homedir(), '.codebuddy'))
  }
  const dir = process.env.WORKBUDDY_CONFIG_DIR && process.env.WORKBUDDY_CONFIG_DIR.trim()
  return path.resolve(dir || path.join(os.homedir(), '.workbuddy'))
}

function readJsonFile(filePath, kind) {
  let text
  try {
    text = fs.readFileSync(filePath, 'utf8')
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return { missing: true }
    throw new Error(`${kind} 读取失败：${filePath}（${err.message}）`)
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  try {
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('顶层不是 JSON 对象')
    return { missing: false, data }
  } catch (err) {
    throw new Error(`${kind} 不是合法 JSON，未做任何修改：${filePath}（${err.message}）`)
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.oneteam-${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
    fs.renameSync(tmp, filePath)
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
  }
}

function bridgeCandidates() {
  if (process.env.ONETEAM_BRIDGE_FILE) return { candidates: [path.resolve(process.env.ONETEAM_BRIDGE_FILE)], canonical: null }
  const candidates = []
  const add = (p) => {
    if (p && !candidates.some((x) => x.toLowerCase() === path.resolve(p).toLowerCase())) candidates.push(path.resolve(p))
  }
  const home = os.homedir()
  const profile = process.env.USERPROFILE || home
  const dshHome = process.env.DSH_HOME
  if (dshHome) {
    add(path.join(dshHome, '.dsh', 'oneteam', 'bridge.json'))
    add(path.join(dshHome, 'oneteam', 'bridge.json'))
  }
  add(path.join(profile, '.dsh', 'oneteam', 'bridge.json'))
  add(path.join(home, '.dsh', 'oneteam', 'bridge.json'))
  return { candidates, canonical: path.join(profile, '.dsh', 'oneteam', 'bridge.json') }
}

function findExistingBridge() {
  const { candidates, canonical } = bridgeCandidates()
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return { file: candidate, canonical } } catch { /* ignore */ }
  }
  return { file: null, canonical }
}

function buildEntry() {
  const entry = { type: 'stdio', command: process.execPath, args: [SERVER_PATH] }
  // If the running DSH profile lives outside %USERPROFILE%\.dsh, pin the actual
  // bridge file into the entry's env — WorkBuddy's GUI process won't inherit DSH_HOME.
  const { file, canonical } = findExistingBridge()
  if (file && canonical && file.toLowerCase() !== canonical.toLowerCase()) entry.env = { ONETEAM_BRIDGE_FILE: file }
  return entry
}

// Must match WorkBuddy desktop's computeTrustConfigHash()/trustMaterial() in its
// UserMcpProvider: sha256 of command|sortedArgsJoinedByComma|sortedEnvKeysByComma[|cwd].
function workbuddyConfigHash(entry) {
  const material = [
    entry.command,
    (entry.args ?? []).map(String).sort().join(','),
    Object.keys(entry.env ?? {}).sort().join(','),
    ...(entry.cwd ? [entry.cwd] : []),
  ].join('|')
  return crypto.createHash('sha256').update(material).digest('hex')
}
function approvalKey(hash) { return `${hash}::${SERVER_NAME}` }

function ensureMcpRoot(data, target) {
  if (data.mcpServers === undefined) data.mcpServers = {}
  if (!data.mcpServers || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)) {
    throw new Error('现有配置里的 mcpServers 不是对象，未做任何修改')
  }
  if (target === 'codebuddy' && data.disabledMcpServers === undefined) data.disabledMcpServers = []
  return data
}

function canonical(value) { return JSON.stringify(value) }
function sameJson(a, b) { return canonical(a) === canonical(b) }

function processTarget(target, opts) {
  const label = LABELS[target]
  const dir = configDirFor(target)
  const configPath = path.join(dir, 'mcp.json')
  const result = { target, label, configPath, status: 'error', message: '', entry: null, approval: null }

  const loaded = readJsonFile(configPath, `${label} 的 mcp.json`)
  const data = loaded.missing ? { mcpServers: {} } : loaded.data
  ensureMcpRoot(data, target)
  if (Array.isArray(data.disabledMcpServers)) data.disabledMcpServers = data.disabledMcpServers.filter((n) => n !== SERVER_NAME)

  if (opts.uninstall) {
    const had = Object.prototype.hasOwnProperty.call(data.mcpServers, SERVER_NAME)
    const entryBefore = had ? data.mcpServers[SERVER_NAME] : null
    if (had) delete data.mcpServers[SERVER_NAME]
    let approvalsPath = null
    let approvalsChanged = false
    let approvalsData = null
    if (target === 'workbuddy') {
      approvalsPath = path.join(dir, 'mcp-approvals.json')
      try {
        const approvalsLoaded = readJsonFile(approvalsPath, 'WorkBuddy 的 mcp-approvals.json')
        if (!approvalsLoaded.missing) {
          approvalsData = approvalsLoaded.data
          for (const key of Object.keys(approvalsData)) {
            if (key.endsWith(`::${SERVER_NAME}`)) { delete approvalsData[key]; approvalsChanged = true }
          }
        }
      } catch (err) {
        result.approval = { path: approvalsPath, status: 'warning', message: err.message }
      }
    }
    if (!had && !approvalsChanged) {
      result.status = 'unchanged'
      result.message = loaded.missing ? '配置文件不存在，无需移除' : '未安装 oneteam，无需移除'
      return result
    }
    if (!opts.dryRun) {
      if (had) writeJsonAtomic(configPath, data)
      if (approvalsChanged) writeJsonAtomic(approvalsPath, approvalsData)
    }
    result.status = opts.dryRun ? 'would-remove' : 'removed'
    result.entry = entryBefore
    result.message = opts.dryRun ? '将移除 oneteam 条目（dry-run）' : '已移除 oneteam 条目'
    if (approvalsChanged) result.approval = { ...(result.approval || {}), path: approvalsPath, status: opts.dryRun ? 'would-update' : 'updated' }
    return result
  }

  const entry = buildEntry()
  const before = data.mcpServers[SERVER_NAME]
  const changed = !sameJson(before, entry)
  data.mcpServers[SERVER_NAME] = entry
  if (!opts.dryRun && (changed || loaded.missing)) writeJsonAtomic(configPath, data)
  result.entry = entry
  result.status = changed ? (opts.dryRun ? 'would-install' : 'installed') : 'unchanged'
  result.message = changed
    ? (opts.dryRun ? `将写入 oneteam 条目（dry-run）` : (before ? '已更新 oneteam 条目' : '已写入 oneteam 条目'))
    : 'oneteam 条目已是最新'

  if (target === 'workbuddy') {
    const approvalsPath = path.join(dir, 'mcp-approvals.json')
    const approval = { path: approvalsPath, key: approvalKey(workbuddyConfigHash(entry)), configHash: workbuddyConfigHash(entry), status: 'skipped' }
    result.approval = approval
    if (opts.trustWorkbuddy) {
      let approvalsLoaded
      try {
        approvalsLoaded = readJsonFile(approvalsPath, 'WorkBuddy 的 mcp-approvals.json')
      } catch (err) {
        // Never overwrite an unreadable trust store — install still succeeds, user can approve in UI.
        approval.status = 'warning'
        approval.message = err.message
        return result
      }
      const approvals = approvalsLoaded.missing ? {} : approvalsLoaded.data
      const existingKeys = Object.keys(approvals).filter((k) => k.endsWith(`::${SERVER_NAME}`))
      let approvalsChanged = false
      for (const key of existingKeys) {
        if (key !== approval.key) { delete approvals[key]; approvalsChanged = true }
      }
      if (!Object.prototype.hasOwnProperty.call(approvals, approval.key)) {
        approvals[approval.key] = Date.now()
        approvalsChanged = true
      }
      if (approvalsChanged) {
        if (!opts.dryRun) {
          fs.mkdirSync(path.dirname(approvalsPath), { recursive: true })
          // Preserve WorkBuddy's compact, newline-free style.
          const tmp = `${approvalsPath}.oneteam-${process.pid}.tmp`
          try {
            fs.writeFileSync(tmp, JSON.stringify(approvals, null, 2), 'utf8')
            fs.renameSync(tmp, approvalsPath)
          } finally {
            try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
          }
        }
        approval.status = opts.dryRun ? 'would-approve' : 'approved'
      } else {
        approval.status = 'approved'
      }
    }
  }
  return result
}

function printHuman(report) {
  const lines = []
  lines.push(`OneTeam MCP 安装器 v1.0.0`)
  lines.push(`MCP 服务器：${SERVER_PATH}`)
  lines.push(`Node：${process.execPath}`)
  lines.push(`模式：${report.dryRun ? 'dry-run（未写入任何文件）' : report.uninstall ? '卸载' : '安装'} · 目标：${report.targets.map((t) => LABELS[t]).join(' + ')}`)
  for (const r of report.results) {
    lines.push('')
    lines.push(`[${r.label}] ${r.configPath}`)
    lines.push(`  → ${r.message}`)
    if (r.entry && !report.uninstall) {
      lines.push(`  → command: ${r.entry.command}`)
      lines.push(`  → args: ${r.entry.args.map((a) => JSON.stringify(a)).join(' ')}`)
      if (r.entry.env) lines.push(`  → env: ${Object.entries(r.entry.env).map(([k, v]) => `${k}=${v}`).join('; ')}`)
    }
    if (r.approval) {
      const a = r.approval
      lines.push(`  → 信任记录：${a.path} · ${a.status}${a.key ? ` · key=${a.key}` : ''}`)
      if (a.message) lines.push(`    ${a.message}`)
    }
  }
  lines.push('')
  lines.push(report.dryRun
    ? 'dry-run 完成：以上改动均未写入。去掉 --dry-run 即可执行。'
    : report.uninstall
      ? '卸载完成。CodeBuddy / WorkBuddy 中其它 MCP 服务器未受影响。'
      : '安装完成。请确认 DeepSeek Harness 正在运行且 dsh-oneteam 已启用；CodeBuddy 新开会话即可用，WorkBuddy 刷新 MCP 设置或重启后可用。')
  process.stdout.write(lines.join('\n') + '\n')
}

function main() {
  let opts
  try { opts = parseArgs(process.argv.slice(2)) } catch (err) {
    process.stderr.write(`参数错误：${err.message}\n\n${HELP}`)
    process.exitCode = 2
    return
  }
  if (opts.help) { process.stdout.write(HELP); return }
  const targets = opts.target === 'both' ? TARGETS : [opts.target]
  const results = []
  let failed = false
  for (const target of targets) {
    try {
      results.push(processTarget(target, opts))
    } catch (err) {
      failed = true
      results.push({ target, label: LABELS[target], status: 'error', message: err.message, entry: null, approval: null })
    }
  }
  const report = { installer: 'oneteam-mcp', version: '1.0.0', dryRun: opts.dryRun, uninstall: opts.uninstall, targets, results }
  if (opts.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  else printHuman(report)
  if (failed) process.exitCode = 1
}

main()
