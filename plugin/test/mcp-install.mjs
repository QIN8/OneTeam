// Hermetic tests for mcp/install.mjs — runs against temp config dirs, never the real profile.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const installer = path.resolve(here, '..', 'mcp', 'install.mjs')
const server = path.resolve(here, '..', 'mcp', 'server.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oneteam-mcp-install-'))
const cbDir = path.join(tmp, 'codebuddy')
const wbDir = path.join(tmp, 'workbuddy')
fs.mkdirSync(cbDir, { recursive: true })
fs.mkdirSync(wbDir, { recursive: true })
const cbFile = path.join(cbDir, 'mcp.json')
const wbFile = path.join(wbDir, 'mcp.json')
const wbApprovals = path.join(wbDir, 'mcp-approvals.json')

let failed = 0
function check(name, cond, detail = '') {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (cond || !detail ? '' : '  — ' + detail))
  if (!cond) failed++
}
function run(args) {
  const env = { ...process.env, CODEBUDDY_CONFIG_DIR: cbDir, WORKBUDDY_CONFIG_DIR: wbDir, DSH_HOME: '', ONETEAM_BRIDGE_FILE: '' }
  const r = spawnSync(process.execPath, [installer, ...args], { env, encoding: 'utf8' })
  let json = null
  try { json = JSON.parse(r.stdout) } catch { /* not json */ }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json }
}
const read = (f) => fs.readFileSync(f, 'utf8')
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex')

try {
  // Pre-existing state: another server, a disabled oneteam flag, an unrelated approval,
  // plus a stale approval for an older oneteam config hash.
  fs.writeFileSync(cbFile, JSON.stringify({ mcpServers: { other: { type: 'stdio', command: 'other.exe', args: [] } }, disabledMcpServers: ['oneteam', 'other'] }, null, 2))
  fs.writeFileSync(wbFile, JSON.stringify({ mcpServers: { other: { type: 'stdio', command: 'other.exe', args: [] } } }, null, 2))
  fs.writeFileSync(wbApprovals, JSON.stringify({ 'oldhash::oneteam': 111, 'deadbeef::other': 222 }, null, 2))

  // dry-run changes nothing
  const before = [read(cbFile), read(wbFile), read(wbApprovals)]
  let r = run(['--dry-run', '--json'])
  check('dry-run exits 0', r.code === 0, r.stderr)
  check('dry-run reports would-install for both', r.json?.results?.map((x) => x.status).join(',') === 'would-install,would-install', JSON.stringify(r.json?.results?.map((x) => x.status)))
  check('dry-run reports would-approve', r.json?.results?.[1]?.approval?.status === 'would-approve')
  check('dry-run wrote nothing', JSON.stringify(before) === JSON.stringify([read(cbFile), read(wbFile), read(wbApprovals)]))

  // install both
  r = run(['--json'])
  check('install exits 0', r.code === 0, r.stderr)
  check('install statuses installed', r.json?.results?.map((x) => x.status).join(',') === 'installed,installed', JSON.stringify(r.json?.results?.map((x) => x.status)))
  const cb = JSON.parse(read(cbFile))
  const wb = JSON.parse(read(wbFile))
  const entry = cb.mcpServers.oneteam
  check('codebuddy entry has expected shape', entry?.type === 'stdio' && entry?.command === process.execPath && entry.args.length === 1 && entry.args[0] === server && !entry.env, JSON.stringify(entry))
  check('codebuddy preserves other server', cb.mcpServers.other?.command === 'other.exe')
  check('codebuddy no longer disables oneteam', Array.isArray(cb.disabledMcpServers) && !cb.disabledMcpServers.includes('oneteam') && cb.disabledMcpServers.includes('other'), JSON.stringify(cb.disabledMcpServers))
  check('workbuddy entry equals codebuddy entry', JSON.stringify(wb.mcpServers.oneteam) === JSON.stringify(entry))
  check('workbuddy preserves other server', wb.mcpServers.other?.command === 'other.exe')

  const expectedHash = sha256([entry.command, entry.args.map(String).sort().join(','), Object.keys(entry.env ?? {}).sort().join(',')].join('|'))
  const approvals = JSON.parse(read(wbApprovals))
  check('workbuddy approval key uses WorkBuddy trust hash', Object.prototype.hasOwnProperty.call(approvals, expectedHash + '::oneteam'), Object.keys(approvals).join(','))
  check('workbuddy approval value is a timestamp', typeof approvals[expectedHash + '::oneteam'] === 'number' && approvals[expectedHash + '::oneteam'] > 0)
  check('stale oneteam approval removed', !('oldhash::oneteam' in approvals))
  check('unrelated approval preserved', approvals['deadbeef::other'] === 222)
  check('installer reported approved', r.json?.results?.[1]?.approval?.status === 'approved')

  // idempotent re-install
  const stamp = approvals[expectedHash + '::oneteam']
  r = run(['--json'])
  check('second install exits 0', r.code === 0, r.stderr)
  check('second install is unchanged for both', r.json?.results?.map((x) => x.status).join(',') === 'unchanged,unchanged', JSON.stringify(r.json?.results?.map((x) => x.status)))
  check('approval timestamp stable on re-install', JSON.parse(read(wbApprovals))[expectedHash + '::oneteam'] === stamp)

  // single-target uninstall
  r = run(['--uninstall', '--target', 'workbuddy', '--json'])
  check('workbuddy-only uninstall exits 0', r.code === 0, r.stderr)
  check('workbuddy-only uninstall removed exactly one', r.json?.results?.map((x) => x.status).join(',') === 'removed', r.stdout)
  check('codebuddy entry survives workbuddy uninstall', Boolean(JSON.parse(read(cbFile)).mcpServers.oneteam))
  check('workbuddy entry + approval removed', !JSON.parse(read(wbFile)).mcpServers.oneteam && !Object.keys(JSON.parse(read(wbApprovals))).some((k) => k.endsWith('::oneteam')))
  check('workbuddy other server + approval preserved', JSON.parse(read(wbFile)).mcpServers.other && JSON.parse(read(wbApprovals))['deadbeef::other'] === 222)

  // uninstall both (workbuddy already clean -> unchanged)
  r = run(['--uninstall', '--json'])
  check('full uninstall exits 0', r.code === 0, r.stderr)
  check('full uninstall statuses removed,unchanged', r.json?.results?.map((x) => x.status).join(',') === 'removed,unchanged', r.stdout)
  check('codebuddy entry removed, other preserved', !JSON.parse(read(cbFile)).mcpServers.oneteam && JSON.parse(read(cbFile)).mcpServers.other?.command === 'other.exe')

  // --no-workbuddy-trust installs entry but leaves approvals alone for this server
  r = run(['--target', 'workbuddy', '--no-workbuddy-trust', '--json'])
  check('--no-workbuddy-trust exits 0', r.code === 0, r.stderr)
  check('--no-workbuddy-trust installs entry', Boolean(JSON.parse(read(wbFile)).mcpServers.oneteam))
  check('--no-workbuddy-trust leaves approvals untouched', JSON.parse(read(wbApprovals))['deadbeef::other'] === 222 && !Object.keys(JSON.parse(read(wbApprovals))).some((k) => k.endsWith('::oneteam')))
  check('--no-workbuddy-trust approval status skipped', r.json?.results?.[0]?.approval?.status === 'skipped')

  // malformed config must not be overwritten
  fs.writeFileSync(cbFile, '{ not valid json')
  r = run(['--target', 'codebuddy', '--json'])
  check('malformed mcp.json exits non-zero', r.code === 1, String(r.code))
  check('malformed mcp.json untouched', read(cbFile) === '{ not valid json')
  check('malformed mcp.json reported as error', r.json?.results?.[0]?.status === 'error')

  // bad target
  r = run(['--target', 'nope'])
  check('bad --target exits 2', r.code === 2, String(r.code))

  // help
  r = run(['--help'])
  check('--help exits 0 and prints usage', r.code === 0 && r.stdout.includes('--target'))
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
}
console.log(failed ? `\nmcp-install: ${failed} FAILED` : '\nmcp-install: ALL PASS')
process.exit(failed ? 1 : 0)
