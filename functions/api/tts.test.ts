import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { fallbackCounters, onRequestPost } from './tts'

const originalFetch = globalThis.fetch
const originalCaches = (globalThis as { caches?: unknown }).caches

const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00])
const MP3_BASE64 = btoa(String.fromCharCode(...MP3_BYTES))

type BudgetCall = {
  ipKey: string
  ipLimit: number
  globalKey: string
  globalLimit: number
  windowSeconds: number
}

type BudgetChecker = (call: BudgetCall) => Promise<boolean>

type StubEnv = {
  MISTRAL_API_KEY?: string
  TTS_BUDGET?: {
    idFromName: (name: string) => unknown
    get: (id: unknown) => {
      checkAndIncrementPair: (request: BudgetCall) => Promise<boolean>
    }
  }
}

function makeBudgetEnv(check: BudgetChecker) {
  const calls: BudgetCall[] = []
  const env: StubEnv = {
    MISTRAL_API_KEY: 'test-key',
    TTS_BUDGET: {
      idFromName: (name) => name,
      get: () => ({
        checkAndIncrementPair: async (request) => {
          calls.push(request)
          return check(request)
        },
      }),
    },
  }
  return { calls, env }
}

function makeContext(
  body: unknown,
  env: StubEnv = { MISTRAL_API_KEY: 'test-key' },
  ip = '203.0.113.7',
) {
  return {
    request: new Request('https://hiato.pages.dev/api/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify(body),
    }),
    env,
  }
}

function makeHeaderContext(headers: Record<string, string>) {
  return {
    request: new Request('https://hiato.pages.dev/api/tts', {
      method: 'POST',
      headers: { 'cf-connecting-ip': '203.0.113.7', ...headers },
      body: JSON.stringify({ lemma: 'hello', lang: 'en' }),
    }),
    env: { MISTRAL_API_KEY: 'test-key' },
  }
}

function stubUpstream(status: number, body: unknown) {
  const calls: { url: string; init: { body?: string; headers?: Record<string, string> } }[] = []
  globalThis.fetch = (async (input: unknown, init?: unknown) => {
    calls.push({
      url: String(input),
      init: init as { body?: string; headers?: Record<string, string> },
    })
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return calls
}

/** In-memory Cache API mock. Stores response bodies as text keyed by cache key. */
function installCacheMock() {
  const store = new Map<string, string>()
  const cache = {
    match: async (key: string) => {
      const body = store.get(key)
      if (body === undefined) return undefined
      return new Response(body)
    },
    put: async (key: string, response: Response) => {
      store.set(key, await response.text())
    },
  }
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    writable: true,
    value: { default: cache },
  })
  return store
}

function removeCacheMock() {
  if (originalCaches === undefined) {
    delete (globalThis as { caches?: unknown }).caches
  } else {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      writable: true,
      value: originalCaches,
    })
  }
}

beforeEach(() => {
  installCacheMock()
})

afterEach(() => {
  globalThis.fetch = originalFetch
  removeCacheMock()
  fallbackCounters.clear()
})

describe('POST /api/tts validation', () => {
  beforeEach(() => {
    globalThis.fetch = (async () => {
      throw new Error('upstream must not be called for invalid input')
    }) as typeof fetch
  })

  test('rejects a non-object body with 400', async () => {
    const res = await onRequestPost(makeContext('not-an-object'))
    expect(res.status).toBe(400)
  })

  test('rejects a missing lemma with 400', async () => {
    const res = await onRequestPost(makeContext({ lang: 'en' }))
    expect(res.status).toBe(400)
  })

  test('rejects an empty lemma with 400', async () => {
    const res = await onRequestPost(makeContext({ lemma: '   ', lang: 'en' }))
    expect(res.status).toBe(400)
  })

  test('rejects a lemma over 20 chars with 400', async () => {
    const res = await onRequestPost(
      makeContext({ lemma: 'a'.repeat(21), lang: 'en' }),
    )
    expect(res.status).toBe(400)
  })

  test('rejects a lemma with digits with 400', async () => {
    const res = await onRequestPost(makeContext({ lemma: 'abc123', lang: 'en' }))
    expect(res.status).toBe(400)
  })

  test('rejects a lemma with Voxtral markup injection with 400', async () => {
    const res = await onRequestPost(
      makeContext({ lemma: '[pause]', lang: 'en' }),
    )
    expect(res.status).toBe(400)
  })

  test('rejects an unsupported lang with 400', async () => {
    const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'xx' }))
    expect(res.status).toBe(400)
  })

  test('rejects a missing lang with 400', async () => {
    const res = await onRequestPost(makeContext({ lemma: 'hello' }))
    expect(res.status).toBe(400)
  })
})

describe('POST /api/tts request origin', () => {
  test('rejects cross-origin metadata before rate limiting or upstream fetch', async () => {
    const store = installCacheMock()
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeHeaderContext({
        'content-type': 'application/json',
        origin: 'https://attacker.example',
        'sec-fetch-site': 'cross-site',
      }),
    )
    expect(res.status).toBe(403)
    expect(store.size).toBe(0)
    expect(upstream).toHaveLength(0)
  })

  test('rejects a safelisted non-JSON content type before rate limiting', async () => {
    const store = installCacheMock()
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(makeHeaderContext({ 'content-type': 'text/plain' }))
    expect(res.status).toBe(415)
    expect(store.size).toBe(0)
    expect(upstream).toHaveLength(0)
  })

  test('allows same-origin JSON with a charset parameter', async () => {
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeHeaderContext({
        'content-type': 'application/json; charset=utf-8',
        origin: 'https://hiato.pages.dev',
        'sec-fetch-site': 'same-origin',
      }),
    )
    expect(res.status).toBe(200)
    expect(upstream).toHaveLength(1)
  })
})

describe('POST /api/tts upstream', () => {
  test('proxies to Mistral and returns audio/mpeg on success', async () => {
    const calls = stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('audio/mpeg')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const buf = new Uint8Array(await res.arrayBuffer())
    expect(buf).toEqual(MP3_BYTES)
    expect(calls.length).toBe(1)
    expect(calls[0].url).toBe('https://api.mistral.ai/v1/audio/speech')
    const sent = JSON.parse(calls[0].init.body ?? '{}') as Record<string, unknown>
    expect(sent.model).toBe('voxtral-mini-tts-3-1')
    expect(sent.input).toBe('hello')
    expect(sent.voice_id).toBe('voice_478')
    expect(sent.response_format).toBe('mp3')
    const headers = calls[0].init.headers ?? {}
    expect(headers.Authorization).toBe('Bearer test-key')
  })

  test('maps each pack language to its curated voice', async () => {
    const voices: Record<string, string> = {
      en: 'voice_478',
      de: 'voice_481',
      es: 'voice_483',
      pt: 'voice_480',
      fr: 'voice_592',
      it: 'voice_482',
    }
    for (const [lang, voice] of Object.entries(voices)) {
      const calls = stubUpstream(200, { audio_data: MP3_BASE64 })
      const res = await onRequestPost(
        makeContext({ lemma: 'wort', lang }, undefined, `10.0.1.${lang.length}`),
      )
      expect(res.status).toBe(200)
      const sent = JSON.parse(calls[0].init.body ?? '{}') as Record<string, unknown>
      expect(sent.voice_id).toBe(voice)
    }
  })

  test('returns 502 on upstream error without leaking details', async () => {
    stubUpstream(500, { error: 'secret upstream detail' })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res.status).toBe(502)
    const text = await res.text()
    expect(text).not.toContain('secret upstream detail')
  })

  test('returns 502 when the API key is missing', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, {}),
    )
    expect(res.status).toBe(502)
  })

  test('returns 504 on upstream timeout', async () => {
    globalThis.fetch = (async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    }) as typeof fetch
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res.status).toBe(504)
  })

  test('returns 502 when upstream sends invalid base64 audio_data', async () => {
    stubUpstream(200, { audio_data: '!!!not-valid-base64!!!' })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res.status).toBe(502)
  })
})

describe('POST /api/tts rate limiting', () => {
  test('returns 429 when the rate limit is exceeded', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    let lastStatus = 0
    for (let i = 0; i < 35; i++) {
      const res = await onRequestPost(
        makeContext({ lemma: 'hello', lang: 'en' }, undefined, '198.51.100.99'),
      )
      lastStatus = res.status
    }
    expect(lastStatus).toBe(429)
  })

  test('tracks IPs independently', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    // Exhaust the limit for one IP.
    for (let i = 0; i < 30; i++) {
      await onRequestPost(
        makeContext({ lemma: 'hello', lang: 'en' }, undefined, '192.0.2.1'),
      )
    }
    // Same IP is now blocked.
    const blocked = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, undefined, '192.0.2.1'),
    )
    expect(blocked.status).toBe(429)
    // A different IP is still allowed.
    const allowed = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, undefined, '192.0.2.2'),
    )
    expect(allowed.status).toBe(200)
  })

  test('fails open when the Cache API is unavailable', async () => {
    removeCacheMock()
    stubUpstream(200, { audio_data: MP3_BASE64 })
    // Without caches.default, the in-memory fallback still enforces the limit.
    // First 30 requests succeed, the 31st is rate-limited.
    let lastStatus = 0
    for (let i = 0; i < 35; i++) {
      const res = await onRequestPost(
        makeContext({ lemma: 'hello', lang: 'en' }, undefined, '198.51.100.1'),
      )
      lastStatus = res.status
    }
    expect(lastStatus).toBe(429)
  })

  test('in-memory fallback enforces limit when cache match throws', async () => {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      writable: true,
      value: {
        default: {
          match: async () => {
            throw new Error('cache unavailable')
          },
          put: async () => {},
        },
      },
    })
    stubUpstream(200, { audio_data: MP3_BASE64 })
    let lastStatus = 0
    for (let i = 0; i < 35; i++) {
      const res = await onRequestPost(
        makeContext({ lemma: 'hello', lang: 'en' }, undefined, '198.51.100.2'),
      )
      lastStatus = res.status
    }
    expect(lastStatus).toBe(429)
  })

  test('treats non-numeric cache body as zero (NaN guard)', async () => {
    // Poison the cache with a non-numeric body.
    const store = installCacheMock()
    store.set('https://ratelimit.internal/tts/203.0.113.7', 'NaN')
    stubUpstream(200, { audio_data: MP3_BASE64 })
    // First request should succeed (NaN treated as 0) and write back a valid entry.
    const res1 = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res1.status).toBe(200)
    // The cache should now contain a JSON entry with count=1, not 'NaN'.
    const entry1 = JSON.parse(store.get('https://ratelimit.internal/tts/203.0.113.7') ?? '{}') as { count: number }
    expect(entry1.count).toBe(1)
    // Second request reads count=1 and increments to 2.
    const res2 = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res2.status).toBe(200)
    const entry2 = JSON.parse(store.get('https://ratelimit.internal/tts/203.0.113.7') ?? '{}') as { count: number }
    expect(entry2.count).toBe(2)
  })

  test('treats empty cache body as zero (NaN guard)', async () => {
    const store = installCacheMock()
    store.set('https://ratelimit.internal/tts/203.0.113.7', '')
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res.status).toBe(200)
    const entry = JSON.parse(store.get('https://ratelimit.internal/tts/203.0.113.7') ?? '{}') as { count: number }
    expect(entry.count).toBe(1)
  })

  test('serializes concurrent same-IP requests at the limit boundary', async () => {
    const store = installCacheMock()
    // One slot left: counter at RATE_LIMIT - 1 = 29 (old bare-number format).
    store.set('https://ratelimit.internal/tts/203.0.113.50', '29')
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const [a, b] = await Promise.all([
      onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, '203.0.113.50')),
      onRequestPost(makeContext({ lemma: 'world', lang: 'en' }, undefined, '203.0.113.50')),
    ])
    const statuses = [a.status, b.status].sort()
    // Exactly one passes; the other sees the incremented counter and is blocked.
    expect(statuses).toEqual([200, 429])
    const entry = JSON.parse(store.get('https://ratelimit.internal/tts/203.0.113.50') ?? '{}') as { count: number }
    expect(entry.count).toBe(30)
  })

  test('treats negative cache count as zero (negative guard)', async () => {
    const store = installCacheMock()
    store.set('https://ratelimit.internal/tts/203.0.113.7', '-5')
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res.status).toBe(200)
    const entry = JSON.parse(store.get('https://ratelimit.internal/tts/203.0.113.7') ?? '{}') as { count: number }
    expect(entry.count).toBe(1)
  })

  test('fallback sweep only runs above threshold', async () => {
    removeCacheMock()
    stubUpstream(200, { audio_data: MP3_BASE64 })

    const originalDateNow = Date.now
    let mockNow = 0
    Date.now = () => mockNow

    try {
      // Fill the fallback map to exactly SWEEP_THRESHOLD (1000) entries at t=0.
      for (let i = 0; i < 1000; i++) {
        const ip = `10.1.${i >> 8}.${i & 0xff}`
        await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
      }
      expect(fallbackCounters.size).toBe(1000)

      // Advance past the 60s window — all 1000 entries are now stale.
      mockNow = 61_000

      // Map size is 1000, not > 1000, so no sweep. Stale entries remain.
      // The new IP gets a fresh entry; map grows to 1001.
      await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, '10.2.0.1'))
      expect(fallbackCounters.size).toBe(1001)
      expect(fallbackCounters.has('10.1.0.0')).toBe(true)

      // Map size is now 1001 > 1000, so the next request triggers a sweep.
      // All 1000 stale entries are removed. The entry for 10.2.0.1 (resetAt
      // in the future) survives. The new entry for 10.2.0.2 is then added.
      await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, '10.2.0.2'))
      expect(fallbackCounters.size).toBe(2)
      expect(fallbackCounters.has('10.1.0.0')).toBe(false)
      expect(fallbackCounters.has('10.2.0.1')).toBe(true)
      expect(fallbackCounters.has('10.2.0.2')).toBe(true)
    } finally {
      Date.now = originalDateNow
    }
  })
})

describe('POST /api/tts rate limiting — hardening', () => {
  test('rate limit is checked before body parsing — invalid requests consume budget', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const ip = '198.51.100.10'
    // Send 30 invalid requests (missing lemma). All should be 400.
    for (let i = 0; i < 30; i++) {
      const res = await onRequestPost(makeContext({ lang: 'en' }, undefined, ip))
      expect(res.status).toBe(400)
    }
    // The 31st request — even a valid one — should be 429.
    const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    expect(res.status).toBe(429)
  })

  test('rate limit is checked before body parsing — valid then invalid still 429', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const ip = '198.51.100.11'
    // Exhaust the limit with valid requests.
    for (let i = 0; i < 30; i++) {
      await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    }
    // An invalid request should also be 429, not 400.
    const res = await onRequestPost(makeContext({ lang: 'en' }, undefined, ip))
    expect(res.status).toBe(429)
  })

  test('rejects requests without cf-connecting-ip header', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const context = {
      request: new Request('https://hiato.pages.dev/api/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lemma: 'hello', lang: 'en' }),
      }),
      env: { MISTRAL_API_KEY: 'test-key' },
    }
    const res = await onRequestPost(context)
    expect(res.status).toBe(400)
  })

  test('429 response includes Retry-After header', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const ip = '198.51.100.12'
    for (let i = 0; i < 30; i++) {
      await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    }
    const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('60')
  })
})

describe('POST /api/tts fixed-window TTL', () => {
  let mockNow = 0
  let originalDateNow: typeof Date.now
  let store: Map<string, { body: string; writtenAt: number; ttlMs: number }>

  function installTtlCacheMock() {
    const store = new Map<string, { body: string; writtenAt: number; ttlMs: number }>()
    const cache = {
      match: async (key: string) => {
        const entry = store.get(key)
        if (!entry) return undefined
        if (mockNow >= entry.writtenAt + entry.ttlMs) {
          store.delete(key)
          return undefined
        }
        return new Response(entry.body)
      },
      put: async (key: string, response: Response) => {
        const cc = response.headers.get('cache-control') ?? ''
        const maxAge = /max-age=(\d+)/.exec(cc)
        const ttlMs = maxAge ? parseInt(maxAge[1], 10) * 1000 : 0
        store.set(key, { body: await response.text(), writtenAt: mockNow, ttlMs })
      },
    }
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      writable: true,
      value: { default: cache },
    })
    return store
  }

  beforeEach(() => {
    mockNow = 0
    originalDateNow = Date.now
    Date.now = () => mockNow
    store = installTtlCacheMock()
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ audio_data: MP3_BASE64 }), { status: 200 })
    ) as typeof fetch
  })

  afterEach(() => {
    Date.now = originalDateNow
  })

  test('counter resets after the fixed 60s window — steady user is never blocked', async () => {
    const ip = '10.0.0.2'
    // Make 1 request every 30s for 20 minutes (40 requests). A fixed 60s window
    // allows 30/min, so this user (2/min) should never be blocked.
    // With the sliding-TTL bug, the counter climbs to 30 after ~15 min and blocks.
    for (let i = 0; i < 40; i++) {
      mockNow = i * 30_000
      const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
      expect(res.status).toBe(200)
    }
  })

  test('counter resets at window boundary — burst then wait then burst again', async () => {
    const ip = '10.0.0.3'
    // Burn 30 requests at t=0.
    for (let i = 0; i < 30; i++) {
      const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
      expect(res.status).toBe(200)
    }
    // 31st at t=0 is blocked.
    const blocked = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    expect(blocked.status).toBe(429)
    // At t=30s (halfway through the window), still blocked.
    mockNow = 30_000
    const stillBlocked = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    expect(stillBlocked.status).toBe(429)
    // At t=61s (past the window), allowed again.
    mockNow = 61_000
    const allowed = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    expect(allowed.status).toBe(200)
  })

  test('backward compatible with old-format cache entries (plain number)', async () => {
    const ip = '10.0.0.4'
    // Poison with old-format entry: plain number, no JSON.
    store.set(`https://ratelimit.internal/tts/${ip}`, {
      body: '29',
      writtenAt: 0,
      ttlMs: 60_000,
    })
    stubUpstream(200, { audio_data: MP3_BASE64 })
    // One slot left. This request should succeed (count 29→30).
    const res1 = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    expect(res1.status).toBe(200)
    // Next request should be blocked (count is now 30).
    const res2 = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, undefined, ip))
    expect(res2.status).toBe(429)
  })
})

describe('POST /api/tts daily rate limiting', () => {
  const expectedCall = {
    ipKey: 'ip:203.0.113.7',
    ipLimit: 200,
    globalKey: 'global',
    globalLimit: 10000,
    windowSeconds: 86400,
  }

  test('enforces per-IP and global caps with one atomic Durable Object call', async () => {
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const { calls, env } = makeBudgetEnv(async () => false)
    const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, env))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('86400')
    expect(calls).toEqual([expectedCall])
    expect(upstream.length).toBe(0)
  })

  test('skips the daily cap when the binding is absent', async () => {
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }))
    expect(res.status).toBe(200)
    expect(upstream.length).toBe(1)
  })

  test('fails open when the Durable Object call fails', async () => {
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const { calls, env } = makeBudgetEnv(async () => {
      throw new Error('Durable Object unavailable')
    })
    const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, env))
    expect(res.status).toBe(200)
    expect(calls).toEqual([expectedCall])
    expect(upstream.length).toBe(1)
  })
})

describe('POST /api/tts security headers', () => {
  test('sets security headers on the response', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }),
    )
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })
})

describe('POST /api/tts daily cap validation ordering', () => {
  test('invalid body does not consume per-IP or global cap budget', async () => {
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const { calls, env } = makeBudgetEnv(async () => true)
    const res = await onRequestPost(makeContext({ lang: 'en' }, env))
    expect(res.status).toBe(400)
    expect(calls).toEqual([])
    expect(upstream).toHaveLength(0)
  })

  test('missing API key does not consume per-IP or global cap budget', async () => {
    const upstream = stubUpstream(200, { audio_data: MP3_BASE64 })
    const { calls, env } = makeBudgetEnv(async () => true)
    env.MISTRAL_API_KEY = undefined
    const res = await onRequestPost(makeContext({ lemma: 'hello', lang: 'en' }, env))
    expect(res.status).toBe(502)
    expect(calls).toEqual([])
    expect(upstream).toHaveLength(0)
  })
})
