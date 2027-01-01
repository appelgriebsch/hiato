#!/usr/bin/env bun
/**
 * Read-only Pack coverage report (#482 M1). Prints per-Pack lemma count vs
 * floor/target and field coverage (example, Synonym chips, family, IPA, POS),
 * plus the four-bucket chip-gap decomposition (settled unique referent /
 * writable-now / gate-blocked / never-attempted).
 *
 * Reuses the exported gate metrics from synonym-gap-fill.ts (planPack,
 * shippableChips, coveragePct, coverageThreshold) and packs-check-lib.ts
 * (synonymCoverage, lemmaFloor) so the report cannot drift from packs:check.
 * The nfcUpper cache-keying rule is pinned: cache keys are nfcUpper(lemma).
 *
 * Read-only guarantee: loads the committed Hunspell verdict cache and
 * dictionaries for membership lookups, but never calls writeMembershipCache
 * and never writes pack files, caches, or gate logs.
 *
 *   bun run packs:coverage
 *   bun run packs:coverage --lang=es
 *   bun run packs:coverage --lang=es --levels=c1,c2
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  PACK_CEFR_LEVELS,
  PACK_LANGS,
  type PackCefr,
  type PackLang,
  type WordPack,
} from '../src/packs/schema'
import { buildLemmaEasiestByLang } from './hint-ceiling'
import { loadEnEasiestCefr, loadHintStemCache, type StemLang } from './hint-ceiling-data'
import { loadDenylist, nfcUpper } from './lemma-denylist'
import { dictsReady, ensureDicts, isWordOfLang, loadMembershipCache } from './lang-membership'
import { PACK_TARGET_CAP } from './pack-select'
import { lemmaFloor } from './packs-check-lib'
import {
  coveragePct,
  coverageThreshold,
  shippableChips,
  type ChipGateCtx,
} from './synonym-gap-fill'
import { synonymCacheKeyIsSettled } from './synonym-chips'

const ROOT = path.join(import.meta.dir, '..')
const PACKS = path.join(ROOT, 'public', 'packs')
const DATA = path.join(ROOT, 'scripts', 'data')

/* ---------- pure reporting logic (exported for bun:test) ---------- */

/** The four-bucket decomposition of chip-less lemmas in one Pack. */
export type ChipGapDecomposition = {
  /** Cache key exists with [] — settled unique referent, never retried. */
  uniqueReferent: number
  /** Cache key exists with chips that pass shippableChips — writable now. */
  writableNow: number
  /** Cache key exists with chips that all fail shippableChips — final. */
  gateBlocked: number
  /** No cache key — never attempted. */
  neverAttempted: number
}

/**
 * Decompose the chip-less lemmas of one Pack into the four buckets. Cache
 * keys are nfcUpper(lemma.word) — the same keying planPack uses. A lemma
 * that already ships chips is not counted in any bucket.
 */
export function decomposeChipGaps(
  pack: WordPack,
  cache: Record<string, string[]>,
  ctx: ChipGateCtx,
): ChipGapDecomposition {
  const out: ChipGapDecomposition = {
    uniqueReferent: 0,
    writableNow: 0,
    gateBlocked: 0,
    neverAttempted: 0,
  }
  for (const L of pack.lemmas) {
    if (L.synonyms !== undefined) continue
    const key = nfcUpper(L.word)
    if (!synonymCacheKeyIsSettled(cache, key)) {
      out.neverAttempted += 1
      continue
    }
    const raw = cache[key]
    if (Array.isArray(raw) && raw.length === 0) {
      out.uniqueReferent += 1
      continue
    }
    const chips = shippableChips(L.word, raw, ctx)
    if (chips.length) out.writableNow += 1
    else out.gateBlocked += 1
  }
  return out
}

/** One row of the coverage report for a single Pack. */
export type CoverageRow = {
  rel: string
  lemmas: number
  floor: number
  target: number
  examplePct: number
  synonymPct: number
  synonymThreshold: number
  familyPct: number
  ipaPct: number
  posPct: number
  chipGaps: ChipGapDecomposition
}

/** Compute the coverage row for one Pack. Pure — no I/O. */
export function packCoverageRow(
  rel: string,
  pack: WordPack,
  cache: Record<string, string[]>,
  ctx: ChipGateCtx,
  denylist: Set<string>,
  isWordOfLangFn?: (lang: PackLang, word: string) => boolean,
): CoverageRow {
  const n = pack.lemmas.length
  const pct = (count: number) => (n === 0 ? 0 : count / n)
  const withExample = pack.lemmas.filter((L) => L.example !== undefined).length
  const withFamily = pack.lemmas.filter((L) => L.family !== undefined && L.family.length > 0).length
  const withIpa = pack.lemmas.filter((L) => L.ipa !== undefined).length
  const withPos = pack.lemmas.filter((L) => L.pos !== undefined).length
  return {
    rel,
    lemmas: n,
    floor: lemmaFloor(pack.cefr),
    target: PACK_TARGET_CAP,
    examplePct: pct(withExample),
    synonymPct: coveragePct(pack, denylist, isWordOfLangFn),
    synonymThreshold: coverageThreshold(pack),
    familyPct: pct(withFamily),
    ipaPct: pct(withIpa),
    posPct: pct(withPos),
    chipGaps: decomposeChipGaps(pack, cache, ctx),
  }
}

/* ---------- CLI ---------- */

function parseArgs(argv: string[]) {
  let langs: PackLang[] = [...PACK_LANGS]
  let levels: PackCefr[] = [...PACK_CEFR_LEVELS]
  for (const a of argv) {
    if (a.startsWith('--lang=')) {
      const ids = a
        .slice('--lang='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
      for (const id of ids) {
        if (!(PACK_LANGS as readonly string[]).includes(id)) throw new Error(`invalid --lang=${id}`)
      }
      if (!ids.length) throw new Error('--lang= must list at least one language')
      langs = ids as PackLang[]
    } else if (a.startsWith('--levels=')) {
      const parts = a
        .slice('--levels='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
      for (const p of parts) {
        if (!(PACK_CEFR_LEVELS as readonly string[]).includes(p)) throw new Error(`invalid level ${p}`)
      }
      if (!parts.length) throw new Error('--levels= must list at least one CEFR band')
      levels = parts as PackCefr[]
    } else {
      throw new Error(`unknown argument ${a}`)
    }
  }
  return { langs, levels }
}

function loadAllPacks(): { rel: string; pack: WordPack }[] {
  const out: { rel: string; pack: WordPack }[] = []
  for (const lang of PACK_LANGS) {
    for (const cefr of PACK_CEFR_LEVELS) {
      const rel = `${lang}/${cefr}.json`
      const file = path.join(PACKS, rel)
      if (!existsSync(file)) continue
      out.push({ rel, pack: JSON.parse(readFileSync(file, 'utf8')) as WordPack })
    }
  }
  return out
}

function loadSynonymCache(lang: PackLang): Record<string, string[]> {
  const f = path.join(DATA, 'synonym-cache', `${lang}.json`)
  if (!existsSync(f)) return {}
  return JSON.parse(readFileSync(f, 'utf8')) as Record<string, string[]>
}

function pctStr(v: number): string {
  return `${(v * 100).toFixed(1)}%`
}

async function main() {
  const { langs, levels } = parseArgs(process.argv.slice(2))
  const snapshots = loadAllPacks()

  // Arm the committed verdict cache for membership lookups (read-only —
  // writeMembershipCache is never called). Fall back to live dictionaries.
  loadMembershipCache()
  await ensureDicts()
  const membership = dictsReady() ? isWordOfLang : undefined

  const DENY = loadDenylist()
  const enTags = loadEnEasiestCefr()
  const stemCacheAll = loadHintStemCache()
  const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)

  const scoped = snapshots.filter(
    ({ pack }) => langs.includes(pack.lang) && levels.includes(pack.cefr),
  )

  const rows: CoverageRow[] = []
  for (const { rel, pack } of scoped) {
    const cache = loadSynonymCache(pack.lang)
    const ctx: ChipGateCtx = {
      lang: pack.lang,
      packBand: pack.cefr,
      rel,
      denylist: DENY,
      isWordOfLang: membership,
      lemmaEasiestBand: lemmaEasiestByLang.get(pack.lang),
      stemCache: stemCacheAll[pack.lang as StemLang],
      enEasiestTag: pack.lang === 'en' ? enTags : null,
    }
    rows.push(packCoverageRow(rel, pack, cache, ctx, DENY, membership))
  }

  // Print the table.
  const header =
    'pack     lemmas  floor  target  example  syn%  (thresh)  family  ipa    pos    | chip-gap: uniq  writable  blocked  never'
  console.log(header)
  console.log('-'.repeat(header.length))
  for (const r of rows) {
    const belowFloor = r.lemmas < r.floor ? ' BELOW-FLOOR' : ''
    const belowThresh = r.synonymPct < r.synonymThreshold ? ' BELOW-THRESH' : ''
    console.log(
      `${r.rel.padEnd(8)} ${String(r.lemmas).padStart(6)}  ${String(r.floor).padStart(5)}  ` +
        `${String(r.target).padStart(6)}  ${pctStr(r.examplePct).padStart(7)}  ` +
        `${pctStr(r.synonymPct).padStart(5)}  (${pctStr(r.synonymThreshold)})  ` +
        `${pctStr(r.familyPct).padStart(6)}  ${pctStr(r.ipaPct).padStart(6)}  ` +
        `${pctStr(r.posPct).padStart(6)}  | ${String(r.chipGaps.uniqueReferent).padStart(4)}  ` +
        `${String(r.chipGaps.writableNow).padStart(8)}  ${String(r.chipGaps.gateBlocked).padStart(7)}  ` +
        `${String(r.chipGaps.neverAttempted).padStart(5)}${belowFloor}${belowThresh}`,
    )
  }

  // Summary totals.
  const totalLemmas = rows.reduce((s, r) => s + r.lemmas, 0)
  const totalUniq = rows.reduce((s, r) => s + r.chipGaps.uniqueReferent, 0)
  const totalWritable = rows.reduce((s, r) => s + r.chipGaps.writableNow, 0)
  const totalBlocked = rows.reduce((s, r) => s + r.chipGaps.gateBlocked, 0)
  const totalNever = rows.reduce((s, r) => s + r.chipGaps.neverAttempted, 0)
  console.log('-'.repeat(header.length))
  console.log(
    `TOTAL    ${String(totalLemmas).padStart(6)}  | chip-gap: uniq ${totalUniq}  ` +
      `writable ${totalWritable}  blocked ${totalBlocked}  never ${totalNever}`,
  )
  console.log('read-only report — no files written')
}

if (import.meta.main) await main()
