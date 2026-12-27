import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { getPrefs, resetPrefsForTest, setPrefs } from './prefs'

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

function installFailingLocalStorageMock() {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
      removeItem: () => {},
      clear: () => {},
    },
  })
}

describe('prefs (localStorage)', () => {
  let mem: Map<string, string>

  beforeEach(() => {
    resetPrefsForTest()
    mem = installLocalStorageMock()
  })

  afterEach(() => {
    mem.clear()
    resetPrefsForTest()
  })

  test('returns null when unset', () => {
    expect(getPrefs()).toBeNull()
  })

  test('round-trips lang + cefr', () => {
    setPrefs({ lang: 'pt', cefr: 'b1' })
    expect(getPrefs()).toEqual({ lang: 'pt', cefr: 'b1' })
    setPrefs({ lang: 'en', cefr: 'c2' })
    expect(getPrefs()).toEqual({ lang: 'en', cefr: 'c2' })
  })

  test('rejects unknown lang/cefr', () => {
    localStorage.setItem(
      'hiato.prefs',
      JSON.stringify({ lang: 'nl', cefr: 'a1' }),
    )
    expect(getPrefs()).toBeNull()
    localStorage.setItem(
      'hiato.prefs',
      JSON.stringify({ lang: 'en', cefr: 'c3' }),
    )
    expect(getPrefs()).toBeNull()
  })

  test('rejects corrupt JSON', () => {
    localStorage.setItem('hiato.prefs', '{not json')
    expect(getPrefs()).toBeNull()
  })

  test('ignores a theme key and returns only lang and cefr', () => {
    localStorage.setItem(
      'hiato.prefs',
      JSON.stringify({ lang: 'de', cefr: 'b2', theme: 'dark' }),
    )
    expect(getPrefs()).toEqual({ lang: 'de', cefr: 'b2' })
  })

  test('setPrefs does not throw when localStorage.setItem fails', () => {
    installFailingLocalStorageMock()
    expect(() => setPrefs({ lang: 'en', cefr: 'a1' })).not.toThrow()
  })

  test('getPrefs returns in-memory value when persistence failed', () => {
    installFailingLocalStorageMock()
    setPrefs({ lang: 'fr', cefr: 'b2' })
    expect(getPrefs()).toEqual({ lang: 'fr', cefr: 'b2' })
  })

  test('getPrefs reads from localStorage after a successful write following a failure', () => {
    installFailingLocalStorageMock()
    setPrefs({ lang: 'de', cefr: 'c1' })
    expect(getPrefs()).toEqual({ lang: 'de', cefr: 'c1' })
    // Storage recovers — next write succeeds and reads from localStorage.
    mem = installLocalStorageMock()
    setPrefs({ lang: 'es', cefr: 'a2' })
    expect(getPrefs()).toEqual({ lang: 'es', cefr: 'a2' })
    expect(mem.get('hiato.prefs')).toBe(JSON.stringify({ lang: 'es', cefr: 'a2' }))
  })
})
