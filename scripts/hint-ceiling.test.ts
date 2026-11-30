import { describe, expect, test } from 'bun:test'
import {
  appendBreakIndex,
  appendBreaksCeiling,
  buildLemmaEasiestBand,
  cefrAbove,
  hintCeilingViolations,
  HINT_CEILING_SUBJECT_BANDS,
  isHintCeilingEnforcedRel,
} from './hint-ceiling'
import path from 'node:path'
import { tmpdir } from 'node:os'
import {
  HINT_CEILING_SCHEMA,
  computeHintCeilingStamp,
  loadEnEasiestCefr,
} from './hint-ceiling-data'

describe('hint ceiling helper', () => {
  test('missing cache fails closed', () => {
    const missingPath = path.join(
      tmpdir(),
      `missing-en-easiest-${process.pid}-${Date.now()}.json`,
    )
    expect(() => loadEnEasiestCefr(missingPath)).toThrow(/missing/)
  })
  test('higher stem fails A1', () => {
    const lemmaEasiestBand = new Map([
      ['SCARE', 'a2'],
      ['HOUSE', 'a1'],
    ])
    const stemCache = new Map([['SCARED', ['SCARE']]])
    const hits = hintCeilingViolations({
      lang: 'en',
      packBand: 'a1',
      gloss: 'Feeling scared of something.',
      synonyms: [],
      lemmaEasiestBand,
      stemCache,
      enEasiestTag: new Map(),
    })
    expect(hits.some((h) => h.token.toLowerCase() === 'scared')).toBe(true)
    expect(hits[0]?.via).toBe('stem')
  })

  test('surface A1 and stem C2 does not fail a B2 pack', () => {
    const lemmaEasiestBand = new Map([
      ['WASSER', 'a1'],
      ['WASSERN', 'c2'],
    ])
    const stemCache = new Map([['WASSER', ['WASSERN']]])
    const hits = hintCeilingViolations({
      lang: 'de',
      packBand: 'b2',
      gloss: 'ein unter Wasser fahrendes Geschoss',
      synonyms: [],
      lemmaEasiestBand,
      stemCache,
    })
    expect(hits).toEqual([])
  })

  test('harder CEFR tag fails a B2 pack in the scorer', () => {
    const lemmaEasiestBand = new Map([['SCARE', 'a2']])
    const stemCache = new Map([['SCARED', ['SCARE']]])
    const hits = hintCeilingViolations({
      lang: 'en',
      packBand: 'b2',
      gloss: 'Feeling scared of something.',
      synonyms: [],
      lemmaEasiestBand,
      stemCache,
      enEasiestTag: new Map([['SCARED', 'c1']]),
    })
    expect(hits.some((h) => h.token.toLowerCase() === 'scared' && h.band === 'c1')).toBe(
      true,
    )
  })

  test('surface fails when every stem misses the pack map', () => {
    const lemmaEasiestBand = new Map([['DISLIKE', 'a2']])
    const stemCache = new Map([['DISLIKE', ['LIKE']]])
    const hits = hintCeilingViolations({
      lang: 'en',
      packBand: 'a1',
      gloss: 'feeling strong dislike',
      synonyms: [],
      lemmaEasiestBand,
      stemCache,
      enEasiestTag: new Map([
        ['LIKE', 'a1'],
        ['DISLIKE', 'a2'],
        ['FEELING', 'a1'],
        ['STRONG', 'a1'],
      ]),
    })
    expect(hits.some((h) => h.token.toLowerCase() === 'dislike' && h.via === 'pack')).toBe(
      true,
    )
    expect(hits.some((h) => h.token.toLowerCase() === 'feeling')).toBe(false)
  })

  test('subject bands are A1–C2 so every pack rel is enforced', () => {
    expect([...HINT_CEILING_SUBJECT_BANDS].sort()).toEqual([
      'a1',
      'a2',
      'b1',
      'b2',
      'c1',
      'c2',
    ])
    expect(isHintCeilingEnforcedRel('de/b2.json')).toBe(true)
    expect(isHintCeilingEnforcedRel('en/c1.json')).toBe(true)
    expect(isHintCeilingEnforcedRel('en/c2.json')).toBe(true)
    expect(isHintCeilingEnforcedRel('en/b1.json')).toBe(true)
  })

  test('a C2 token does not fail a C2 pack', () => {
    const hits = hintCeilingViolations({
      lang: 'de',
      packBand: 'c2',
      gloss: 'ein Höhepunkt',
      synonyms: [],
      lemmaEasiestBand: new Map([['HÖHEPUNKT', 'c2']]),
      stemCache: new Map(),
    })
    expect(hits).toEqual([])
  })

  test('unlisted token passes', () => {
    const hits = hintCeilingViolations({
      lang: 'en',
      packBand: 'a1',
      gloss: 'A flibbertigibbet sort of thing.',
      synonyms: ['xyzzy'],
      lemmaEasiestBand: new Map([['HOUSE', 'a1']]),
      stemCache: new Map(),
      enEasiestTag: new Map(),
    })
    expect(hits).toEqual([])
  })

  test('CEFR-J A1 wins over Octanove C1 (easiest tag)', () => {
    // committed map already stores the minimum; verify a1 tag passes on a1
    const hits = hintCeilingViolations({
      lang: 'en',
      packBand: 'a1',
      gloss: 'A house to live in.',
      synonyms: [],
      lemmaEasiestBand: new Map(),
      stemCache: new Map(),
      enEasiestTag: new Map([['HOUSE', 'a1']]), // min(CEFR-J a1, Octanove c1) = a1
    })
    expect(hits).toEqual([])
    // if tag were c1 it would fail
    const hard = hintCeilingViolations({
      lang: 'en',
      packBand: 'a1',
      gloss: 'A house to live in.',
      synonyms: [],
      lemmaEasiestBand: new Map(),
      stemCache: new Map(),
      enEasiestTag: new Map([['HOUSE', 'c1']]),
    })
    expect(hard.some((h) => h.via === 'cefr-tag')).toBe(true)
  })

  test('lemma easiest pack A1 passes on A1 even if also in a higher pack', () => {
    // buildLemmaEasiestBand keeps the minimum
    const map = buildLemmaEasiestBand('en', [
      { cefr: 'a1', lemmas: [{ word: 'BOOK' }] },
      { cefr: 'b2', lemmas: [{ word: 'BOOK' }] },
    ])
    expect(map.get('BOOK')).toBe('a1')
    const hits = hintCeilingViolations({
      lang: 'en',
      packBand: 'a1',
      gloss: 'A book of stories.',
      synonyms: [],
      lemmaEasiestBand: map,
      stemCache: new Map(),
      enEasiestTag: new Map(),
    })
    expect(hits).toEqual([])
  })

  test('cefrAbove is strict', () => {
    expect(cefrAbove('a2', 'a1')).toBe(true)
    expect(cefrAbove('a1', 'a1')).toBe(false)
    expect(cefrAbove('a1', 'a2')).toBe(false)
  })

  test('stamp is stable for a given wordhoard fingerprint', () => {
    expect(HINT_CEILING_SCHEMA).toBe(1)
    const a = computeHintCeilingStamp({ size: 1, sha256: 'abc' })
    const b = computeHintCeilingStamp({ size: 1, sha256: 'abc' })
    const c = computeHintCeilingStamp({ size: 2, sha256: 'abc' })
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })
})

describe('#410 appendBreakIndex / appendBreaksCeiling (grow-time ceiling guard)', () => {
  // de packs: a2 holds STÜCK with synonym "Abschnitt"; no pack lemma is
  // ABSCHNITT yet, so the token is unresolved and indexed under ABSCHNITT→[a2].
  const snapshots = [
    { cefr: 'a1', lemmas: [{ word: 'HAUS', gloss: 'Haus zum Wohnen' }] },
    {
      cefr: 'a2',
      lemmas: [{ word: 'STÜCK', gloss: 'Teil eines Ganzen', synonyms: ['Teil', 'Abschnitt'] }],
    },
    { cefr: 'c2', lemmas: [{ word: 'ZEITLUPE', gloss: 'Zeitlupe zeigt etwas langsam' }] },
  ]
  const stemCache = new Map<string, string[]>([['ABSCHNITT', ['Abschnitts']]])

  test('index records unresolved tokens by candidate fold-key with their pack band', () => {
    const index = appendBreakIndex('de', snapshots, stemCache)
    expect(index.get('ABSCHNITT')).toEqual(['a2'])
    // stem direction is indexed too
    expect(index.get('ABSCHNITTS')).toEqual(['a2'])
    // resolved tokens are not indexed: HAUS is an a1 lemma and the a1 gloss
    // contains the token Haus, so HAUS resolves and stays out of the index
    expect(index.get('HAUS')).toBeUndefined()
    // ...while unresolved tokens are indexed with their pack band
    expect(index.get('WOHNEN')).toEqual(['a1'])
  })

  test('appending at a higher band than the token pack breaks; same/lower band does not', () => {
    const index = appendBreakIndex('de', snapshots, stemCache)
    expect(appendBreaksCeiling('de', 'Abschnitt', 'c2', index)).toBe(true)
    expect(appendBreaksCeiling('de', 'Abschnitt', 'b2', index)).toBe(true)
    expect(appendBreaksCeiling('de', 'Abschnitt', 'a2', index)).toBe(false)
    expect(appendBreaksCeiling('de', 'Abschnitt', 'a1', index)).toBe(false)
    // a word no unresolved token maps to never breaks
    expect(appendBreaksCeiling('de', 'ZEITLUPE', 'c2', index)).toBe(false)
  })

  test('once the word is a pack lemma the token is resolved and the index entry is gone', () => {
    const index = appendBreakIndex('de', snapshots, stemCache)
    index.delete('ABSCHNITT')
    index.delete('ABSCHNITTS')
    expect(appendBreaksCeiling('de', 'Abschnitt', 'c2', index)).toBe(false)
  })
})
