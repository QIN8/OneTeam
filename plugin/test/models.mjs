import assert from 'node:assert/strict'
import { DEFAULT_AGENTS } from '../lib/constants.js'
import { emptyState, normalizeState } from '../lib/store.js'
import { ProviderHub } from '../lib/providers.js'
import { OneTeamManager } from '../lib/manager.js'

// ---------------------------------------------------------------- defaults
const byId = (list) => Object.fromEntries(list.map((a) => [a.id, a]))
const defaults = byId(DEFAULT_AGENTS)
assert.equal(defaults.codex.model, 'gpt-6.3-astra')
for (const id of ['pm', 'codebuddy', 'doubao', 'dsh']) assert.equal(defaults[id].model, '')

// Old state files have no `model` field: Codex keeps its real default, the
// other agents stay on auto. Explicit empty string is preserved as "auto".
const legacyAgents = DEFAULT_AGENTS.map((a) => { const c = { ...a }; delete c.model; delete c.llmProvider; return c })
const migrated = byId(normalizeState({ agents: legacyAgents, projects: [] }).agents)
assert.equal(migrated.codex.model, 'gpt-6.3-astra')
assert.equal(migrated.codebuddy.model, '')
assert.equal(migrated.dsh.llmProvider, '')
const explicitAuto = byId(normalizeState({ agents: [{ id: 'codex', model: '' }], projects: [] }).agents)
assert.equal(explicitAuto.codex.model, '')

// Per-agent values are normalized and llmProvider only survives on DSH agents.
const configured = byId(normalizeState({
  agents: [
    { id: 'codex', model: ' gpt-6.3-mini ' },
    { id: 'codebuddy', model: 'hy4std', llmProvider: 'ignored' },
    { id: 'doubao', model: 'doubao-seed-code' },
    { id: 'dsh', model: ' deepseek-v4 ', llmProvider: ' deepseek-account ' },
    { id: 'pm', model: 'shared-model', llmProvider: 'account' },
  ],
  projects: [],
}).agents)
assert.equal(configured.codex.model, 'gpt-6.3-mini')
assert.equal(configured.codebuddy.model, 'hy4std')
assert.equal(configured.codebuddy.llmProvider, '')
assert.equal(configured.doubao.model, 'doubao-seed-code')
assert.equal(configured.dsh.model, 'deepseek-v4')
assert.equal(configured.dsh.llmProvider, 'deepseek-account')
assert.equal(configured.pm.llmProvider, 'account')

// ------------------------------------------------------- DSH model catalog
{
  const calls = []
  const llm = {
    async listProviders() {
      return [{ id: 'deepseek-account', name: 'DeepSeek Account' }, 'broken-provider']
    },
    async listModels(pid) {
      calls.push(pid)
      if (pid === 'deepseek-account') {
        return [
          { id: 'deepseek-v4', name: 'DeepSeek V4', description: 'flagship', badge: { text: '推荐' } },
          { id: 'deepseek-v4', name: 'duplicate' },
          { id: 'bad id', name: 'must be filtered' },
        ]
      }
      throw new Error('provider offline')
    },
  }
  const hub = new ProviderHub({ llm })
  const info = await hub.listModels({ provider: 'dsh', model: '', llmProvider: '' })
  assert.equal(info.source, 'DSH · llm.listModels')
  assert.equal(info.models.length, 1)
  assert.deepEqual(info.models[0], {
    id: 'deepseek-v4', name: 'DeepSeek V4', provider: 'deepseek-account',
    providerName: 'DeepSeek Account', description: 'flagship', badge: '推荐',
  })
  assert.match(info.warning, /broken-provider：provider offline/)
  assert.deepEqual(calls, ['deepseek-account', 'broken-provider'])
  // Partial/failed directory is never cached: fixing the provider is picked up.
  llm.listProviders = async () => ['deepseek-account']
  llm.listModels = async () => [{ id: 'deepseek-v4' }, { id: 'deepseek-v5' }]
  const fixed = await hub.listModels({ provider: 'dsh' })
  assert.equal(fixed.warning, undefined)
  assert.equal(fixed.models.length, 2)

  // The default route shown in the picker is the parent session's current route.
  const parent = { id: 'parent-1', status: 'idle', session: { header: { origin: 'user' } }, model: { current: () => ({ provider: 'deepseek-account', model: 'deepseek-v5' }) } }
  const hub2 = new ProviderHub({ llm, subagents: { rootOf: (a) => a }, agents: { list: () => [parent] } })
  const withDefault = await hub2.listModels({ provider: 'dsh' })
  assert.equal(withDefault.defaultProvider, 'deepseek-account')
  assert.equal(withDefault.defaultModel, 'deepseek-v5')
  assert.equal(withDefault.models.find((m) => m.id === 'deepseek-v5').isDefault, true)

  // Successful results are cached for 60s. A fresh hub per provider avoids
  // any state leaking between the assertions above.
  let counts = 0
  const hub3 = new ProviderHub({ llm: { async listProviders() { return ['p'] }, async listModels() { counts++; return [{ id: 'm1' }] } } })
  await hub3.listModels({ provider: 'dsh' })
  await hub3.listModels({ provider: 'dsh' })
  assert.equal(counts, 1)

  const missing = new ProviderHub({})
  const none = await missing.listModels({ provider: 'dsh' })
  assert.equal(none.models.length, 0)
  assert.match(none.warning, /DSH llm 服务不可用/)
  await assert.rejects(() => missing.listModels({ provider: 'nope' }), (err) => err.code === 'PROVIDER_UNAVAILABLE')
}

// ---------------------------------------------------- manager validation
function makeManager() {
  const catalogs = {
    codex: { source: 'fake-codex', defaultModel: 'gpt-6.3-astra', models: [{ id: 'gpt-6.3-astra', isDefault: true }, { id: 'gpt-6.3-mini' }] },
    codebuddy: { source: 'fake-codebuddy', defaultModel: '', models: [{ id: 'hy4std' }, { id: 'qwen4-max' }] },
    doubao: { source: 'fake-doubao', defaultModel: 'doubao-pro', models: [{ id: 'doubao-pro', isDefault: true }, { id: 'doubao-lite' }] },
    dsh: {
      source: 'fake-dsh', defaultModel: '', models: [
        { id: 'deepseek-v4', provider: 'deepseek-account', name: 'DeepSeek V4' },
        { id: 'shared', provider: 'alpha' },
        { id: 'shared', provider: 'beta' },
      ],
    },
  }
  const calls = []
  const providers = {
    async listModels(agent) {
      calls.push({ provider: agent.provider, model: agent.model || '', llmProvider: agent.llmProvider || '' })
      if (providers.fail) throw new Error('registry offline')
      return catalogs[agent.provider]
    },
  }
  const state = emptyState()
  const store = { state, save: async () => {}, _addEvent() {} }
  const mgr = new OneTeamManager({ ctx: null, store, providers, stateDir: '.', projectsDir: '.' })
  return { mgr, calls, providers, state }
}

{
  const { mgr } = makeManager()
  const saved = await mgr.updateAgent('codebuddy', { model: 'hy4std' })
  assert.equal(saved.agent.model, 'hy4std')
  assert.equal(saved.agent.llmProvider, '')
  assert.equal((await mgr.updateAgent('codebuddy', { model: '' })).agent.model, '')
  assert.equal((await mgr.updateAgent('codex', { model: 'gpt-6.3-mini' })).agent.model, 'gpt-6.3-mini')
  assert.equal((await mgr.updateAgent('doubao', { model: 'doubao-lite' })).agent.model, 'doubao-lite')

  await assert.rejects(() => mgr.updateAgent('codebuddy', { model: 'bad model' }), (err) => err.code === 'INVALID_MODEL')
  await assert.rejects(() => mgr.updateAgent('codebuddy', { model: 'unknown-model' }), (err) => err.code === 'MODEL_UNSUPPORTED')
  await assert.rejects(() => mgr.updateAgent('codex', { model: 'unknown-model' }), (err) => err.code === 'MODEL_UNSUPPORTED')

  // DSH routes are (provider, model) pairs. An explicit pair is validated.
  const dsh = await mgr.updateAgent('dsh', { model: 'deepseek-v4', llmProvider: 'deepseek-account' })
  assert.equal(dsh.agent.model, 'deepseek-v4')
  assert.equal(dsh.agent.llmProvider, 'deepseek-account')
  await assert.rejects(() => mgr.updateAgent('dsh', { model: 'deepseek-v4', llmProvider: 'wrong-provider' }), (err) => err.code === 'MODEL_UNSUPPORTED')
  // Missing provider on an ambiguous id is rejected, not guessed.
  await assert.rejects(() => mgr.updateAgent('dsh', { model: 'shared' }), (err) => err.code === 'MODEL_PROVIDER_REQUIRED')
  const ambiguous = await mgr.updateAgent('dsh', { model: 'shared', llmProvider: 'beta' })
  assert.equal(ambiguous.agent.llmProvider, 'beta')
  // A globally unique DSH model id gets its provider filled in automatically.
  await mgr.updateAgent('dsh', { model: '' })
  const auto = await mgr.updateAgent('dsh', { model: 'deepseek-v4' })
  assert.equal(auto.agent.llmProvider, 'deepseek-account')
  // Clearing the model also clears the provider; non-DSH providers never persist llmProvider.
  const cleared = await mgr.updateAgent('dsh', { model: '', llmProvider: 'deepseek-account' })
  assert.equal(cleared.agent.model, '')
  assert.equal(cleared.agent.llmProvider, '')
  const pm = await mgr.updateAgent('pm', { model: 'shared', llmProvider: 'alpha' })
  assert.equal(pm.agent.model, 'shared')
  assert.equal(pm.agent.llmProvider, 'alpha')

  // Identity-only edits must not reset or touch the saved model.
  await mgr.updateAgent('codebuddy', { model: 'qwen4-max' })
  const renamed = await mgr.updateAgent('codebuddy', { name: 'CodeBuddy 高级工程师' })
  assert.equal(renamed.agent.model, 'qwen4-max')

  const info = await mgr.listAgentModels('codex')
  assert.equal(info.agentId, 'codex')
  assert.equal(info.provider, 'codex')
  assert.equal(info.model, 'gpt-6.3-mini')
  assert.equal(info.models.length, 2)
  assert.equal(info.source, 'fake-codex')
  await assert.rejects(() => mgr.listAgentModels('ghost'), (err) => err.code === 'AGENT_NOT_FOUND' && err.status === 404)

  // Discovery failure must not brick saving: keep the manually chosen model.
  const second = makeManager()
  second.providers.fail = true
  const m2 = await second.mgr.updateAgent('codebuddy', { model: 'hy4std' })
  assert.equal(m2.agent.model, 'hy4std')
  await assert.rejects(() => second.mgr.listAgentModels('codebuddy'), (err) => err.code === 'MODEL_LIST_FAILED')
  const renamedOffline = await second.mgr.updateAgent('codebuddy', { name: 'x' })
  assert.equal(renamedOffline.agent.name, 'x')
  assert.equal(renamedOffline.agent.model, 'hy4std')
}

// ------------------------------------------------- probe returns chosen model
{
  const { mgr } = makeManager()
  await mgr.updateAgent('codebuddy', { model: 'qwen4-max' })
  mgr.providers.probe = async (agent) => ({ ok: true, latencyMs: 1, output: 'OK', usage: null, model: agent.model || '' })
  const probed = await mgr.probeAgent('codebuddy')
  assert.equal(probed.ok, true)
  assert.equal(probed.model, 'qwen4-max')
  assert.equal(probed.provider, 'codebuddy')
}

console.log('model tests passed: defaults, migration, DSH catalog, validation, cache and probe')
