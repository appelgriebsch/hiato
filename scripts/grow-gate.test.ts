import { describe, expect, test } from 'bun:test'
import { gateGrownLemma, gateKeptFixpoint, type GrowGateContext } from './grow-gate'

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
    expect(r).toEqual({ ok: true, synonyms: ['carved'], reasons: [], leaks: [], hits: [] })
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

describe('gateKeptFixpoint (final --grow parity pass, packs:check parity)', () => {
  test('a lemma kept only because a same-pass drop still resolved its gloss token is dropped', () => {
    // de/a1 UNIFORM shipped with gloss "gleiche Kleidung für eine Gruppe" while
    // KLEIDUNG (fold KLEIDUNG, stem KLEID@a2) was dropped in the same final pass:
    // pass 1 resolves "Kleidung" via the kept KLEIDUNG, pass 2 must drop UNIFORM.
    const shipped = [
      { cefr: 'a1', lemmas: [{ word: 'HAUS' }] },
      { cefr: 'a2', lemmas: [{ word: 'KLEID' }, { word: 'KÖRPER' }] },
    ]
    const glosses: Record<string, string> = {
      UNIFORM: 'gleiche Kleidung für eine Gruppe',
      KLEIDUNG: 'etwas am Körper tragen',
      HUSTEN: 'laut atmen wenn man krank ist',
    }
    const r = gateKeptFixpoint(
      'de',
      ['a1'],
      { a1: ['UNIFORM', 'KLEIDUNG', 'HUSTEN'] },
      shipped,
      (w) => glosses[w],
      () => [],
      {
        stemCache: new Map([['KLEIDUNG', ['KLEID']]]),
        enEasiestTag: null,
      },
    )
    expect(r.keptByBand.a1).toEqual(['HUSTEN'])
    expect(r.dropped.map((d) => d.word).sort()).toEqual(['KLEIDUNG', 'UNIFORM'])
    const uniform = r.dropped.find((d) => d.word === 'UNIFORM')!
    expect(uniform.reasons.join(' ')).toContain('Kleidung')
  })

  test('a stable kept set passes unchanged', () => {
    const shipped = [{ cefr: 'a1', lemmas: [{ word: 'HAUS' }] }]
    const r = gateKeptFixpoint(
      'de',
      ['a1'],
      { a1: ['HUSTEN'] },
      shipped,
      () => 'laut atmen wenn man krank ist',
      () => [],
      { stemCache: new Map(), enEasiestTag: null },
    )
    expect(r.keptByBand.a1).toEqual(['HUSTEN'])
    expect(r.dropped).toEqual([])
  })

  // #423 review: the cap must never truncate the fixpoint silently. Chain of
  // three a1 words, each kept only while the next one resolves its gloss token:
  // pass 1 drops GRUEN (its "KLEID" token stems to a2), pass 2 drops ROT, pass
  // 3 would drop BLAU — with maxPasses = 2 the function must throw.
  const chain = () => ({
    shipped: [
      { cefr: 'a1', lemmas: [{ word: 'HAUS' }] },
      { cefr: 'a2', lemmas: [{ word: 'KLEID' }] },
    ],
    kept: { a1: ['BLAU', 'ROT', 'GRUEN'] },
    glosses: {
      BLAU: 'eine Farbe wie ROT',
      ROT: 'eine Farbe wie GRUEN',
      GRUEN: 'eine Farbe wie KLEID',
    } as Record<string, string>,
    ctx: {
      stemCache: new Map([
        ['ROT', ['KLEID']],
        ['GRUEN', ['KLEID']],
        ['KLEID', ['KLEID']],
      ]),
      enEasiestTag: null,
    },
  })

  test('a drop chain deeper than maxPasses throws instead of returning a truncated kept set (#423 review)', () => {
    const c = chain()
    expect(() =>
      gateKeptFixpoint(
        'de',
        ['a1'],
        c.kept,
        c.shipped,
        (w) => c.glosses[w],
        () => [],
        c.ctx,
        2,
      ),
    ).toThrow(/non-fixpoint/)
  })

  test('the same deep chain converges when the cap is not hit', () => {
    const c = chain()
    const r = gateKeptFixpoint(
      'de',
      ['a1'],
      c.kept,
      c.shipped,
      (w) => c.glosses[w],
      () => [],
      c.ctx,
    )
    expect(r.keptByBand.a1).toEqual([])
    expect(r.dropped.map((d) => [d.word, d.pass])).toEqual([
      ['GRUEN', 1],
      ['ROT', 2],
      ['BLAU', 3],
    ])
  })
})
