import { describe, expect, test } from 'bun:test'
import { gateGrownLemma, type GrowGateContext } from './grow-gate'

const ctx = (over: Partial<GrowGateContext> = {}): GrowGateContext => ({
  lemmaEasiestBand: new Map([
    ['ETCH', 'c2'],
    ['CHISELLED', 'c1'],
    ['METALLED', 'c2'],
  ]),
  stemCache: new Map([['ETCHED', ['ETCH']]]),
  enEasiestTag: new Map([['ETCH', 'c2']]),
  ...over,
})

describe('gateGrownLemma (#410 grow gate)', () => {
  test('stem spoiler in the gloss drops the lemma (METALLED "metal", ADR 0023)', () => {
    const r = gateGrownLemma(
      'en',
      'c2',
      {
        word: 'METALLED',
        gloss: 'covered with a layer of broken stone or metal',
        synonyms: ['paved', 'surfaced', 'tarred'],
      },
      ctx(),
    )
    expect(r.ok).toBe(false)
    expect(r.reasons.join(' ')).toContain('metal')
  })

  test('above-ceiling chip is trimmed, lemma kept (CHISELLED "etched" is C2 in a C1 pack)', () => {
    const r = gateGrownLemma(
      'en',
      'c1',
      {
        word: 'CHISELLED',
        gloss: 'having a sharply defined or shaped edge or surface',
        synonyms: ['carved', 'sculpted', 'etched'],
      },
      ctx(),
    )
    expect(r.ok).toBe(true)
    expect(r.synonyms).toEqual(['carved', 'sculpted'])
    expect(r.reasons.join(' ')).toContain('"etched"')
    expect(r.reasons.join(' ')).toContain('C2')
  })

  test('clean lemma passes untouched', () => {
    const r = gateGrownLemma(
      'en',
      'c1',
      { word: 'CHISELLED', gloss: 'having a sharply defined edge', synonyms: ['carved'] },
      ctx(),
    )
    expect(r).toEqual({ ok: true, synonyms: ['carved'], reasons: [] })
  })

  test('chip leaking the lemma stem is trimmed', () => {
    const r = gateGrownLemma(
      'en',
      'c2',
      { word: 'METALLED', gloss: 'covered with a hard layer', synonyms: ['metallic', 'paved'] },
      ctx({ lemmaEasiestBand: new Map([['METALLED', 'c2']]), enEasiestTag: new Map() }),
    )
    expect(r.ok).toBe(true)
    expect(r.synonyms).toEqual(['paved'])
    expect(r.reasons.join(' ')).toContain('metallic')
  })

  test('gloss token above the pack ceiling drops the lemma', () => {
    const r = gateGrownLemma(
      'en',
      'c1',
      { word: 'CHISELLED', gloss: 'finely etched by an artist', synonyms: [] },
      ctx(),
    )
    expect(r.ok).toBe(false)
    expect(r.reasons.join(' ')).toContain('gloss tokens above ceiling')
  })

  test('word-family leak in a DE gloss drops the lemma (#193)', () => {
    const r = gateGrownLemma(
      'de',
      'b2',
      { word: 'FREITAG', gloss: 'ein Tag vor dem Wochenende', synonyms: [] },
      {
        lemmaEasiestBand: new Map([['FREITAG', 'b2']]),
        stemCache: new Map(),
        enEasiestTag: null,
      },
    )
    expect(r.ok).toBe(false)
    expect(r.reasons.join(' ')).toContain('tag')
  })

  test('#423: IT given-name gloss drops the lemma even off the name list (TONINO case)', () => {
    const r = gateGrownLemma(
      'it',
      'c1',
      { word: 'TONINO', gloss: 'nome proprio maschile.', synonyms: [] },
      { lemmaEasiestBand: new Map([['TONINO', 'c1']]), stemCache: new Map(), enEasiestTag: null },
    )
    expect(r.ok).toBe(false)
    expect(r.reasons.join(' ')).toContain('person/place-name gloss')
  })

  test('#423: DE named-place gloss drops the lemma (BRABANT case)', () => {
    const r = gateGrownLemma(
      'de',
      'c2',
      { word: 'BRABANT', gloss: 'eine historische Region in Europa.', synonyms: [] },
      { lemmaEasiestBand: new Map([['BRABANT', 'c2']]), stemCache: new Map(), enEasiestTag: null },
    )
    expect(r.ok).toBe(false)
    expect(r.reasons.join(' ')).toContain('person/place-name gloss')
  })

  test('#423: FR named-place gloss drops the lemma (fr rule needs no name list)', () => {
    const r = gateGrownLemma(
      'fr',
      'a2',
      { word: 'LILLE', gloss: 'ville du nord de la France', synonyms: [] },
      { lemmaEasiestBand: new Map([['LILLE', 'a2']]), stemCache: new Map(), enEasiestTag: null },
    )
    expect(r.ok).toBe(false)
    expect(r.reasons.join(' ')).toContain('person/place-name gloss')
  })

  test('#423: a listed name with a person gloss drops via ctx.names; a clean gloss on an unlisted word passes', () => {
    const names = new Set(['TONINO'])
    const listed = gateGrownLemma(
      'it',
      'c1',
      { word: 'TONINO', gloss: 'nome proprio maschile.', synonyms: [] },
      {
        lemmaEasiestBand: new Map([['TONINO', 'c1']]),
        stemCache: new Map(),
        enEasiestTag: null,
        names,
      },
    )
    expect(listed.ok).toBe(false)
    const clean = gateGrownLemma(
      'de',
      'a1',
      { word: 'HAUS', gloss: 'ein Gebäude zum Wohnen', synonyms: [] },
      {
        lemmaEasiestBand: new Map([['HAUS', 'a1']]),
        stemCache: new Map(),
        enEasiestTag: null,
        names,
      },
    )
    expect(clean.ok).toBe(true)
  })
})
