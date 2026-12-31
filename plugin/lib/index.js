import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { OneTeamStore } from './store.js'
import { ProviderHub } from './providers.js'
import { OneTeamManager, ManagerError } from './manager.js'
import { pickProjectFolder } from './folder-picker.js'
import { dataDir, homeDir, isPlainObject, nowIso } from './util.js'

export const name = 'dsh-oneteam'

const ROUTE = '/dsh-oneteam/api'
const MAX_BODY = 1024 * 1024

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'))
        try { req.destroy() } catch { /* ignore */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text ? JSON.parse(text) : {})
      } catch (err) {
        reject(new Error('请求体不是有效的 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function pickPatch(value, keys) {
  const out = {}
  if (!isPlainObject(value)) return out
  for (const key of keys) if (key in value) out[key] = value[key]
  return out
}

function bridgeTokenMatches(headers, expected) {
  if (!headers || typeof headers !== 'object') return false
  let presented
  if (typeof headers.get === 'function') presented = headers.get('x-oneteam-token')
  else {
    presented = headers['x-oneteam-token']
    if (presented === undefined) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'x-oneteam-token') { presented = headers[key]; break }
      }
    }
  }
  if (typeof presented !== 'string' || presented.length !== expected.length) return false
  try { return crypto.timingSafeEqual(Buffer.from(presented), Buffer.from(expected)) } catch { return false }
}

async function dispatch(mgr, input) {
  const action = String(input.action || '')
  const p = isPlainObject(input.payload) ? { ...input, ...input.payload } : input
  switch (action) {
    case 'state':
    case 'ping':
      return { pong: true, at: nowIso() }
    case 'saveAgent':
      return await mgr.updateAgent(p.agentId || p.id, p.patch || pickPatch(p, ['name', 'title', 'department', 'expertise', 'persona', 'enabled', 'isDirector', 'model', 'llmProvider']))
    case 'listAgentModels':
      return await mgr.listAgentModels(p.agentId || p.id)
    case 'resetAgents':
      return await mgr.resetAgents()
    case 'probeAgent':
      return await mgr.probeAgent(p.agentId)
    case 'createProject':
      return await mgr.createProject(p.project || pickPatch(p, ['name', 'goal', 'customer', 'cwd', 'budgetUsd', 'maxParallel', 'maxRework', 'taskMaxTurns', 'reviewTimeoutSec', 'autoRun']))
    case 'pickProjectFolder':
      return await pickProjectFolder(p.initialDir || p.cwd || '')
    case 'importProject':
      return await mgr.importProject(p.project || pickPatch(p, ['name', 'goal', 'customer', 'cwd', 'budgetUsd', 'maxParallel', 'maxRework', 'taskMaxTurns', 'reviewTimeoutSec', 'autoRun']))
    case 'updateProject':
      return await mgr.updateProject(p.projectId, p.patch || pickPatch(p, ['name', 'goal', 'customer', 'cwd', 'budgetUsd', 'maxParallel', 'maxRework', 'taskMaxTurns', 'reviewTimeoutSec', 'autoRun']))
    case 'deleteProject':
      return await mgr.deleteProject(p.projectId)
    case 'setActiveProject':
      return await mgr.setActiveProject(p.projectId)
    case 'analyzeRequirements':
      return await mgr.analyzeRequirements(p.projectId, { feedback: p.feedback })
    case 'cancelRequirements':
      return await mgr.cancelRequirements(p.projectId)
    case 'confirmRequirements':
      return await mgr.confirmRequirements(p.projectId, { version: p.version })
    case 'planProject':
      return await mgr.planProject(p.projectId)
    case 'addTask':
      return await mgr.addTask(p.projectId, p.task || pickPatch(p, ['title', 'description', 'deliverable', 'acceptance', 'assignee', 'complex']))
    case 'updateTask':
      return await mgr.updateTask(p.projectId, p.taskId, p.patch || pickPatch(p, ['title', 'description', 'deliverable', 'acceptance', 'assignee', 'complex']))
    case 'deleteTask':
      return await mgr.deleteTask(p.projectId, p.taskId)
    case 'startProject':
      return await mgr.startProject(p.projectId)
    case 'pauseProject':
      return await mgr.pauseProject(p.projectId)
    case 'resumeProject':
      return await mgr.resumeProject(p.projectId)
    case 'resumeAutoPilot':
      return await mgr.resumeAutoPilot(p.projectId || null)
    case 'cancelProject':
      return await mgr.cancelProject(p.projectId)
    case 'retryTask':
      return await mgr.retryTask(p.projectId, p.taskId)
    case 'finalReviewProject':
      return await mgr.finalReviewProject(p.projectId)
    case 'getReport':
      return await mgr.getReport(p.projectId, { refresh: p.refresh === true })
    default:
      throw new ManagerError('UNKNOWN_ACTION', '未知操作：' + action)
  }
}

export default {
  name: 'dsh-oneteam',
  apply(ctx, config = {}) {
    const stateDir = config.stateDir || dataDir()
    const projectsDir = path.join(stateDir, 'projects')
    const storeFile = path.join(stateDir, 'state.json')
    let manager = null
    const started = (async () => {
      const store = new OneTeamStore(storeFile)
      await store.load()
      const providers = new ProviderHub(ctx, console)
      manager = new OneTeamManager({ ctx, store, providers, stateDir, projectsDir, logger: console })
      await manager.resumeAutoPilot()
      try { manager._log('ready · state at', stateDir) } catch { /* ignore */ }
      return manager
    })()
    started.catch((err) => { try { console.error('[dsh-oneteam] init failed:', err) } catch { /* ignore */ } })

    try {
      ctx.effect?.(() => () => { try { manager?.dispose?.() } catch { /* ignore */ } }, 'dsh-oneteam: lifecycle')
    } catch { /* optional */ }

    ctx.inject(['webServer'], (child) => {
      child.effect(() => {
        // Local bridge discovery for external MCP clients (CodeBuddy / WorkBuddy).
        // Browser/desktop UI callers go through DSH's native `required` policy:
        // the Host's own Host/Origin fence and session authentication admit them.
        // Electron's dsh-app:// gateway strips Origin when forwarding to the local
        // Host, so plugin code must not require that header from the UI.
        // Only a valid per-process bridge token selects the `anonymous` policy.
        const bridgeToken = crypto.randomBytes(24).toString('hex')
        const bridgeFile = path.join(stateDir, 'bridge.json')
        let origin = ''
        try { origin = child.webServer.getOrigin?.() || '' } catch { /* ignore */ }
        if (origin || bridgeToken) {
          try {
            fs.mkdirSync(stateDir, { recursive: true })
            fs.writeFileSync(bridgeFile, JSON.stringify({
              version: 1, service: 'dsh-oneteam-bridge', route: ROUTE, url: origin, token: bridgeToken,
              pid: process.pid, updatedAt: nowIso(),
            }), { mode: 0o600 })
          } catch (err) { try { console.warn('[dsh-oneteam] bridge file write failed:', err) } catch { /* ignore */ } }
        }
        const offRoute = child.webServer.register({
        kind: 'exact',
        path: ROUTE,
        auth: (request) => bridgeTokenMatches(request?.headers, bridgeToken) ? 'anonymous' : 'required',
        handler: async (req, res) => {
          const send = (status, payload) => {
            if (res.writableEnded) return
            res.writeHead(status, {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            })
            res.end(JSON.stringify(payload))
          }
          try {
            // Admission already happened in the Host: native session auth for
            // the web/desktop UI, or the bridge token for external MCP clients.
            if (req.method === 'GET') {
              send(200, { ok: true, service: 'dsh-oneteam', route: ROUTE, ready: !!manager, home: homeDir() })
              return
            }
            if (req.method !== 'POST') {
              send(405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'use POST' } })
              return
            }
            let input
            try {
              input = await readBody(req)
            } catch (err) {
              send(400, { ok: false, error: { code: 'BAD_BODY', message: err?.message || String(err) } })
              return
            }
            let mgr
            try {
              mgr = await started
            } catch (err) {
              send(500, { ok: false, error: { code: 'INIT_FAILED', message: 'OneTeam 初始化失败：' + (err?.message || String(err)) } })
              return
            }
            try {
              const result = await dispatch(mgr, input || {})
              send(200, { ok: true, ...result, state: mgr.snapshot() })
            } catch (err) {
              const code = err?.code || 'INTERNAL_ERROR'
              const status = err instanceof ManagerError ? 200 : 500
              let state = null
              try { state = mgr.snapshot() } catch { /* ignore */ }
              if (!(err instanceof ManagerError)) { try { console.error('[dsh-oneteam] action failed:', actionName(input), err) } catch { /* ignore */ } }
              send(status, { ok: false, error: { code, message: err?.message || String(err) }, state })
            }
          } catch (err) {
            try { send(500, { ok: false, error: { code: 'HANDLER_ERROR', message: err?.message || String(err) } }) } catch { /* ignore */ }
          }
        },
        })
        return () => {
          try { if (typeof offRoute === 'function') offRoute() } catch { /* ignore */ }
          try {
            if (fs.existsSync(bridgeFile)) {
              const cur = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'))
              if (cur && cur.token === bridgeToken) fs.unlinkSync(bridgeFile)
            }
          } catch { /* ignore */ }
        }
      }, 'dsh-oneteam: http api')
    })
  },
}

function actionName(input) {
  try { return String(input?.action || '') } catch { return '' }
}
