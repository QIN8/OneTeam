// OneTeam bridge smoke test — 对正在运行的 DSH 宿主验证 HTTP 桥鉴权。
// 用法: node test/bridge-smoke.mjs
// 读取 ~/.dsh/oneteam/bridge.json（或 ONETEAM_STATE_DIR 指向的目录）里的 url/token。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const stateDir = process.env.ONETEAM_STATE_DIR || path.join(os.homedir(), '.dsh', 'oneteam');
const bridgeFile = path.join(stateDir, 'bridge.json');
if (!fs.existsSync(bridgeFile)) {
  console.error('bridge.json not found at ' + bridgeFile + ' — is the dsh-oneteam plugin loaded?');
  process.exit(2);
}
const bridge = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'));
const endpoint = bridge.url.replace(/\/$/, '') + bridge.route;

async function call(headers) {
  const res = await fetch(endpoint, { headers });
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, body };
}

let failed = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  — ' + detail : ''));
  if (!cond) failed += 1;
}

const a = await call({ 'x-oneteam-token': bridge.token });
check('token GET returns 200 ok', a.status === 200 && a.body?.ok === true, 'status=' + a.status);
check('token GET identifies the OneTeam bridge', a.body?.service === 'dsh-oneteam' && a.body?.ready === true, JSON.stringify({ service: a.body?.service, ready: a.body?.ready }));

async function post(headers, payload) {
  const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, body };
}

const s = await post({ 'x-oneteam-token': bridge.token }, { action: 'state' });
check('token POST state returns a snapshot', s.status === 200 && s.body?.ok === true && Array.isArray(s.body?.state?.agents), 'status=' + s.status + ' keys=' + Object.keys(s.body || {}).join(','));
const u = await post({ 'x-oneteam-token': bridge.token }, { action: 'noSuchAction' });
check('unknown action is reported as UNKNOWN_ACTION', u.body?.ok === false && u.body?.error?.code === 'UNKNOWN_ACTION', 'status=' + u.status + ' code=' + u.body?.error?.code);

const b = await call({ Origin: bridge.url });
check('same-origin without token is admitted', b.status === 200 && b.body?.ok === true, 'status=' + b.status);

const c = await call({ Origin: 'https://evil.example' });
check('cross-origin is refused with 403', c.status === 403, 'status=' + c.status + ' ' + JSON.stringify(c.body));

const d = await call({});
check('no auth is refused with 403', d.status === 403, 'status=' + d.status);

const e = await call({ 'x-oneteam-token': 'deadbeef' });
check('wrong token is refused with 403', e.status === 403, 'status=' + e.status);

console.log(failed === 0 ? '\nbridge smoke: ALL PASS' : '\nbridge smoke: ' + failed + ' FAILED');
process.exit(failed === 0 ? 0 : 1);
