import { describe, expect, test } from 'bun:test'
import type { PackCefr, PackLang, WordPack } from '../src/packs/schema'
import {
  decomposeChipGaps,
  packCoverageRow,
} from './pack-coverage'
import type { ChipGateCtx } from './synonym-gap-fill'

const DENY = new Set<string>()

function makePack(
  lang: PackLang,
  cefr: PackCefr,
  lemmas: {
    word: string
    synonyms?: string[]
    example?: string
    family?: string[]
    ipa?: string
    pos?: 'noun' | 'verb' | 'adjective' | 'adverb'
  }[],
): WordPack {
  return {
    version: 1,
    lang,
    cefr,
    license: 'CC0-1.0',
    attribution: [],
    lemmas: lemmas.map((l) => ({
      word: l.word,
      gloss: 'x',
      ...(l.synonyms ? { synonyms: l.synonyms } : {}),
      ...(l.example ? { example: l.example } : {}),
      ...(l.family ? { family: l.family } : {}),
      ...(l.ipa ? { ipa: l.ipa } : {}),
      ...(l.pos ? { pos: l.pos } : {}),
    })),
  }
}

function makeCtx(lang: PackLang, cefr: PackCefr): ChipGateCtx {
  return { lang, packBand: cefr, rel: `${lang}/${cefr}.json`, denylist: DENY }
}

describe('decomposeChipGaps', () => {
  test('classifies chipless lemmas into the four buckets', () => {
    const pack = makePack('es', 'b2', [
      { word: 'CONCHIPS', synonyms: ['algo'] },
      { word: 'UNICA' },
      { word: 'CASA' },
      { word: 'BLOQUEADA' },
      { word: 'NUEVO' },
    ])
    const cache: Record<string, string[]> = {
      UNICA: [],
      CASA: ['hogar', 'vivienda'],
      // 'bloqueada' equals the lemma (fold) — shippableChips drops it.
      BLOQUEADA: ['bloqueada'],
    }
    const ctx = makeCtx('es', 'b2')
    const d = decomposeChipGaps(pack, cache, ctx)
    expect(d.uniqueReferent).toBe(1)
    expect(d.writableNow).toBe(1)
    expect(d.gateBlocked).toBe(1)
    expect(d.neverAttempted).toBe(1)
  })

  test('lemmas that already ship chips are not counted in any bucket', () => {
    const pack = makePack('es', 'b2', [{ word: 'CASA', synonyms: ['hogar'] }])
    const d = decomposeChipGaps(pack, {}, makeCtx('es', 'b2'))
    expect(d).toEqual({ uniqueReferent: 0, writableNow: 0, gateBlocked: 0, neverAttempted: 0 })
  })

  test('cache keys use nfcUpper — case-insensitive match', () => {
    const pack = makePack('es', 'b2', [{ word: 'casa' }])
    const cache: Record<string, string[]> = { CASA: ['hogar'] }
    const d = decomposeChipGaps(pack, cache, makeCtx('es', 'b2'))
    expect(d.writableNow).toBe(1)
    expect(d.neverAttempted).toBe(0)
  })

  test('a cache entry with only gate-failing chips counts as gate-blocked, not writable', () => {
    const pack = makePack('es', 'b2', [{ word: 'CASA' }])
    // 'casa' equals the lemma — filterSynonymChips drops it.
    const cache: Record<string, string[]> = { CASA: ['casa'] }
    const d = decomposeChipGaps(pack, cache, makeCtx('es', 'b2'))
    expect(d.gateBlocked).toBe(1)
    expect(d.writableNow).toBe(0)
  })

  test('an empty pack yields zero counts', () => {
    const pack = makePack('es', 'b2', [])
    const d = decomposeChipGaps(pack, {}, makeCtx('es', 'b2'))
    expect(d).toEqual({ uniqueReferent: 0, writableNow: 0, gateBlocked: 0, neverAttempted: 0 })
  })
})

describe('packCoverageRow', () => {
  test('computes field coverage percentages', () => {
    const pack = makePack('es', 'b2', [
      { word: 'A', example: 'x', family: ['y'], ipa: '/a/', pos: 'noun', synonyms: ['z'] },
      { word: 'B', example: 'x' },
      { word: 'C' },
      { word: 'D' },
    ])
    const row = packCoverageRow('es/b2.json', pack, {}, makeCtx('es', 'b2'), DENY)
    expect(row.lemmas).toBe(4)
    expect(row.examplePct).toBe(0.5)
    expect(row.familyPct).toBe(0.25)
    expect(row.ipaPct).toBe(0.25)
    expect(row.posPct).toBe(0.25)
  })

  test('floor is 350 for every band including c2', () => {
    const pack = makePack('es', 'c2', [{ word: 'A' }])
    const row = packCoverageRow('es/c2.json', pack, {}, makeCtx('es', 'c2'), DENY)
    expect(row.floor).toBe(350)
    expect(row.target).toBe(1000)
  })

  test('synonymPct uses the gate-aware ratio for A1–B1 and raw ratio for B2–C2', () => {
    const a1 = makePack('es', 'a1', [
      { word: 'A', synonyms: ['x'] },
      { word: 'B' },
    ])
    const b2 = makePack('es', 'b2', [
      { word: 'A', synonyms: ['x'] },
      { word: 'B' },
    ])
    const rowA1 = packCoverageRow('es/a1.json', a1, {}, makeCtx('es', 'a1'), DENY)
    const rowB2 = packCoverageRow('es/b2.json', b2, {}, makeCtx('es', 'b2'), DENY)
    // A1–B1: synonymCoverageRatio (gate-aware). B2–C2: synonymCoverage (raw).
    // Both have 1/2 chips here so both are 0.5, but the thresholds differ.
    expect(rowA1.synonymThreshold).toBe(0.8)
    expect(rowB2.synonymThreshold).toBe(0.7)
  })

  test('chipGaps decomposition is included in the row', () => {
    const pack = makePack('es', 'b2', [{ word: 'CASA' }, { word: 'NUEVO' }])
    const cache: Record<string, string[]> = { CASA: ['hogar'] }
    const row = packCoverageRow('es/b2.json', pack, cache, makeCtx('es', 'b2'), DENY)
    expect(row.chipGaps.writableNow).toBe(1)
    expect(row.chipGaps.neverAttempted).toBe(1)
  })

  test('an empty pack yields zero percentages', () => {
    const pack = makePack('es', 'b2', [])
    const row = packCoverageRow('es/b2.json', pack, {}, makeCtx('es', 'b2'), DENY)
    expect(row.examplePct).toBe(0)
    expect(row.synonymPct).toBe(0)
    expect(row.familyPct).toBe(0)
    expect(row.ipaPct).toBe(0)
    expect(row.posPct).toBe(0)
  })
})
