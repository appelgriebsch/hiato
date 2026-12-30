import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { isPackCachedLocally, loadPack, localPackCacheKey } from './load'

const originalFetch = globalThis.fetch
const originalTimeout = AbortSignal.timeout

function storageMock() {
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  })
}

function pack(lang: string, cefr: string) {
  return {
    version: 1,
    lang,
    cefr,
    license: 'CC0',
    attribution: [],
    lemmas: [{ word: 'CAT' }],
  }
}

beforeEach(() => {
  storageMock()
  Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true })
})

afterEach(() => {
  globalThis.fetch = originalFetch
  Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: originalTimeout })
  delete (globalThis.navigator as { onLine?: boolean }).onLine
})

describe('review pack loading regressions', () => {
  test('rejects a cached pack whose language and CEFR do not match its key', () => {
    localStorage.setItem(localPackCacheKey('en', 'a1'), JSON.stringify(pack('de', 'b2')))
    expect(isPackCachedLocally('en', 'a1')).toBe(false)
    expect(localStorage.getItem(localPackCacheKey('en', 'a1'))).toBeNull()
  })

  test('does not fall back to a mismatched offline cached pack', async () => {
    localStorage.setItem(localPackCacheKey('en', 'a2'), JSON.stringify(pack('de', 'b2')))
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: false })
    globalThis.fetch = (async () => {
      throw new Error('offline')
    }) as typeof fetch
    await expect(loadPack('en', 'a2')).rejects.toThrow('offline')
    expect(localStorage.getItem(localPackCacheKey('en', 'a2'))).toBeNull()
  })

  test('rejects a fetched pack whose language and CEFR do not match the request', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(pack('de', 'b2')), { status: 200 })) as typeof fetch
    await expect(loadPack('en', 'b1')).rejects.toThrow(/lang\/cefr|match/i)
  })

  test('bounds pack fetches with a three-second abort signal', async () => {
    let timeoutMs: number | undefined
    let requestSignal: AbortSignal | undefined
    let fetchCalls = 0
    Object.defineProperty(AbortSignal, 'timeout', {
      configurable: true,
      value: (ms: number) => {
        timeoutMs = ms
        return new AbortController().signal
      },
    })
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      fetchCalls += 1
      requestSignal = init?.signal ?? undefined
      throw new Error('stop')
    }) as typeof fetch
    await expect(loadPack('fr', 'a1')).rejects.toThrow('stop')
    expect(timeoutMs).toBe(3000)
    expect(requestSignal).toBeInstanceOf(AbortSignal)
    expect(fetchCalls).toBe(1)
  })
})
