import { beforeEach, describe, expect, test } from 'bun:test'
import { TtsBudget } from './tts-budget'

function makeRequest(body: unknown): Request {
  return new Request('https://do.internal/take', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** In-memory DurableObjectStorage mock. */
function makeStorage() {
  const data = new Map<string, unknown>()
  return {
    get: async (key: string) => data.get(key),
    put: async (key: string, value: unknown) => {
      data.set(key, value)
    },
    _data: data,
  }
}

function makeCtx() {
  const storage = makeStorage()
  return {
    storage,
    blockConcurrencyWhile: async (fn: () => Promise<void>) => {
      await fn()
    },
    _storage: storage,
  }
}

describe('TtsBudget', () => {
  let ctx: ReturnType<typeof makeCtx>
  let budget: TtsBudget

  beforeEach(() => {
    ctx = makeCtx()
    budget = new TtsBudget(ctx)
  })

  test('allows a request under the limit and reports remaining', async () => {
    const res = await budget.fetch(
      makeRequest({ key: 'tts:ip:1.2.3.4', limit: 200, windowSeconds: 86400 }),
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { allowed: boolean; remaining: number }
    expect(body.allowed).toBe(true)
    expect(body.remaining).toBe(199)
  })

  test('denies a request over the limit', async () => {
    for (let i = 0; i < 3; i++) {
      await budget.fetch(makeRequest({ key: 'k', limit: 3, windowSeconds: 60 }))
    }
    const res = await budget.fetch(
      makeRequest({ key: 'k', limit: 3, windowSeconds: 60 }),
    )
    const body = (await res.json()) as { allowed: boolean; remaining: number }
    expect(body.allowed).toBe(false)
    expect(body.remaining).toBe(0)
  })

  test('tracks keys independently', async () => {
    await budget.fetch(makeRequest({ key: 'a', limit: 1, windowSeconds: 60 }))
    const resA = await budget.fetch(makeRequest({ key: 'a', limit: 1, windowSeconds: 60 }))
    const resB = await budget.fetch(makeRequest({ key: 'b', limit: 1, windowSeconds: 60 }))
    expect(((await resA.json()) as { allowed: boolean }).allowed).toBe(false)
    expect(((await resB.json()) as { allowed: boolean }).allowed).toBe(true)
  })

  test('resets the count after the window elapses', async () => {
    const realNow = Date.now
    let now = 1_000_000
    Date.now = () => now
    try {
      await budget.fetch(makeRequest({ key: 'k', limit: 1, windowSeconds: 60 }))
      const denied = await budget.fetch(
        makeRequest({ key: 'k', limit: 1, windowSeconds: 60 }),
      )
      expect(((await denied.json()) as { allowed: boolean }).allowed).toBe(false)
      now += 61_000
      const allowed = await budget.fetch(
        makeRequest({ key: 'k', limit: 1, windowSeconds: 60 }),
      )
      expect(((await allowed.json()) as { allowed: boolean }).allowed).toBe(true)
    } finally {
      Date.now = realNow
    }
  })

  test('rejects a malformed body with 400', async () => {
    const res = await budget.fetch(makeRequest({ key: 'k' }))
    expect(res.status).toBe(400)
  })

  test('persists counters to storage so eviction does not reset them', async () => {
    await budget.fetch(makeRequest({ key: 'k', limit: 5, windowSeconds: 86400 }))
    await budget.fetch(makeRequest({ key: 'k', limit: 5, windowSeconds: 86400 }))
    // Simulate eviction: create a new instance from the same storage.
    const budget2 = new TtsBudget(ctx)
    const res = await budget2.fetch(
      makeRequest({ key: 'k', limit: 5, windowSeconds: 86400 }),
    )
    const body = (await res.json()) as { allowed: boolean; remaining: number }
    expect(body.allowed).toBe(true)
    expect(body.remaining).toBe(2)
  })

  test('denied requests do not increment the persisted count', async () => {
    await budget.fetch(makeRequest({ key: 'k', limit: 1, windowSeconds: 60 }))
    const denied = await budget.fetch(
      makeRequest({ key: 'k', limit: 1, windowSeconds: 60 }),
    )
    expect(((await denied.json()) as { allowed: boolean }).allowed).toBe(false)
    // A new instance from the same storage sees count=1, not count=2.
    const budget2 = new TtsBudget(ctx)
    const res = await budget2.fetch(
      makeRequest({ key: 'k', limit: 2, windowSeconds: 60 }),
    )
    const body = (await res.json()) as { allowed: boolean; remaining: number }
    expect(body.allowed).toBe(true)
    expect(body.remaining).toBe(0)
  })
})
