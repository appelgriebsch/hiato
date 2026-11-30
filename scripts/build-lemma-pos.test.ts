import { describe, expect, test } from 'bun:test'
import { EXEMPT_HEADER, mergeExemptLines, parseScope } from './build-lemma-pos'
import { PACK_CEFR_LEVELS, PACK_LANGS } from '../src/packs/schema'

describe('build-lemma-pos --lang/--levels scoped merge (#410)', () => {
  test('parseScope with no args covers all languages and bands, unscoped', () => {
    const s = parseScope([])
    expect(s.scoped).toBe(false)
    expect(s.langs).toEqual([...PACK_LANGS])
    expect(s.levels).toEqual([...PACK_CEFR_LEVELS])
  })

  test('parseScope selects the requested scope and rejects bad values', () => {
    const s = parseScope(['--lang=de,fr', '--levels=a1,c2'])
    expect(s).toEqual({ langs: ['de', 'fr'], levels: ['a1', 'c2'], scoped: true })
    expect(() => parseScope(['--lang=xx'])).toThrow('invalid --lang=xx')
    expect(() => parseScope(['--levels=z9'])).toThrow('invalid --levels=z9')
    expect(() => parseScope(['--bogus'])).toThrow('unknown arg --bogus')
  })

  test('scoped merge keeps committed lines of words the run did not recompute', () => {
    const prev = [EXEMPT_HEADER, 'de|ALT\told reason', 'fr|VIEUX\told reason', 'de|NEUVE\tstale']
    const fresh = [EXEMPT_HEADER, 'de|ALT\tnew reason']
    // Only de was in scope and only ALT was recomputed.
    const scopedWords = new Map([['de', new Set(['ALT'])]])
    const merged = mergeExemptLines(prev, fresh, scopedWords)
    // The header survives exactly once, first ('#' sorts before any lang key).
    expect(merged).toEqual([
      EXEMPT_HEADER,
      'de|ALT\tnew reason',
      'de|NEUVE\tstale',
      'fr|VIEUX\told reason',
    ])
  })

  test('a scoped word recomputed to a pos source drops its exempt line entirely', () => {
    const prev = [EXEMPT_HEADER, 'de|ALT\told reason']
    const fresh = [EXEMPT_HEADER] // ALT now has a licensed pos, so no fresh line
    const scopedWords = new Map([['de', new Set(['ALT'])]])
    expect(mergeExemptLines(prev, fresh, scopedWords)).toEqual([EXEMPT_HEADER])
  })

  test('unscoped run passes no previous lines and rebuilds from scratch', () => {
    // main() calls mergeExemptLines(scoped ? prevExemptLines : [], …) — an
    // unscoped run therefore rebuilds the file from the fresh lines alone.
    const fresh = [EXEMPT_HEADER, 'pt|CASA\tno pos source']
    const merged = mergeExemptLines([], fresh, new Map())
    expect(merged).toEqual([EXEMPT_HEADER, 'pt|CASA\tno pos source'])
    // With an empty scope map every previous line is "not recomputed" and kept.
    expect(mergeExemptLines(['de|ALT\told reason'], fresh, new Map())).toEqual([
      EXEMPT_HEADER,
      'de|ALT\told reason',
      'pt|CASA\tno pos source',
    ])
  })

  test('duplicate lines (header or word) collapse to one entry', () => {
    const merged = mergeExemptLines(
      [EXEMPT_HEADER, 'de|ALT\tsame reason'],
      [EXEMPT_HEADER, 'de|ALT\tsame reason'],
      new Map([['de', new Set(['ALT'])]]),
    )
    expect(merged).toEqual([EXEMPT_HEADER, 'de|ALT\tsame reason'])
  })
})
