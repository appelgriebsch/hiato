import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  CLOUD_SPEECH_STORAGE_KEY,
  CLOUD_SPEECH_TIMEOUT_MS,
  getCloudSpeechOn,
  setCloudSpeechOn,
  speakLemmaCloud,
  subscribeCloudSpeechChange,
} from './cloud-speech'

const g = globalThis as Record<string, unknown>
const savedGlobals = {
  window: g.window,
  localStorage: g.localStorage,
  fetch: g.fetch,
  HTMLAudioElement: g.HTMLAudioElement,
  Audio: g.Audio,
  navigator: g.navigator,
}

function restoreGlobals() {
  for (const [key, value] of Object.entries(savedGlobals)) {
    if (value === undefined) {
      delete g[key]
    } else {
      g[key] = value
    }
  }
}

function installLocalStorageMock() {
  const mem = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v)
      },
      removeItem: (k: string) => {
        mem.delete(k)
      },
      clear: () => {
        mem.clear()
      },
    },
  })
  return mem
}

type StorageListener = (e: { key: string | null }) => void
let storageListeners: Set<StorageListener>

function installWindowMock() {
  storageListeners = new Set()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      addEventListener: (type: string, fn: StorageListener) => {
        if (type === 'storage') storageListeners.add(fn)
      },
      removeEventListener: (type: string, fn: StorageListener) => {
        if (type === 'storage') storageListeners.delete(fn)
      },
    },
  })
}

function fireStorageEvent(key: string | null) {
  for (const fn of storageListeners) fn({ key })
}

beforeEach(() => {
  installLocalStorageMock()
  installWindowMock()
})

afterEach(() => {
  restoreGlobals()
})

describe('getCloudSpeechOn / setCloudSpeechOn', () => {
  test('defaults to off when storage is empty', () => {
    expect(getCloudSpeechOn()).toBe(false)
  })

  test('round-trips the on state through localStorage', () => {
    setCloudSpeechOn(true)
    expect(getCloudSpeechOn()).toBe(true)
    setCloudSpeechOn(false)
    expect(getCloudSpeechOn()).toBe(false)
  })

  test('stores the { v: 1, on } shape under hiato.cloud-speech', () => {
    const mem = installLocalStorageMock()
    setCloudSpeechOn(true)
    const raw = mem.get(CLOUD_SPEECH_STORAGE_KEY)
    expect(raw).toBeDefined()
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown>
    expect(parsed.v).toBe(1)
    expect(parsed.on).toBe(true)
  })

  test('reads storage on each call so another tab write is heard', () => {
    const mem = installLocalStorageMock()
    expect(getCloudSpeechOn()).toBe(false)
    mem.set(CLOUD_SPEECH_STORAGE_KEY, JSON.stringify({ v: 1, on: true }))
    expect(getCloudSpeechOn()).toBe(true)
  })

  test('ignores malformed storage values', () => {
    const mem = installLocalStorageMock()
    mem.set(CLOUD_SPEECH_STORAGE_KEY, 'not-json')
    expect(getCloudSpeechOn()).toBe(false)
    mem.set(CLOUD_SPEECH_STORAGE_KEY, JSON.stringify({ v: 2, on: true }))
    expect(getCloudSpeechOn()).toBe(false)
    mem.set(CLOUD_SPEECH_STORAGE_KEY, JSON.stringify({ v: 1, on: 'yes' }))
    expect(getCloudSpeechOn()).toBe(false)
  })

  test('falls back to in-memory value when localStorage write throws', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota exceeded')
        },
      },
    })
    setCloudSpeechOn(true)
    expect(getCloudSpeechOn()).toBe(true)
  })
})

describe('subscribeCloudSpeechChange', () => {
  test('fires when another tab writes the key', () => {
    let calls = 0
    const unsub = subscribeCloudSpeechChange(() => {
      calls += 1
    })
    fireStorageEvent(CLOUD_SPEECH_STORAGE_KEY)
    expect(calls).toBe(1)
    unsub()
    fireStorageEvent(CLOUD_SPEECH_STORAGE_KEY)
    expect(calls).toBe(1)
  })

  test('ignores writes to other keys', () => {
    let calls = 0
    subscribeCloudSpeechChange(() => {
      calls += 1
    })
    fireStorageEvent('hiato.sound')
    expect(calls).toBe(0)
  })
})

describe('speakLemmaCloud', () => {
  function installAudioMock(behavior: 'ok' | 'play-rejects' | 'error-event') {
    const played: string[] = []
    class MockAudio {
      src: string
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(src: string) {
        this.src = src
        played.push(src)
      }
      play() {
        if (behavior === 'play-rejects') {
          return Promise.reject(new Error('NotAllowedError'))
        }
        if (behavior === 'error-event') {
          setTimeout(() => this.onerror?.(), 0)
        } else {
          setTimeout(() => this.onended?.(), 0)
        }
        return Promise.resolve()
      }
    }
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: MockAudio,
    })
    return played
  }

  test('returns true and plays audio on success', async () => {
    const mp3 = new Uint8Array([1, 2, 3])
    globalThis.fetch = (async () =>
      new Response(mp3, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      })) as typeof fetch
    const played = installAudioMock('ok')
    const result = await speakLemmaCloud('hello', 'en')
    expect(result).toBe(true)
    expect(played.length).toBe(1)
    expect(played[0]).toContain('blob:')
  })

  test('posts the lemma and lang to /api/tts', async () => {
    const calls: { url: string; body: string }[] = []
    globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
      calls.push({ url: String(input), body: String(init?.body ?? '') })
      return new Response(new Uint8Array([1]), { status: 200 })
    }) as typeof fetch
    installAudioMock('ok')
    await speakLemmaCloud('wort', 'de')
    expect(calls.length).toBe(1)
    expect(calls[0].url).toBe('/api/tts')
    const sent = JSON.parse(calls[0].body) as Record<string, unknown>
    expect(sent.lemma).toBe('wort')
    expect(sent.lang).toBe('de')
  })

  test('returns false on network error without throwing', async () => {
    globalThis.fetch = (async () => {
      throw new Error('offline')
    }) as typeof fetch
    installAudioMock('ok')
    const result = await speakLemmaCloud('hello', 'en')
    expect(result).toBe(false)
  })

  test('returns false on non-OK response', async () => {
    globalThis.fetch = (async () =>
      new Response('rate limited', { status: 429 })) as typeof fetch
    installAudioMock('ok')
    const result = await speakLemmaCloud('hello', 'en')
    expect(result).toBe(false)
  })

  test('returns false when audio.play() rejects', async () => {
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    installAudioMock('play-rejects')
    const result = await speakLemmaCloud('hello', 'en')
    expect(result).toBe(false)
  })

  test('returns false when the audio element fires an error event', async () => {
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    installAudioMock('error-event')
    const result = await speakLemmaCloud('hello', 'en')
    expect(result).toBe(false)
  })

  test('sets navigator.audioSession.type to playback before play', async () => {
    const audioSession = { type: 'ambient' }
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: { audioSession },
    })
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    installAudioMock('ok')
    await speakLemmaCloud('hello', 'en')
    expect(audioSession.type).toBe('playback')
  })

  test('stale call does not clear activity for a newer call (generation guard)', async () => {
    const { subscribeSpeakActivity } = await import('./speech')
    const events: boolean[] = []
    const unsub = subscribeSpeakActivity((on) => events.push(on))

    // Call A: slow fetch that fails after call B has started.
    let resolveA: ((r: Response) => void) | null = null
    let callCount = 0
    globalThis.fetch = ((_input: unknown) => {
      callCount += 1
      if (callCount === 1) {
        // First call (A): returns a promise we control.
        return new Promise<Response>((resolve) => {
          resolveA = resolve
        })
      }
      // Second call (B): fast success.
      return Promise.resolve(
        new Response(new Uint8Array([1]), {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
        }),
      )
    }) as typeof fetch

    // Mock Audio: B plays and holds briefly, then ends.
    const audioInstances: { onended: (() => void) | null; onerror: (() => void) | null }[] = []
    const MockAudioHeld = function (_src: string) {
      const instance = {
        onended: null as (() => void) | null,
        onerror: null as (() => void) | null,
        play: () => Promise.resolve(),
      }
      audioInstances.push(instance)
      return instance
    }
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: MockAudioHeld,
    })

    try {
      // Start call A and let its fetch begin before queueing call B.
      const promiseA = speakLemmaCloud('hello', 'en')
      await new Promise((r) => setTimeout(r, 0))
      const promiseB = speakLemmaCloud('world', 'en')
      // B waits for A under the serialization guard.
      await new Promise((r) => setTimeout(r, 10))
      // A fails before B starts. A is stale and must not emit activity(false).
      resolveA?.(new Response('error', { status: 500 }))
      await promiseA
      await new Promise((r) => setTimeout(r, 0))
      // B is now playing. The last activity event must be `true` from B's
      // fetch start, not `false` from A's stale settle.
      const lastEvent = events[events.length - 1]
      expect(lastEvent).toBe(true)
      // Clean up B: fire onended so its promise resolves.
      audioInstances[0]?.onended?.()
      await promiseB
    } finally {
      unsub()
    }
  })
})

describe('speakLemmaCloud concurrency', () => {
  test('deduplicates repeated taps for the same lemma and language', async () => {
    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls += 1
      return new Response(new Uint8Array([1]), { status: 200 })
    }) as typeof fetch
    const instances: MockAudio[] = []
    class MockAudio {
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        instances.push(this)
      }
      play() {
        return Promise.resolve()
      }
    }
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: MockAudio,
    })

    const first = speakLemmaCloud('hello', 'en')
    const second = speakLemmaCloud('hello', 'en')
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const instance of instances) instance.onended?.()
    await Promise.all([first, second])

    expect(fetchCalls).toBe(1)
    expect(instances).toHaveLength(1)
  })

  test('serializes different lemmas instead of overlapping playback', async () => {
    const resolvers: ((response: Response) => void)[] = []
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        resolvers.push(resolve)
      })) as typeof fetch
    const instances: MockAudio[] = []
    let active = 0
    let maxActive = 0
    class MockAudio {
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      finished = false
      constructor() {
        instances.push(this)
      }
      play() {
        active += 1
        maxActive = Math.max(maxActive, active)
        return Promise.resolve()
      }
      finish() {
        if (this.finished) return
        this.finished = true
        active -= 1
        this.onended?.()
      }
    }
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: MockAudio,
    })

    const first = speakLemmaCloud('hello', 'en')
    const second = speakLemmaCloud('world', 'en')
    await new Promise((resolve) => setTimeout(resolve, 0))
    const initialFetchCalls = resolvers.length
    for (const resolve of resolvers.splice(0)) {
      resolve(new Response(new Uint8Array([1]), { status: 200 }))
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    const overlap = maxActive
    instances[0]?.finish()
    await first
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const resolve of resolvers.splice(0)) {
      resolve(new Response(new Uint8Array([1]), { status: 200 }))
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const instance of instances) instance.finish()
    await second

    expect(initialFetchCalls).toBe(1)
    expect(overlap).toBe(1)
  })
})

describe('speakLemmaCloud timeouts', () => {
  test('aborts a stalled fetch and releases the queue', async () => {
    const originalTimeout = AbortSignal.timeout
    const realSetTimeout = globalThis.setTimeout
    let timeoutMs: number | undefined
    let fetchCalls = 0
    AbortSignal.timeout = ((ms: number) => {
      timeoutMs = ms
      const controller = new AbortController()
      realSetTimeout(() => controller.abort(), 0)
      return controller.signal
    }) as typeof AbortSignal.timeout
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      fetchCalls += 1
      const signal = init?.signal
      if (!signal) throw new Error('missing abort signal')
      return await new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        })
      })
    }) as typeof fetch

    try {
      const first = speakLemmaCloud('hello', 'en')
      expect(await first).toBe(false)
      const second = speakLemmaCloud('world', 'en')
      expect(await second).toBe(false)
      expect(fetchCalls).toBe(2)
      expect(timeoutMs).toBe(CLOUD_SPEECH_TIMEOUT_MS)
    } finally {
      AbortSignal.timeout = originalTimeout
    }
  })

  test('times out stalled playback and pauses the audio', async () => {
    const realSetTimeout = globalThis.setTimeout
    let watchdog: (() => void) | undefined
    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      if (ms === CLOUD_SPEECH_TIMEOUT_MS) {
        watchdog = fn
        return 1
      }
      return realSetTimeout(fn, ms)
    }) as unknown as typeof setTimeout
    globalThis.fetch = (async () => new Response(new Uint8Array([1]), { status: 200 })) as typeof fetch
    let paused = false
    class MockAudio {
      onended: (() => void) | null = null
      onerror: (() => void) | null = null
      play() {
        return Promise.resolve()
      }
      pause() {
        paused = true
      }
    }
    Object.defineProperty(globalThis, 'Audio', {
      configurable: true,
      writable: true,
      value: MockAudio,
    })

    try {
      const pending = speakLemmaCloud('hello', 'en')
      for (let index = 0; index < 10 && !watchdog; index += 1) await Promise.resolve()
      expect(watchdog).toBeDefined()
      watchdog!()
      expect(await pending).toBe(false)
      expect(paused).toBe(true)
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  })
})
