import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const nowIso = () => new Date().toISOString()

export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

export function newId(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex')
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

export function numOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export function truncate(text, max = 2000) {
  const s = typeof text === 'string' ? text : text === null || text === undefined ? '' : String(text)
  if (s.length <= max) return s
  const omitted = s.length - max
  return s.slice(0, Math.max(0, max - 40)) + '\n…（已截断 ' + omitted + ' 字符）…\n' + s.slice(-28)
}

export function byteLength(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8')
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { code: 'ABORTED' }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('Aborted'), { code: 'ABORTED' }))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

export function homeDir() {
  return process.env.DSH_HOME || process.env.USERPROFILE || os.homedir()
}

export function dataDir() {
  return path.join(homeDir(), '.dsh', 'oneteam')
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true })
  return dir
}

export async function writeJsonAtomic(file, value) {
  await ensureDir(path.dirname(file))
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp'
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  await fs.rename(tmp, file)
}

export async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function uuidLike() {
  return crypto.randomUUID()
}

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function toArray(value) {
  if (Array.isArray(value)) return value
  if (value === null || value === undefined || value === '') return []
  return [value]
}

/**
 * Extract the first complete JSON value (object or array) from mixed CLI output.
 * Handles ```json fences, log lines before/after, and trailing text.
 */
export function extractJsonValue(text, prefer = 'object') {
  if (typeof text !== 'string') return undefined
  let s = text.replace(/^\uFEFF/, '').trim()
  if (!s) return undefined
  try { return JSON.parse(s) } catch { /* keep scanning */ }
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) {
    try { return JSON.parse(fence[1].trim()) } catch { /* keep scanning */ }
  }
  // Also handle a fenced block that was itself cut by truncation: strip only the opening fence.
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim()
  try { return JSON.parse(s) } catch { /* keep scanning */ }
  const openers = prefer === 'array' ? ['[', '{'] : ['{', '[']
  for (const opener of openers) {
    let start = s.indexOf(opener)
    while (start !== -1) {
      const stack = []
      let inString = false
      let escaped = false
      for (let i = start; i < s.length; i++) {
        const ch = s[i]
        if (inString) {
          if (escaped) escaped = false
          else if (ch === '\\') escaped = true
          else if (ch === '"') inString = false
          continue
        }
        if (ch === '"') { inString = true; continue }
        if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']')
        else if (ch === '}' || ch === ']') {
          if (stack[stack.length - 1] !== ch) break
          stack.pop()
          if (stack.length === 0) {
            const slice = s.slice(start, i + 1)
            try { return JSON.parse(slice) } catch { break }
          }
        }
      }
      start = s.indexOf(opener, start + 1)
    }
  }
  return undefined
}

/** Parse a model's JSON answer; accepts either a plain object or an array containing one object. */
export function parseModelJson(text) {
  let value = extractJsonValue(text, 'object')
  if (Array.isArray(value)) {
    value = value.find((item) => isPlainObject(item) && ('verdict' in item || 'tasks' in item))
      ?? value.find((item) => isPlainObject(item))
  }
  return isPlainObject(value) ? value : undefined
}

export function normalizeNewlines(s) {
  return String(s ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

export function fileExistsSync(p) {
  try { return existsSync(p) } catch { return false }
}

export function pathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
