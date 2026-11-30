/**
 * Fixed-window rate limiter with an Upstash Redis backend.
 *
 * When UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are set, counts live in
 * Upstash Redis, so the limit holds across every Vercel server instance.
 * Without them (or if Upstash errors) each instance counts on its own, which on
 * Vercel does little; /api/admin/config-check reports which one is in use.
 *
 * Every limiter has its own name, so its counter is its own. They used to share
 * one key per user: ten Help-chat messages used up the invite limit, and the
 * counter's expiry came from whichever limiter touched it first.
 *
 * Usage:
 *   const limit = rateLimit({ name: 'thing', windowMs: 60_000, max: 30 })
 *   const { ok } = await limit(identifier)
 */

interface RateLimitOptions {
  /** Unique per limiter; part of the counter key. */
  name: string
  /** Window size in ms (default 60 000 = 1 minute) */
  windowMs?: number
  /** Max requests per window per identifier (default 30) */
  max?: number
}

interface RateLimitResult {
  ok:        boolean
  remaining: number
  resetAt:   number
}

export function rateLimitKey(name: string, identifier: string): string {
  return `rl:${name}:${identifier}`
}

// ── Upstash Redis backend ─────────────────────────────────────────────────────

/**
 * Env values as pasted from the Upstash ".env" tab can carry quotes, spaces or
 * the whole `NAME=value` line. Take just the value.
 */
export function cleanEnvValue(raw: string | undefined, name: string): string {
  let v = (raw ?? '').trim()
  if (v.startsWith(`${name}=`)) v = v.slice(name.length + 1).trim()
  v = v.replace(/^["']|["']$/g, '').trim()
  return v
}
const upstashUrl   = () => cleanEnvValue(process.env.UPSTASH_REDIS_REST_URL, 'UPSTASH_REDIS_REST_URL').replace(/\/$/, '')
const upstashToken = () => cleanEnvValue(process.env.UPSTASH_REDIS_REST_TOKEN, 'UPSTASH_REDIS_REST_TOKEN')

async function redisCheck(key: string, windowMs: number, max: number): Promise<RateLimitResult> {
  const url   = upstashUrl()
  const token = upstashToken()
  const now   = Date.now()
  const win   = Math.max(1, Math.floor(windowMs / 1000)) // Redis TTL in seconds

  // INCR + EXPIRE in one round trip; NX sets the TTL only when the key is new.
  const res = await fetch(`${url}/pipeline`, {
    method:  'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([
      ['INCR', key],
      ['EXPIRE', key, win, 'NX'],
    ]),
  })
  if (!res.ok) throw new Error(`Upstash error ${res.status}`)

  const out = await res.json() as { result?: number; error?: string }[]
  if (!Array.isArray(out) || out[0]?.error || typeof out[0]?.result !== 'number') {
    throw new Error(`Upstash bad reply ${JSON.stringify(out).slice(0, 120)}`)
  }
  const count = out[0].result
  return { ok: count <= max, remaining: Math.max(0, max - count), resetAt: now + windowMs }
}

// ── In-memory fallback ────────────────────────────────────────────────────────

const store = new Map<string, number[]>()

if (typeof globalThis !== 'undefined' && typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now()
    store.forEach((timestamps, key) => {
      if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] > 30 * 60_000) {
        store.delete(key)
      }
    })
  }, 5 * 60_000)
}

function memoryCheck(key: string, windowMs: number, max: number): RateLimitResult {
  const now  = Date.now()
  const hits = (store.get(key) ?? []).filter(t => now - t < windowMs)
  hits.push(now)
  store.set(key, hits)
  return {
    ok:        hits.length <= max,
    remaining: Math.max(0, max - hits.length),
    resetAt:   hits.length > 0 ? hits[0] + windowMs : now + windowMs,
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

const isRedisConfigured = () => !!(upstashUrl() && upstashToken())

export function rateLimit(options: RateLimitOptions) {
  const windowMs = options.windowMs ?? 60_000
  const max      = options.max      ?? 30

  return async function check(identifier: string): Promise<RateLimitResult> {
    const key = rateLimitKey(options.name, identifier)
    if (isRedisConfigured()) {
      try {
        return await redisCheck(key, windowMs, max)
      } catch (e) {
        console.warn('[rate-limit] Upstash error, falling back to memory:', e)
      }
    }
    return memoryCheck(key, windowMs, max)
  }
}

/**
 * Enough to tell WHICH database and token the deployment uses, without the
 * secret: the endpoint host, and the token's first 4 characters and length.
 */
export function upstashFingerprint(): { endpoint: string | null; token: string | null } {
  const url = upstashUrl(), token = upstashToken()
  let endpoint: string | null = null
  try { endpoint = url ? new URL(url).host : null } catch { endpoint = 'not a valid URL' }
  return { endpoint, token: token ? `${token.slice(0, 4)}… (${token.length} characters)` : null }
}

/**
 * Whether limits are shared across servers right now. Runs the same INCR +
 * EXPIRE the limiter does (a PING also succeeds with a read-only token, which
 * cannot count). Never returns the URL or token.
 */
export async function rateLimitBackend(): Promise<'upstash' | 'memory (Upstash not configured)' | string> {
  if (!isRedisConfigured()) return 'memory (Upstash not configured)'
  try {
    const key = rateLimitKey('config-check', 'probe')
    const res = await fetch(`${upstashUrl()}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${upstashToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([['INCR', key], ['EXPIRE', key, 60, 'NX']]),
      cache: 'no-store',
    })
    const body = await res.json().catch(() => null) as { result?: unknown; error?: string }[] | { error?: string } | null
    const step = Array.isArray(body) ? body.find(s => s?.error) : null
    if (res.ok && Array.isArray(body) && !step && typeof body[0]?.result === 'number') return 'upstash'
    const err = step?.error ?? (!Array.isArray(body) ? body?.error : undefined)
    const hint = /NOPERM|readonly|read only/i.test(err ?? '') ? ' — this is the READ-ONLY token; use the standard one' : ''
    return `memory (Upstash answered ${res.status}${err ? `: ${err.slice(0, 80)}` : ''}${hint})`
  } catch (e) {
    return `memory (Upstash unreachable: ${(e as Error).message.slice(0, 80)})`
  }
}

/** Expensive or mutating endpoints (20 req/min) */
export const importLimiter = rateLimit({ name: 'import', windowMs: 60_000, max: 20 })

/** General API limiter (120 req/min) */
export const apiLimiter    = rateLimit({ name: 'api', windowMs: 60_000, max: 120 })

/** Support chat — every message is a paid model call (15/min per user) */
export const chatLimiter   = rateLimit({ name: 'chat', windowMs: 60_000, max: 15 })

/** Invites — sends mail to addresses we don't control (10/min per user) */
export const inviteLimiter = rateLimit({ name: 'invite', windowMs: 60_000, max: 10 })

/** Unauthenticated endpoints, keyed by IP (60/min) */
export const publicLimiter = rateLimit({ name: 'public', windowMs: 60_000, max: 60 })
