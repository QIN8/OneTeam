import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { OneTeamManager } from '../lib/manager.js'
import { OneTeamStore } from '../lib/store.js'

const PRD = {
  title: '已有项目需求导出 PRD',
  summary: '在现有商城中增加订单筛选与 CSV 导出能力。',
  background: '运营需要按日期查看订单并导出核对。',
  targetUsers: ['运营人员：筛选并导出订单'],
  painPoints: ['订单列表无法导出', '手工抄写容易出错'],
  goals: ['按日期筛选并导出当前结果'],
  successMetrics: ['导出的 CSV 在 Excel 打开中文正常'],
  scopeIn: ['订单日期筛选', 'CSV 导出', '中文编码正确'],
  scopeOut: ['修改支付流程'],
  userStories: ['作为运营，我希望导出的订单可以直接用 Excel 打开（P0）'],
  functionalRequirements: [
    { id: 'FR-01', title: '导出当前筛选订单', description: '按已选日期导出订单号、金额、状态。', priority: 'P0', acceptance: '导出的行与当前筛选结果一致，Excel 打开中文不乱码。' },
  ],
  nonFunctionalRequirements: ['不改变已有订单数据结构'],
  acceptanceCriteria: ['导出功能有对应测试'],
  assumptions: ['不改动支付模块'],
  openQuestions: ['是否需要按状态进一步筛选？'],
  risks: ['大数据量导出可能超时'],
}

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'oneteam-import-'))
const store = new OneTeamStore(path.join(tmp, 'state.json'))
await store.load()
const projectsDir = path.join(tmp, 'projects')
const calls = []
const providers = {
  availability(agent) { return { available: true, detail: 'unit-fake' } },
  async run(agent, opts) {
    calls.push({ agentId: agent.id, kind: opts.kind, prompt: opts.prompt })
    if (opts.kind !== 'requirements') throw new Error('unexpected fake provider kind: ' + opts.kind)
    return {
      ok: true, text: JSON.stringify(PRD), stopReason: 'completed',
      usage: { costUsd: 0.001, costKnown: true, inputTokens: 80, outputTokens: 20, source: 'unit-fake' },
      raw: { stdout: '', stderr: '', args: [] }, meta: { elapsedMs: 10, kind: opts.kind },
    }
  },
}
const mgr = new OneTeamManager({ ctx: null, store, providers, stateDir: tmp, projectsDir })
const codes = (code) => (err) => err && err.code === code

try {
  // 1. Prepare a real-looking existing project on disk. No OneTeam setup wizard involved.
  const cwd = path.join(tmp, 'existing-mall')
  await fs.mkdir(path.join(cwd, 'src'), { recursive: true })
  await fs.mkdir(path.join(cwd, 'docs'), { recursive: true })
  const pkg = '{"name":"existing-mall","private":true}\n'
  const source = 'export const app = "already here"\n'
  const ownPrd = '# 用户自己的需求文档\nDO NOT TOUCH\n'
  await fs.writeFile(path.join(cwd, 'package.json'), pkg, 'utf8')
  await fs.writeFile(path.join(cwd, 'src', 'app.js'), source, 'utf8')
  await fs.writeFile(path.join(cwd, 'docs', 'oneteam-prd.md'), ownPrd, 'utf8')
  const beforeEntries = (await fs.readdir(cwd)).sort()

  // Invalid inputs must fail without creating folders/projects or calling any model.
  const missing = path.join(tmp, 'missing-folder')
  await assert.rejects(mgr.importProject({ cwd: missing, goal: '加导出' }), codes('FOLDER_NOT_FOUND'))
  await assert.rejects(fs.stat(missing), (err) => err.code === 'ENOENT')
  const emptyDir = path.join(tmp, 'empty-folder')
  await fs.mkdir(emptyDir)
  await assert.rejects(mgr.importProject({ cwd: emptyDir, goal: '加导出' }), codes('EMPTY_PROJECT_DIR'))
  assert.deepEqual(await fs.readdir(emptyDir), [])
  const aFile = path.join(tmp, 'not-a-folder.txt')
  await fs.writeFile(aFile, 'x', 'utf8')
  await assert.rejects(mgr.importProject({ cwd: aFile, goal: '加导出' }), codes('INVALID_CWD'))
  await assert.rejects(mgr.importProject({ cwd: 'relative/path', goal: '加导出' }), codes('INVALID_CWD'))
  await assert.rejects(mgr.importProject({ cwd: '', goal: '加导出' }), codes('INVALID_CWD'))
  await assert.rejects(mgr.importProject({ cwd, goal: '   ' }), codes('INVALID_GOAL'))
  assert.equal(mgr.snapshot().projects.length, 0)
  assert.equal(calls.length, 0)

  // 2. Importing only needs cwd + requirement. Name comes from the folder; existing files stay untouched.
  const goal = '这是一个已有的 React 商城项目。请加一个订单导出功能：按日期筛选订单，导出当前结果为 CSV，包含订单号、金额、状态；Excel 打开中文不乱码，并补测试。'
  const imported = await mgr.importProject({ cwd: cwd + path.sep, goal: '  ' + goal + '  ', autoRun: false })
  const p = imported.project
  assert.equal(p.name, 'existing-mall')
  assert.equal(p.cwd, path.resolve(cwd))
  assert.equal(p.goal, goal)
  assert.equal(p.imported, true)
  assert.ok(Number.isFinite(Date.parse(p.importedAt)))
  assert.equal(p.status, 'draft')
  assert.equal(p.requirements, null)
  assert.equal(p.maxParallel, 2)
  assert.equal(p.maxRework, 1)
  assert.equal(p.taskMaxTurns, 40)
  assert.equal(p.budgetUsd, null)
  assert.equal(mgr.snapshot().activeProjectId, p.id)
  const importedSnap = mgr.snapshot().projects.find((x) => x.id === p.id)
  assert.equal(importedSnap.imported, true)
  assert.equal(importedSnap.events.some((e) => /已导入已有项目/.test(e.title || '')), true)
  assert.deepEqual((await fs.readdir(cwd)).sort(), beforeEntries)
  assert.equal(await fs.readFile(path.join(cwd, 'package.json'), 'utf8'), pkg)
  assert.equal(await fs.readFile(path.join(cwd, 'src', 'app.js'), 'utf8'), source)
  assert.equal(await fs.readFile(path.join(cwd, 'docs', 'oneteam-prd.md'), 'utf8'), ownPrd)
  await assert.rejects(fs.stat(path.join(cwd, 'docs', 'oneteam-prd-' + p.id + '.md')), (err) => err.code === 'ENOENT')
  assert.equal(calls.length, 0, 'import itself must not spend model tokens')

  // Persisted state must include the import marker and loaded defaults.
  const reloaded = new OneTeamStore(path.join(tmp, 'state.json'))
  await reloaded.load()
  const persisted = reloaded.state.projects.find((x) => x.id === p.id)
  assert.ok(persisted)
  assert.equal(persisted.imported, true)
  assert.equal(persisted.name, 'existing-mall')
  assert.equal(persisted.cwd, path.resolve(cwd))

  // 3. Same folder cannot be linked twice (path spelling, trailing slash, and Windows casing).
  await assert.rejects(mgr.importProject({ cwd, goal: '重复导入' }), codes('FOLDER_ALREADY_LINKED'))
  await assert.rejects(mgr.importProject({ cwd: path.join(cwd, 'src', '..'), goal: '重复导入' }), codes('FOLDER_ALREADY_LINKED'))
  if (process.platform === 'win32') {
    await assert.rejects(mgr.importProject({ cwd: cwd.toUpperCase(), goal: '重复导入' }), codes('FOLDER_ALREADY_LINKED'))
  }
  assert.equal(mgr.snapshot().projects.length, 1)

  // 4. A second folder with a non-ASCII name works; name is derived from the basename.
  const secondDir = path.join(tmp, '已有项目-二')
  await fs.mkdir(secondDir)
  await fs.writeFile(path.join(secondDir, 'main.py'), 'print("ok")\n', 'utf8')
  const second = await mgr.importProject({ cwd: secondDir, goal: '给这个 Python 工具加命令行参数', autoRun: false })
  assert.equal(second.project.name, '已有项目-二')
  assert.equal(second.project.imported, true)
  assert.equal(mgr.snapshot().projects.length, 2)
  assert.equal(mgr.snapshot().activeProjectId, second.project.id)
  assert.equal(mgr.snapshot().projects.find((x) => x.id === second.project.id).cwd, path.resolve(secondDir))

  // 5. Normal "describe requirement" step: analyzeRequirements on the imported project.
  const analyzed = await mgr.analyzeRequirements(p.id, {})
  assert.equal(analyzed.requirements.status, 'done')
  assert.equal(analyzed.requirements.version, 1)
  assert.equal(analyzed.requirements.confirmedAt, null)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].kind, 'requirements')
  assert.equal(calls[0].agentId, 'pm')
  assert.match(calls[0].prompt, /订单导出/)
  assert.equal(analyzed.requirements.workspacePath, path.join(cwd, 'docs', 'oneteam-prd-' + p.id + '.md'))
  assert.match(await fs.readFile(analyzed.requirements.workspacePath, 'utf8'), /FR-01/)
  assert.equal(await fs.readFile(path.join(cwd, 'docs', 'oneteam-prd.md'), 'utf8'), ownPrd, 'existing user PRD must never be overwritten')
  assert.equal(await fs.readFile(path.join(cwd, 'package.json'), 'utf8'), pkg, 'existing source untouched by PRD analysis')
  assert.ok((await fs.stat(path.join(projectsDir, p.id, 'requirements.md'))).isFile())

  console.log('import-folder: all checks passed (validate, import, duplicate guard, Unicode folder, PRD analysis, non-overwrite)')
} finally {
  await fs.rm(tmp, { recursive: true, force: true })
}
