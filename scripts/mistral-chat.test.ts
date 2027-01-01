import { describe, expect, test } from 'bun:test'
import { MISTRAL_MODEL, mistralChat, readMistralKey, resetMistralChatQuirks } from './mistral-chat'

const originalFetch = globalThis.fetch
const originalSleep = Bun.sleep

type StubResponse = { status: number; body?: unknown }

function stubFetch(responses: StubResponse[]): { calls: string[]; bodies: string[] } {
  const calls: string[] = []
  const bodies: string[] = []
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    calls.push(String(input))
    bodies.push(String(init?.body ?? ''))
    const r = responses.shift()
    if (!r) throw new Error('unexpected extra fetch call')
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status })
  }) as typeof fetch
  return { calls, bodies }
}

function stubSleep(): void {
  ;(Bun as unknown as { sleep: unknown }).sleep = async () => {}
}

function restoreGlobals(): void {
  globalThis.fetch = originalFetch
  ;(Bun as unknown as { sleep: unknown }).sleep = originalSleep
}

const OK = {
  status: 200,
  body: { choices: [{ message: { content: '{"A": ["b"]}' } }] },
}

describe('readMistralKey', () => {
  test('returns MISTRAL_API_KEY when set, null otherwise', () => {
    const originalKey = process.env.MISTRAL_API_KEY
    delete process.env.MISTRAL_API_KEY
    try {
      expect(readMistralKey()).toBeNull()
      process.env.MISTRAL_API_KEY = 'test-key'
      expect(readMistralKey()).toBe('test-key')
    } finally {
      if (originalKey !== undefined) {
        process.env.MISTRAL_API_KEY = originalKey
      } else {
        delete process.env.MISTRAL_API_KEY
      }
      restoreGlobals()
    }
  })
})

describe('mistralChat', () => {
  test('posts MISTRAL_MODEL to api.mistral.ai and returns the first choice', async () => {
    try {
      const { calls, bodies } = stubFetch([OK])
      const content = await mistralChat('k', 'sys', 'prompt', 0.2)
      expect(content).toBe('{"A": ["b"]}')
      expect(calls).toEqual(['https://api.mistral.ai/v1/chat/completions'])
      const sent = JSON.parse(bodies[0]) as {
        model: string
        temperature: number
        messages: unknown
      }
      expect(sent.model).toBe(MISTRAL_MODEL)
      expect(sent.temperature).toBe(0.2)
      expect(sent.messages).toEqual([
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'prompt' },
      ])
      expect('top_p' in sent).toBe(false)
    } finally {
      restoreGlobals()
    }
  })

  test('greedy sampling (temperature 0) sends top_p 1 — API error 3054 otherwise', async () => {
    try {
      const { bodies } = stubFetch([OK])
      await mistralChat('k', 'sys', 'prompt', 0)
      const sent = JSON.parse(bodies[0]) as { temperature: number; top_p?: number }
      expect(sent.temperature).toBe(0)
      expect(sent.top_p).toBe(1)
    } finally {
      restoreGlobals()
    }
  })

  test('content returned as an array of blocks is joined to a string (run 43104173938)', async () => {
    try {
      stubFetch([
        {
          status: 200,
          body: {
            choices: [
              {
                message: {
                  content: [
                    { type: 'text', text: 'PASS' },
                    { type: 'text', text: ' — A1 ok.' },
                  ],
                },
              },
            ],
          },
        },
      ])
      const content = await mistralChat('k', 'sys', 'prompt', 0)
      expect(content).toBe('PASS — A1 ok.')
      expect(typeof content).toBe('string')
    } finally {
      restoreGlobals()
    }
  })

  test('backs off and retries on 429', async () => {
    try {
      stubSleep()
      const { calls } = stubFetch([{ status: 429 }, { status: 429 }, OK])
      const content = await mistralChat('k', 'sys', 'prompt', 0.2)
      expect(content).toBe('{"A": ["b"]}')
      expect(calls.length).toBe(3)
    } finally {
      restoreGlobals()
    }
  })

  test('backs off and retries when fetch rejects (e.g. AbortSignal TimeoutError, run 43198026054)', async () => {
    try {
      stubSleep()
      const timeout = new DOMException('The operation timed out.', 'TimeoutError')
      let calls = 0
      globalThis.fetch = (async () => {
        calls++
        if (calls < 3) throw timeout
        return new Response(JSON.stringify(OK.body), { status: 200 })
      }) as typeof fetch
      const content = await mistralChat('k', 'sys', 'prompt', 0.2)
      expect(content).toBe('{"A": ["b"]}')
      expect(calls).toBe(3)
    } finally {
      restoreGlobals()
    }
  })

  test('rethrows a fetch rejection after 5 exhausted attempts', async () => {
    try {
      stubSleep()
      const timeout = new DOMException('The operation timed out.', 'TimeoutError')
      let calls = 0
      globalThis.fetch = (async () => {
        calls++
        throw timeout
      }) as typeof fetch
      let err: unknown
      try {
        await mistralChat('k', 'sys', 'prompt', 0.2)
      } catch (e) {
        err = e
      }
      expect(err).toBe(timeout)
      expect(calls).toBe(5)
    } finally {
      restoreGlobals()
    }
  })

  test('throws after 5 exhausted 429 retries', async () => {
    try {
      stubSleep()
      const { calls } = stubFetch(Array(5).fill({ status: 429 }))
      let err: unknown
      try {
        await mistralChat('k', 'sys', 'prompt', 0.2)
      } catch (e) {
        err = e
      }
      expect((err as Error).message).toBe('Mistral API 429: retries exhausted')
      expect(calls.length).toBe(5)
    } finally {
      restoreGlobals()
    }
  })

  test('backs off and retries on transient 5xx (run 43222663925 answered 502)', async () => {
    try {
      stubSleep()
      const { calls } = stubFetch([{ status: 502 }, { status: 503 }, OK])
      const content = await mistralChat('k', 'sys', 'prompt', 0.2)
      expect(content).toBe('{"A": ["b"]}')
      expect(calls.length).toBe(3)
    } finally {
      restoreGlobals()
    }
  })

  test('throws after 5 exhausted 5xx retries', async () => {
    try {
      stubSleep()
      const { calls } = stubFetch(Array(5).fill({ status: 502, body: { error: 'upstream' } }))
      let err: unknown
      try {
        await mistralChat('k', 'sys', 'prompt', 0.2)
      } catch (e) {
        err = e
      }
      expect((err as Error).message).toBe('Mistral API 502: retries exhausted')
      expect(calls.length).toBe(5)
    } finally {
      restoreGlobals()
    }
  })

  test('throws on deliberate 4xx errors without retrying', async () => {
    try {
      const { calls } = stubFetch([{ status: 400, body: { error: 'boom' } }])
      let err: unknown
      try {
        await mistralChat('k', 'sys', 'prompt', 0.2)
      } catch (e) {
        err = e
      }
      expect((err as Error).message).toContain('Mistral API 400')
      expect(calls.length).toBe(1)
    } finally {
      restoreGlobals()
    }
  })

  test('reasoning models (error 3051) retry once without temperature, then omit it from the start', async () => {
    try {
      resetMistralChatQuirks()
      const reject = {
        status: 400,
        body: {
          message: 'temperature is controlled by reasoning_effort for this model; omit it or use 1.0.',
          code: '3051',
        },
      }
      const { bodies } = stubFetch([reject, OK, OK])
      const content = await mistralChat('k', 'sys', 'prompt', 0)
      expect(content).toBe('{"A": ["b"]}')
      // First request still carried the caller's temperature + top_p …
      const first = JSON.parse(bodies[0]) as { temperature?: number; top_p?: number }
      expect(first.temperature).toBe(0)
      expect(first.top_p).toBe(1)
      // … the retry omits both …
      const second = JSON.parse(bodies[1]) as { temperature?: number; top_p?: number }
      expect('temperature' in second).toBe(false)
      expect('top_p' in second).toBe(false)
      // … and the quirk is remembered: the next call omits temperature upfront.
      await mistralChat('k', 'sys', 'prompt', 0.7)
      const third = JSON.parse(bodies[2]) as { temperature?: number; top_p?: number }
      expect('temperature' in third).toBe(false)
      expect('top_p' in third).toBe(false)
    } finally {
      resetMistralChatQuirks()
      restoreGlobals()
    }
  })

  test('concurrent in-flight calls retry without temperature after a sibling learns the 3051 quirk (mapPool crash)', async () => {
    try {
      resetMistralChatQuirks()
      // Answer 3051 for any body that still carries temperature, OK otherwise —
      // mimics N concurrent requests all sent with temperature before the first
      // 400 taught the quirk (example-sentences runs MISTRAL_CONCURRENCY = 4).
      const bodies: string[] = []
      globalThis.fetch = (async (_input: unknown, init?: { body?: unknown }) => {
        const body = String(init?.body ?? '')
        bodies.push(body)
        const sent = JSON.parse(body) as { temperature?: number }
        if ('temperature' in sent) {
          return new Response(
            JSON.stringify({
              message: 'temperature is controlled by reasoning_effort for this model; omit it or use 1.0.',
              code: '3051',
            }),
            { status: 400 },
          )
        }
        return new Response(JSON.stringify(OK.body), { status: 200 })
      }) as typeof fetch
      const [a, b] = await Promise.all([
        mistralChat('k', 'sys', 'prompt-a', 0),
        mistralChat('k', 'sys', 'prompt-b', 0),
      ])
      expect(a).toBe('{"A": ["b"]}')
      expect(b).toBe('{"A": ["b"]}')
      // Both first requests carried temperature (sent before the quirk was
      // learned) … and both retries omitted it. The old code threw
      // MistralHttpError from the sibling whose 400 arrived after the flag was set.
      expect(bodies.length).toBe(4)
      const sent = bodies.map((b) => JSON.parse(b) as { temperature?: number })
      expect('temperature' in sent[0]!).toBe(true)
      expect('temperature' in sent[1]!).toBe(true)
      expect('temperature' in sent[2]!).toBe(false)
      expect('temperature' in sent[3]!).toBe(false)
    } finally {
      resetMistralChatQuirks()
      restoreGlobals()
    }
  })

  test('a 3051 received while already omitting temperature throws instead of retry-looping', async () => {
    try {
      resetMistralChatQuirks()
      const reject = {
        status: 400,
        body: {
          message: 'temperature is controlled by reasoning_effort for this model; omit it or use 1.0.',
          code: '3051',
        },
      }
      stubFetch([reject, OK])
      await mistralChat('k', 'sys', 'prompt', 0) // learns the quirk
      // The API (wrongly) 3051s even a temperature-less request: fail fast.
      const { calls } = stubFetch([reject])
      let err: unknown
      try {
        await mistralChat('k', 'sys', 'prompt', 0)
      } catch (e) {
        err = e
      }
      expect((err as Error).message).toContain('Mistral API 400')
      expect(calls.length).toBe(1)
    } finally {
      resetMistralChatQuirks()
      restoreGlobals()
    }
  })

  test('a 400 that only mentions temperature (no reasoning_effort) still throws without retrying', async () => {
    try {
      resetMistralChatQuirks()
      const { calls } = stubFetch([{ status: 400, body: { message: 'temperature out of range' } }])
      let err: unknown
      try {
        await mistralChat('k', 'sys', 'prompt', 0.2)
      } catch (e) {
        err = e
      }
      expect((err as Error).message).toContain('Mistral API 400')
      expect(calls.length).toBe(1)
    } finally {
      resetMistralChatQuirks()
      restoreGlobals()
    }
  })
})
