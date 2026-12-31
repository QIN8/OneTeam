// OneTeam live model catalog test — 对正在运行的 DSH 宿主验证模型目录与（可选）探针。
//
// 用法:
//   npm run test:live:models                 # 只读：逐个 Agent 调 listAgentModels
//   npm run test:live:models -- --probe      # 额外对每个启用的 Agent 发真实连通探针（消耗 Token/额度）
//   npm run test:live:models -- --probe codex --probe codebuddy
//
// 默认不修改任何 Agent 的模型选择。--probe 使用当前已保存的模型，不会临时改配置。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = process.env.DSH_HOME || process.env.USERPROFILE || os.homedir()
const profileHome = process.env.USERPROFILE || os.homedir()
// The desktop app normally launches with no DSH_HOME, so its state lives in
// <USERPROFILE>/.dsh/oneteam. A CLI host started with DSH_HOME may instead put
// it in <DSH_HOME>/.dsh/oneteam; some shells export DSH_HOME already ending in
// `.dsh`, in which case the state directory is <DSH_HOME>/oneteam. Try both
// real layouts and pick the one that actually has bridge.json.
const candidates = [...new Set([
  path.join(home, '.dsh', 'oneteam'),
  path.join(home, 'oneteam'),
  path.join(profileHome, '.dsh', 'oneteam'),
])]
const stateDir = candidates.find((dir) => fs.existsSync(path.join(dir, 'bridge.json')))
if (!stateDir) {
  console.error('bridge.json not found. Tried:\n  ' + candidates.map((d) => path.join(d, 'bridge.json')).join('\n  ') +
    '\nIs the dsh-oneteam plugin loaded? For an isolated CLI preview run this with DSH_HOME pointing at its preview home.')
  process.exit(2)
}
const bridgeFile = path.join(stateDir, 'bridge.json')
const bridge = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'))
const endpoint = bridge.url.replace(/\/$/, '') + bridge.route

const argv = process.argv.slice(2)
const probeAll = argv.includes('--probe') && !argv.some((a, i) => i > 0 && argv[i - 1] === '--probe')
const probeIds = []
for (let i = 0; i < argv.length - 1; i++) if (argv[i] === '--probe') probeIds.push(argv[i + 1])
const wantProbe = (id) => probeAll || probeIds.includes(id)

async function call(payload, timeoutMs = 30_000) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oneteam-token': bridge.token },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  let body = null
  try { body = await res.json() } catch {}
  return { status: res.status, body }
}

let failed = 0
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  — ' + detail : ''))
  if (!cond) failed += 1
}

const s = await call({ action: 'state' })
check('bridge state is readable', s.status === 200 && s.body?.ok === true && Array.isArray(s.body?.state?.agents), 'status=' + s.status)
if (!s.body?.ok) process.exit(1)
const agents = s.body.state.agents

for (const a of agents) {
  const t = Date.now()
  const r = await call({ action: 'listAgentModels', agentId: a.id }, 45_000)
  const b = r.body || {}
  const ok = r.status === 200 && b.ok === true && Array.isArray(b.models) && b.models.length > 0 && !b.warning
  check(a.id + ' catalog (' + a.provider + ')', ok,
    'status=' + r.status + ' models=' + (Array.isArray(b.models) ? b.models.length : '-') +
    (b.defaultModel ? ' default=' + (b.defaultProvider ? b.defaultProvider + '/' : '') + b.defaultModel : '') +
    (b.source ? ' source=' + b.source : '') + (b.warning ? ' warning=' + b.warning : '') +
    ' ms=' + (Date.now() - t))
  if (!ok) continue
  if (a.model) {
    const hit = b.models.some((m) => m.id === a.model && (a.provider !== 'dsh' || m.provider === a.llmProvider))
    check(a.id + ' saved model is in live catalog', hit, a.model + (a.llmProvider ? ' @ ' + a.llmProvider : ''))
  }
  if (wantProbe(a.id)) {
    const t0 = Date.now()
    const p = await call({ action: 'probeAgent', agentId: a.id }, 120_000)
    const pj = p.body || {}
    check(a.id + ' probe (' + (a.model || 'auto') + ')', p.status === 200 && pj.ok === true && /^OK\b/i.test(String(pj.output || '')),
      'ms=' + (Date.now() - t0) + ' model=' + (pj.model || '-') + (pj.llmProvider ? ' provider=' + pj.llmProvider : '') +
      ' output=' + JSON.stringify(String(pj.output || '').slice(0, 40)) +
      (pj.usage ? ' usage=' + JSON.stringify({ input: pj.usage.inputTokens, output: pj.usage.outputTokens, costUsd: pj.usage.costUsd }) : '') +
      (pj.error ? ' error=' + (pj.error.code || '') + ' ' + String(pj.error.message || '').slice(0, 240) : ''))
  }
}

console.log(failed === 0 ? '\nmodels live: ALL PASS' : '\nmodels live: ' + failed + ' FAILED')
process.exit(failed === 0 ? 0 : 1)
