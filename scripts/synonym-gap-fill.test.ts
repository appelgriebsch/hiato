import { describe, expect, test } from 'bun:test'
import type { PackCefr, PackLang, WordPack } from '../src/packs/schema'
import { foldKey } from './pack-select'
import {
  coveragePct,
  coverageThreshold,
  planPack,
  selectTargets,
  shippableChips,
  type ChipGateCtx,
} from './synonym-gap-fill'

const DENY = new Set<string>()

function makePack(
  lang: PackLang,
  cefr: PackCefr,
  lemmas: { word: string; synonyms?: string[] }[],
): WordPack {
  return {
    version: 1,
    lang,
    cefr,
    license: 'CC0-1.0',
    attribution: [],
    lemmas: lemmas.map((l) => ({ word: l.word, ...(l.synonyms ? { synonyms: l.synonyms } : {}) })),
  }
}

function withChips(prefix: string, n: number, withSyn: number) {
  return Array.from({ length: n }, (_, i) =>
    i < withSyn
      ? { word: `${prefix}${i}`, synonyms: ['chip'] }
      : { word: `${prefix}${i}` },
  )
}

describe('coveragePct / coverageThreshold', () => {
  test('B2–C2 use the plain ratio and the 0.7 warn threshold', () => {
    const pack = makePack('es', 'b2', withChips('W', 10, 5))
    expect(coveragePct(pack, DENY)).toBe(0.5)
    expect(coverageThreshold(pack)).toBe(0.7)
  })

  test('A1–B1 use the gate-aware ratio and the 0.8 floor', () => {
    const pack = makePack('es', 'a1', withChips('W', 10, 7))
    expect(coveragePct(pack, DENY)).toBe(0.7)
    expect(coverageThreshold(pack)).toBe(0.8)
  })
})

describe('selectTargets', () => {
  const lowB2 = { rel: 'es/b2.json', pack: makePack('es', 'b2', withChips('A', 10, 5)) }
  const highB2 = { rel: 'es/c1.json', pack: makePack('es', 'c1', withChips('B', 10, 9)) }
  const lowA1 = { rel: 'es/a1.json', pack: makePack('es', 'a1', withChips('C', 10, 7)) }
  const scoped = [lowB2, highB2, lowA1]

  test('default targets packs below their own threshold', () => {
    const targets = selectTargets(scoped, {}, DENY)
    expect(targets.map((t) => t.rel).sort()).toEqual(['es/a1.json', 'es/b2.json'])
  })

  test('--lowest=N takes the N lowest regardless of threshold', () => {
    const targets = selectTargets(scoped, { lowest: 1 }, DENY)
    expect(targets.map((t) => t.rel)).toEqual(['es/b2.json'])
    const two = selectTargets(scoped, { lowest: 2 }, DENY)
    expect(two.map((t) => t.rel)).toEqual(['es/b2.json', 'es/a1.json'])
  })

  test('an all-healthy scope yields no default targets', () => {
    expect(selectTargets([highB2], {}, DENY)).toEqual([])
  })
})

describe('planPack', () => {
  test('classifies chipless lemmas: cache-settled, unique referent, or to-generate', () => {
    const pack = makePack('es', 'b2', [
      { word: 'CONCHIPS', synonyms: ['algo'] },
      { word: 'VACIA' },
      { word: 'CASA' },
      { word: 'NUEVO' },
    ])
    const cache: Record<string, string[]> = {
      VACIA: [],
      CASA: ['hogar', 'vivienda'],
    }
    const ctx: ChipGateCtx = { lang: 'es', packBand: 'b2', rel: 'es/b2.json', denylist: DENY }
    const plan = planPack(pack, cache, ctx)
    expect(plan.toGenerate).toEqual(['NUEVO'])
    expect(plan.uniqueReferents).toBe(1)
    expect(plan.assignments).toEqual([{ index: 2, word: 'CASA', chips: ['hogar', 'vivienda'] }])
    // The lemma that already ships chips is never touched.
    expect(pack.lemmas[0]!.synonyms).toEqual(['algo'])
  })

  test('gate-filtered cache chips produce no assignment', () => {
    const pack = makePack('es', 'b2', [{ word: 'CASA' }])
    const ctx: ChipGateCtx = { lang: 'es', packBand: 'b2', rel: 'es/b2.json', denylist: DENY }
    // 'casa' equals the lemma (fold) — filterSynonymChips drops it.
    const plan = planPack(pack, { CASA: ['casa'] }, ctx)
    expect(plan.assignments).toEqual([])
    expect(plan.toGenerate).toEqual([])
  })
})

describe('shippableChips', () => {
  test('drops capitalized name-list chips (validatePack parity)', () => {
    const ctx: ChipGateCtx = { lang: 'de', packBand: 'b2', rel: 'de/b2.json', denylist: DENY }
    expect(shippableChips('HAUS', ['Ross', 'Zeit'], ctx)).toEqual(['Zeit'])
  })

  test('drops chips above the pack hint ceiling, keeps in-band chips', () => {
    const ctx: ChipGateCtx = {
      lang: 'es',
      packBand: 'b2',
      rel: 'es/b2.json',
      denylist: DENY,
      lemmaEasiestBand: new Map([[foldKey('es', 'pelota'), 'c1']]),
      stemCache: new Map(),
      enEasiestTag: null,
    }
    // 'pelota' easiest band is C1, above the B2 pack; 'casa' has no band entry.
    expect(shippableChips('JUGAR', ['pelota', 'casa'], ctx)).toEqual(['casa'])
  })

  test('skips the ceiling when no easiest-band map is available', () => {
    const ctx: ChipGateCtx = { lang: 'es', packBand: 'b2', rel: 'es/b2.json', denylist: DENY }
    expect(shippableChips('JUGAR', ['pelota'], ctx)).toEqual(['pelota'])
  })
})
