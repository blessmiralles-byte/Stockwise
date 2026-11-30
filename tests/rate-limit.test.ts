import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Fresh module per test so the in-memory store and env reads start clean.
async function load() {
  vi.resetModules()
  return await import('@/lib/rate-limit')
}

const ENV = { ...process.env }
afterEach(() => { process.env = { ...ENV }; vi.unstubAllGlobals() })

describe('without Upstash (memory)', () => {
  beforeEach(() => { delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN })

  it('stops at the limit', async () => {
    const { rateLimit } = await load()
    const limit = rateLimit({ name: 't', windowMs: 60_000, max: 3 })
    const res = []
    for (let i = 0; i < 4; i++) res.push((await limit('u1')).ok)
    expect(res).toEqual([true, true, true, false])
  })

  it('keeps a separate counter per limiter (chat no longer uses up invites)', async () => {
    const { rateLimit } = await load()
    const chat   = rateLimit({ name: 'chat',   max: 2 })
    const invite = rateLimit({ name: 'invite', max: 2 })
    await chat('u1'); await chat('u1')
    expect((await chat('u1')).ok).toBe(false)
    expect((await invite('u1')).ok).toBe(true)
  })

  it('says Upstash is not configured', async () => {
    const { rateLimitBackend } = await load()
    expect(await rateLimitBackend()).toBe('memory (Upstash not configured)')
  })
})

describe('pasted values', () => {
  it('drops quotes, spaces and a pasted NAME= prefix', async () => {
    const { cleanEnvValue } = await load()
    expect(cleanEnvValue(' "abc123" \n', 'X')).toBe('abc123')
    expect(cleanEnvValue('UPSTASH_REDIS_REST_TOKEN="abc123"', 'UPSTASH_REDIS_REST_TOKEN')).toBe('abc123')
    expect(cleanEnvValue("'https://x.upstash.io'", 'U')).toBe('https://x.upstash.io')
    expect(cleanEnvValue(undefined, 'X')).toBe('')
  })
})

describe('with Upstash', () => {
  beforeEach(() => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://example.upstash.io/'
    process.env.UPSTASH_REDIS_REST_TOKEN = 'tok'
  })

  it('reads the real pipeline reply ([{result}, {result}]) and namespaces the key', async () => {
    let count = 0
    const calls: any[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) })
      count++
      return new Response(JSON.stringify([{ result: count }, { result: 1 }]), { status: 200 })
    }))
    const { rateLimit } = await load()
    const limit = rateLimit({ name: 'chat', windowMs: 60_000, max: 2 })
    const res = [(await limit('u1')).ok, (await limit('u1')).ok, (await limit('u1')).ok]
    expect(res).toEqual([true, true, false])
    expect(calls[0].url).toBe('https://example.upstash.io/pipeline')
    expect(calls[0].body).toEqual([['INCR', 'rl:chat:u1'], ['EXPIRE', 'rl:chat:u1', 60, 'NX']])
  })

  it('falls back to memory when Upstash errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"WRONGPASS"}', { status: 401 })))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { rateLimit } = await load()
    const limit = rateLimit({ name: 'x', max: 1 })
    expect((await limit('u1')).ok).toBe(true)
    expect((await limit('u1')).ok).toBe(false)
  })

  it('reports whether Upstash can actually count', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"result":1},{"result":1}]', { status: 200 })))
    expect(await (await load()).rateLimitBackend()).toBe('upstash')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"WRONGPASS invalid password"}', { status: 401 })))
    expect(await (await load()).rateLimitBackend()).toMatch(/^memory \(Upstash answered 401: WRONGPASS/)
  })

  it('spots a read-only token (ping works, counting does not)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      '[{"error":"NOPERM this user has no permissions to run the \'incr\' command"},{"error":"NOPERM"}]', { status: 200 })))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = await load()
    expect(await m.rateLimitBackend()).toMatch(/READ-ONLY token/)
    // And the limiter itself falls back rather than counting wrongly.
    const limit = m.rateLimit({ name: 'ro', max: 1 })
    expect((await limit('u')).ok).toBe(true)
    expect((await limit('u')).ok).toBe(false)
  })
})
