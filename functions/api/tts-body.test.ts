import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { fallbackCounters, onRequestPost } from './tts'

const originalFetch = globalThis.fetch
const originalCaches = (globalThis as { caches?: unknown }).caches

function context(body: string, ip: string, contentLength?: string) {
  const headers = new Headers({ 'content-type': 'application/json', 'cf-connecting-ip': ip })
  if (contentLength !== undefined) headers.set('content-length', contentLength)
  return {
    request: new Request('https://hiato.pages.dev/api/tts', { method: 'POST', headers, body }),
    env: { MISTRAL_API_KEY: 'test-key' },
  }
}

beforeEach(() => {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
        put: async (key: string, response: Response) => store.set(key, await response.text()),
      },
    },
  })
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ audio_data: btoa('audio') }), { status: 200 })) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: originalCaches })
  fallbackCounters.clear()
})

describe('review TTS request-body bounds', () => {
  test('rejects an oversized Content-Length with 413 before parsing', async () => {
    const res = await onRequestPost(context('{"lemma":"hello","lang":"en"}', '198.51.100.1', '4097'))
    expect(res.status).toBe(413)
  })

  test('rejects a streamed body over 4096 bytes without Content-Length', async () => {
    const body = JSON.stringify({ lemma: 'hello', lang: 'en', padding: 'x'.repeat(5000) })
    const res = await onRequestPost(context(body, '198.51.100.2'))
    expect(res.status).toBe(413)
  })
})
