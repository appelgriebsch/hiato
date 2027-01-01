import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { fillOnlyIpa, gateFamilyEntry, mergeFamily, mistralFallback, toSlashIpa } from './lemma-extras'
import { installFixtureSpellersFromDir, resetDicts } from './lang-membership'
import { nfcUpper } from './lemma-denylist'
import { FAMILY_MAX } from '../src/packs/schema'

describe('lemma-extras toSlashIpa (wiktextract broad [..] -> narrow /../, ADR 0055)', () => {
  test('rewrites brackets to slashes', () => {
    expect(toSlashIpa('[ha\u028as]')).toBe('/ha\u028as/')
  })

  test('keeps the slash form unchanged', () => {
    expect(toSlashIpa('/\u02c8\u00e6k\u0283\u0259n/')).toBe('/\u02c8\u00e6k\u0283\u0259n/')
  })

  test('normalizes NFC and trims whitespace', () => {
    expect(toSlashIpa(' [kafe\u0301] ')).toBe('/kaf\u00e9/')
  })

  test('leaves other forms untouched', () => {
    expect(toSlashIpa('ha\u028as')).toBe('ha\u028as')
  })
})

const originalFetch = globalThis.fetch

function stubMistralReply(content: string): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch
}

describe('lemma-extras fillOnlyIpa (ADR 0074 — never overwrite a shipped ipa)', () => {
  test('keeps the shipped ipa when the extract differs', () => {
    expect(fillOnlyIpa('/haʊs/', '/haws/')).toBe('/haʊs/')
  })

  test('fills a missing ipa from the extract', () => {
    expect(fillOnlyIpa(undefined, '/haʊs/')).toBe('/haʊs/')
  })

  test('returns undefined when both are missing', () => {
    expect(fillOnlyIpa(undefined, undefined)).toBeUndefined()
  })

  test('keeps the shipped ipa when the extract has nothing', () => {
    expect(fillOnlyIpa('/haʊs/', undefined)).toBe('/haʊs/')
  })
})

describe('lemma-extras mergeFamily (#426 — never shrink a passing family)', () => {
  beforeAll(() => installFixtureSpellersFromDir())
  afterAll(() => resetDicts())

  test('keeps every passing existing member and fills from the extract up to FAMILY_MAX', () => {
    // fixture en words: hello world hotel computer email Dad
    const merged = mergeFamily('HOTEL', ['world'], ['hello', 'world', 'computer'], 'en')
    expect(merged).toEqual(['world', 'hello', 'computer'])
  })

  test('a longer passing existing family is never overwritten by a shorter extract', () => {
    const merged = mergeFamily('HOTEL', ['world', 'hello', 'computer'], ['hello'], 'en')
    expect(merged).toEqual(['world', 'hello', 'computer'])
  })

  test('existing members that no longer pass the gates are dropped, extract fills in', () => {
    // 'zzz' is not a word of en; the lemma-equal 'hotel' entry is dropped too
    const merged = mergeFamily('HOTEL', ['world', 'zzz', 'hotel'], ['hello'], 'en')
    expect(merged).toEqual(['world', 'hello'])
  })

  test('the merge is capped at FAMILY_MAX', () => {
    const merged = mergeFamily('HOTEL', ['world'], ['hello', 'computer', 'email', 'Dad'], 'en')
    expect(merged.length).toBe(FAMILY_MAX)
    expect(merged).toEqual(['world', 'hello', 'computer'])
  })

  test('undefined existing family behaves like the plain extract pick', () => {
    const merged = mergeFamily('HOTEL', undefined, ['hello', 'world'], 'en')
    expect(merged).toEqual(['hello', 'world'])
  })

  test('capitalized name-list tokens are dropped (packs:check parity, #366/#423)', () => {
    // 'Ross' is loanword-allowlisted, so Hunspell membership passes — only
    // the person/place-name gate (lemma-names.txt) can drop it. Without the
    // gate, packs:extras re-ships chips that packs:check then rejects.
    expect(gateFamilyEntry('HAUS', 'Ross', 'de')).toBe(false)
    expect(mergeFamily('HAUS', ['Zeit', 'Ross'], [], 'de')).toEqual(['Zeit'])
  })
})

describe('lemma-extras mistralFallback', () => {
  beforeAll(() => installFixtureSpellersFromDir())
  afterAll(() => {
    resetDicts()
    globalThis.fetch = originalFetch
  })

  test('keys fills by nfcUpper(word) and matches model keys case-insensitively', async () => {
    stubMistralReply(
      JSON.stringify({
        house: { ipa: '/ha\u028as/', family: ['world', 'hello'] },
        HOTEL: { ipa: '/h\u0259\u028a\u02c8t\u025bl/' },
      }),
    )
    const filled = await mistralFallback('test-key', 'en', [
      { word: 'house', wantIpa: true, wantFamily: true },
      { word: 'hotel', wantIpa: true, wantFamily: false },
    ])
    const house = filled.get(nfcUpper('house'))
    expect(house?.ipa).toBe('/ha\u028as/')
    expect(house?.family).toEqual(['world', 'hello'])
    expect(filled.get(nfcUpper('hotel'))?.ipa).toBe('/h\u0259\u028a\u02c8t\u025bl/')
  })

  test('drops ipa that fails the slash-form gate even when wrapped', async () => {
    stubMistralReply(JSON.stringify({ house: { ipa: 'not ipa at all!' } }))
    const filled = await mistralFallback('test-key', 'en', [
      { word: 'house', wantIpa: true, wantFamily: false },
    ])
    expect(filled.get(nfcUpper('house'))?.ipa).toBeUndefined()
  })

  test('wraps a bare (slash-less) ipa transcription before the gate', async () => {
    stubMistralReply(JSON.stringify({ house: { ipa: 'ha\u028as' } }))
    const filled = await mistralFallback('test-key', 'en', [
      { word: 'house', wantIpa: true, wantFamily: false },
    ])
    expect(filled.get(nfcUpper('house'))?.ipa).toBe('/ha\u028as/')
  })

  test('parses a top-level array of {word, ipa, family} objects', async () => {
    stubMistralReply(
      JSON.stringify([
        { word: 'house', ipa: '/ha\u028as/', family: ['world', 'hello'] },
        { word: 'hotel', ipa: '/h\u0259\u028a\u02c8t\u025bl/' },
      ]),
    )
    const filled = await mistralFallback('test-key', 'en', [
      { word: 'house', wantIpa: true, wantFamily: true },
      { word: 'hotel', wantIpa: true, wantFamily: false },
    ])
    expect(filled.get(nfcUpper('house'))?.ipa).toBe('/ha\u028as/')
    expect(filled.get(nfcUpper('house'))?.family).toEqual(['world', 'hello'])
    expect(filled.get(nfcUpper('hotel'))?.ipa).toBe('/h\u0259\u028a\u02c8t\u025bl/')
  })

  test('parses a {"words": [...]} wrapper, markdown fences, prose, and a string family', async () => {
    stubMistralReply(
      '```json\nHere you go:\n' +
        JSON.stringify({ words: [{ word: 'house', ipa: '/ha\u028as/', family: 'hello' }] }) +
        '\n```',
    )
    const filled = await mistralFallback('test-key', 'en', [
      { word: 'house', wantIpa: true, wantFamily: true },
    ])
    expect(filled.get(nfcUpper('house'))?.ipa).toBe('/ha\u028as/')
    expect(filled.get(nfcUpper('house'))?.family).toEqual(['hello'])
  })

  test('unparseable reply yields no fills and does not throw', async () => {
    stubMistralReply('Sorry, I cannot help with that.')
    const filled = await mistralFallback('test-key', 'en', [
      { word: 'house', wantIpa: true, wantFamily: true },
    ])
    expect(filled.size).toBe(0)
  })
})
