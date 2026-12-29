import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { onRequestPost } from './tts'

const originalFetch = globalThis.fetch

const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x00])
const MP3_BASE64 = btoa(String.fromCharCode(...MP3_BYTES))

type StubEnv = {
  MISTRAL_API_KEY?: string
  TTS_BUDGET?: { fetch: (req: Request) => Promise<Response> }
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

function allowAllBudget() {
  return {
    fetch: async () =>
      Response.json({ allowed: true, remaining: 100 }),
  }
}

afterEach(() => {
  globalThis.fetch = originalFetch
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

describe('POST /api/tts upstream', () => {
  test('proxies to Mistral and returns audio/mpeg on success', async () => {
    const calls = stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, {
        MISTRAL_API_KEY: 'test-key',
        TTS_BUDGET: allowAllBudget(),
      }),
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
        makeContext({ lemma: 'wort', lang }, {
          MISTRAL_API_KEY: 'test-key',
          TTS_BUDGET: allowAllBudget(),
        }),
      )
      expect(res.status).toBe(200)
      const sent = JSON.parse(calls[0].init.body ?? '{}') as Record<string, unknown>
      expect(sent.voice_id).toBe(voice)
    }
  })

  test('returns 502 on upstream error without leaking details', async () => {
    stubUpstream(500, { error: 'secret upstream detail' })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, {
        MISTRAL_API_KEY: 'test-key',
        TTS_BUDGET: allowAllBudget(),
      }),
    )
    expect(res.status).toBe(502)
    const text = await res.text()
    expect(text).not.toContain('secret upstream detail')
  })

  test('returns 502 when the API key is missing', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, { TTS_BUDGET: allowAllBudget() }),
    )
    expect(res.status).toBe(502)
  })

  test('returns 504 on upstream timeout', async () => {
    globalThis.fetch = (async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    }) as typeof fetch
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, {
        MISTRAL_API_KEY: 'test-key',
        TTS_BUDGET: allowAllBudget(),
      }),
    )
    expect(res.status).toBe(504)
  })
})

describe('POST /api/tts rate limiting', () => {
  test('returns 429 when the daily per-IP budget is exhausted', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const budget = {
      fetch: async (req: Request) => {
        const body = (await req.json()) as { key: string }
        if (body.key.startsWith('tts:ip:')) {
          return Response.json({ allowed: false, remaining: 0 })
        }
        return Response.json({ allowed: true, remaining: 100 })
      },
    }
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, {
        MISTRAL_API_KEY: 'test-key',
        TTS_BUDGET: budget,
      }),
    )
    expect(res.status).toBe(429)
  })

  test('returns 429 when the daily global budget is exhausted', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const budget = {
      fetch: async (req: Request) => {
        const body = (await req.json()) as { key: string }
        if (body.key === 'tts:global') {
          return Response.json({ allowed: false, remaining: 0 })
        }
        return Response.json({ allowed: true, remaining: 100 })
      },
    }
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, {
        MISTRAL_API_KEY: 'test-key',
        TTS_BUDGET: budget,
      }),
    )
    expect(res.status).toBe(429)
  })

  test('returns 429 when the burst limit is exceeded', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const env = { MISTRAL_API_KEY: 'test-key', TTS_BUDGET: allowAllBudget() }
    let lastStatus = 0
    for (let i = 0; i < 35; i++) {
      const res = await onRequestPost(
        makeContext({ lemma: 'hello', lang: 'en' }, env, '198.51.100.99'),
      )
      lastStatus = res.status
    }
    expect(lastStatus).toBe(429)
  })
})

describe('POST /api/tts security headers', () => {
  test('sets security headers on the response', async () => {
    stubUpstream(200, { audio_data: MP3_BASE64 })
    const res = await onRequestPost(
      makeContext({ lemma: 'hello', lang: 'en' }, {
        MISTRAL_API_KEY: 'test-key',
        TTS_BUDGET: allowAllBudget(),
      }),
    )
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
  })
})
