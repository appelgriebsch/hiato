#!/usr/bin/env bun
/**
 * Synonym gap-fill for shipped packs (ADR 0073): raise synonym-chip coverage
 * in the lowest-coverage packs without appending or reordering lemmas.
 *
 * Targets in-scope packs whose coverage sits below their packs:check
 * threshold (A1–B1 floor, B2–C2 warn) — or the N lowest with --lowest=N —
 * and fills chips for shipped lemmas that have none: from the synonym cache
 * first, then from Mistral (scripts/synonym-generate.ts, MISTRAL_API_KEY) for
 * unsettled cache keys. Settled [] keys (unique referents) are never retried,
 * and lemmas that already ship chips are never touched.
 *
 * Write-time gate parity with packs:check: chips must pass filterSynonymChips
 * (denylist, person/place-name list, Hunspell membership, spoiler, stem/family
 * leak, cap) and the hint ceiling (checkHintCeiling scores synonym tokens
 * too), so a run can never ship a pack the checker would fail. Changed packs
 * get a version bump (ADR 0058) and a pack-pin.json refresh, and the ADR 0058
 * byte budget is re-checked on projected bytes before anything is written.
 *
 *   bun run packs:synonyms                  # packs below their threshold
 *   bun run packs:synonyms --lowest=3       # the 3 lowest-coverage packs
 *   bun run packs:synonyms --lang=es --levels=b2,c1
 *   bun run packs:synonyms --dry-run        # plan only: no Mistral, no writes
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  PACK_CEFR_LEVELS,
  PACK_LANGS,
  type PackCefr,
  type PackLang,
  type WordPack,
} from '../src/packs/schema'
import { buildLemmaEasiestByLang, hintCeilingViolations, isHintCeilingEnforcedRel } from './hint-ceiling'
import { loadEnEasiestCefr, loadHintStemCache, type StemLang } from './hint-ceiling-data'
import { loadDenylist, nfcUpper } from './lemma-denylist'
import { dictsReady, ensureDicts, isWordOfLang, loadMembershipCache, writeMembershipCache } from './lang-membership'
import { nextPackVersion } from './pack-version'
import { loadPackPin, packPinEntry } from './pack-pin'
import { EXISTING_CEFRS } from './pack-select'
import {
  canonicalPackBytes,
  checkPackBudget,
  SYNONYM_WARN,
  synonymCoverage,
} from './packs-check-lib'
import { generateSynonyms } from './synonym-generate'
import {
  filterSynonymChips,
  SYNONYM_COVERAGE_FLOOR,
  synonymCacheKeyIsSettled,
  synonymCoverageRatio,
  type ChipMembershipFn,
} from './synonym-chips'

const ROOT = path.join(import.meta.dir, '..')
const PACKS = path.join(ROOT, 'public', 'packs')
const DATA = path.join(ROOT, 'scripts', 'data')
const PIN_FILE = path.join(DATA, 'pack-pin.json')

/* ---------- pure planning logic (exported for bun:test) ---------- */

/** Coverage metric per band, mirroring checkSynonymCoverage (packs-check-lib). */
export function coveragePct(
  pack: WordPack,
  denylist: Set<string>,
  isWordOfLang?: ChipMembershipFn,
): number {
  return (EXISTING_CEFRS as readonly string[]).includes(pack.cefr)
    ? synonymCoverageRatio(pack.lemmas, denylist, pack.lang, isWordOfLang)
    : synonymCoverage(pack)
}

/** The coverage threshold a pack is targeted below, mirroring checkSynonymCoverage. */
export function coverageThreshold(pack: WordPack): number {
  return (EXISTING_CEFRS as readonly string[]).includes(pack.cefr)
    ? SYNONYM_COVERAGE_FLOOR
    : SYNONYM_WARN
}

export type TargetPack = { rel: string; pack: WordPack; pct: number }

/**
 * Default: packs below their coverage threshold (the ones packs:check flags).
 * --lowest=N: the N lowest-coverage packs in scope, threshold aside.
 */
export function selectTargets(
  scoped: { rel: string; pack: WordPack }[],
  opts: { lowest?: number },
  denylist: Set<string>,
  isWordOfLang?: ChipMembershipFn,
): TargetPack[] {
  const scored = scoped.map(({ rel, pack }) => ({
    rel,
    pack,
    pct: coveragePct(pack, denylist, isWordOfLang),
  }))
  if (opts.lowest !== undefined) {
    return [...scored]
      .sort((a, b) => a.pct - b.pct || a.rel.localeCompare(b.rel))
      .slice(0, opts.lowest)
  }
  return scored.filter((t) => t.pct < coverageThreshold(t.pack))
}

export type ChipGateCtx = {
  lang: PackLang
  packBand: string
  rel: string
  denylist: Set<string>
  isWordOfLang?: ChipMembershipFn
  lemmaEasiestBand?: Map<string, string>
  stemCache?: Map<string, string[]>
  enEasiestTag?: Map<string, string> | null
}

/**
 * Chips that may be written into a shipped pack: filterSynonymChips parity
 * (denylist, name list, membership, spoiler, stem/family leak, cap) plus the
 * hint ceiling, which scores synonym tokens against the pack band. Evaluated
 * per chip with an empty gloss so only chip-introduced hits count.
 */
export function shippableChips(lemma: string, raw: unknown, ctx: ChipGateCtx): string[] {
  const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  let chips = filterSynonymChips(lemma, list, ctx.denylist, ctx.lang, ctx.isWordOfLang)
  if (chips.length && ctx.lemmaEasiestBand && isHintCeilingEnforcedRel(ctx.rel)) {
    chips = chips.filter(
      (chip) =>
        hintCeilingViolations({
          lang: ctx.lang,
          packBand: ctx.packBand,
          gloss: '',
          synonyms: [chip],
          lemmaEasiestBand: ctx.lemmaEasiestBand!,
          stemCache: ctx.stemCache ?? new Map(),
          enEasiestTag: ctx.lang === 'en' ? (ctx.enEasiestTag ?? null) : null,
        }).length === 0,
    )
  }
  return chips
}

export type PackPlan = {
  /** Lemmas with no settled cache key — sent to Mistral. */
  toGenerate: string[]
  /** Lemma index → chips to write (cache-settled, gate-passed). */
  assignments: { index: number; word: string; chips: string[] }[]
  /** Settled [] keys (unique referents) — skipped, never retried. */
  uniqueReferents: number
}

/**
 * Plan one pack: lemmas that already ship chips are never touched; chipless
 * lemmas are served from the cache when settled, queued for Mistral when not.
 */
export function planPack(pack: WordPack, cache: Record<string, string[]>, ctx: ChipGateCtx): PackPlan {
  const toGenerate: string[] = []
  const assignments: PackPlan['assignments'] = []
  let uniqueReferents = 0
  pack.lemmas.forEach((L, index) => {
    if (L.synonyms !== undefined) return
    const key = nfcUpper(L.word)
    if (!synonymCacheKeyIsSettled(cache, key)) {
      toGenerate.push(L.word)
      return
    }
    const raw = cache[key]
    if (Array.isArray(raw) && raw.length === 0) {
      uniqueReferents += 1
      return
    }
    const chips = shippableChips(L.word, raw, ctx)
    if (chips.length) assignments.push({ index, word: L.word, chips })
  })
  return { toGenerate, assignments, uniqueReferents }
}

/* ---------- CLI ---------- */

function parseArgs(argv: string[]) {
  let dryRun = false
  let lowest: number | undefined
  let langs: PackLang[] = [...PACK_LANGS]
  let levels: PackCefr[] = [...PACK_CEFR_LEVELS]
  for (const a of argv) {
    if (a === '--dry-run') dryRun = true
    else if (a.startsWith('--lang=')) {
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
    } else if (a.startsWith('--lowest=')) {
      const n = Number(a.slice('--lowest='.length))
      if (!Number.isInteger(n) || n < 1) throw new Error(`invalid --lowest=${a.slice('--lowest='.length)}`)
      lowest = n
    } else {
      throw new Error(`unknown argument ${a}`)
    }
  }
  return { dryRun, lowest, langs, levels }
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

function synonymCachePath(lang: PackLang) {
  return path.join(DATA, 'synonym-cache', `${lang}.json`)
}

function loadSynonymCache(lang: PackLang): Record<string, string[]> {
  const f = synonymCachePath(lang)
  if (!existsSync(f)) return {}
  return JSON.parse(readFileSync(f, 'utf8')) as Record<string, string[]>
}

function saveSynonymCache(lang: PackLang, cache: Record<string, string[]>) {
  mkdirSync(path.dirname(synonymCachePath(lang)), { recursive: true })
  writeFileSync(synonymCachePath(lang), JSON.stringify(cache, null, 2) + '\n')
}

async function main() {
  const { dryRun, lowest, langs, levels } = parseArgs(process.argv.slice(2))
  // Full snapshot: the hint-ceiling easiest-band map and the byte budget are
  // global, so every pack loads even when --lang/--levels scope the targets.
  const snapshots = loadAllPacks()
  // Arm the committed verdict cache before ensureDicts (packs-check pattern):
  // planning lookups then hit scripts/data/hunspell-verdicts.json instead of
  // building every Hunspell dictionary heap in-process. A miss answers from
  // the lazily built per-language spellers (real verdict, never provisional)
  // and is persisted by writeMembershipCache() on exit.
  loadMembershipCache()
  await ensureDicts()
  const membership = dictsReady() ? isWordOfLang : undefined
  if (!membership) {
    throw new Error('Hunspell dicts unavailable — refusing to write chips without the membership gate')
  }
  const persistVerdicts = () => {
    if (writeMembershipCache()) {
      console.log('note: learned new Hunspell verdicts — commit scripts/data/hunspell-verdicts.json')
    }
  }
  const DENY = loadDenylist()
  let enTags: Map<string, string>
  let stemCacheAll: ReturnType<typeof loadHintStemCache>
  try {
    // Committed caches only, fail closed — same as packs:check.
    enTags = loadEnEasiestCefr()
    stemCacheAll = loadHintStemCache()
  } catch (e) {
    throw new Error(`hint-ceiling caches unavailable: ${(e as Error).message}`)
  }
  const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)

  const scoped = snapshots.filter(
    ({ pack }) => langs.includes(pack.lang) && levels.includes(pack.cefr),
  )
  const targets = selectTargets(scoped, { lowest }, DENY, membership)
  if (!targets.length) {
    console.log(
      lowest !== undefined
        ? 'no packs in scope'
        : 'no in-scope pack is below its packs:check synonym-coverage threshold',
    )
    persistVerdicts()
    return
  }
  for (const t of targets) {
    console.log(
      `${t.rel}: coverage ${(t.pct * 100).toFixed(0)}% (threshold ${(coverageThreshold(t.pack) * 100).toFixed(0)}%)`,
    )
  }

  const pin = loadPackPin()
  const changed: { rel: string; pack: WordPack; before: number }[] = []
  for (const t of targets) {
    const { rel, pack } = t
    const lang = pack.lang
    const cache = loadSynonymCache(lang)
    const ctx: ChipGateCtx = {
      lang,
      packBand: pack.cefr,
      rel,
      denylist: DENY,
      isWordOfLang: membership,
      lemmaEasiestBand: lemmaEasiestByLang.get(lang),
      stemCache: stemCacheAll[lang as StemLang],
      enEasiestTag: lang === 'en' ? enTags : null,
    }
    let plan = planPack(pack, cache, ctx)
    if (plan.toGenerate.length) {
      if (dryRun) {
        console.log(`${rel}: dry-run — would generate ${plan.toGenerate.length} synonym sets via Mistral`)
      } else {
        await generateSynonyms(lang, plan.toGenerate, cache, DENY, (c) => saveSynonymCache(lang, c), membership)
        plan = planPack(pack, cache, ctx)
      }
    }
    if (dryRun) {
      console.log(
        `${rel}: dry-run — ${plan.assignments.length} lemmas would gain chips from cache, ` +
          `${plan.uniqueReferents} settled unique referents skipped`,
      )
      continue
    }
    for (const a of plan.assignments) {
      pack.lemmas[a.index]!.synonyms = a.chips
    }
    if (plan.assignments.length) {
      changed.push({ rel, pack, before: t.pct })
      console.log(
        `${rel}: wrote chips for ${plan.assignments.length} lemmas ` +
          `(${plan.uniqueReferents} unique referents skipped)`,
      )
    } else {
      console.log(`${rel}: no shippable chips (candidates settled [] or gate-filtered)`)
    }
  }
  if (dryRun) {
    console.log('dry-run: no writes')
    persistVerdicts()
    return
  }
  if (!changed.length) {
    console.log('nothing to write')
    persistVerdicts()
    return
  }

  // ADR 0058 budget guard on projected bytes, fail closed before any write.
  const changedByRel = new Map(changed.map((c) => [c.rel, c.pack]))
  const budgetErrors = checkPackBudget(
    snapshots.map((s) => ({
      rel: s.rel,
      bytes: canonicalPackBytes(changedByRel.get(s.rel) ?? s.pack),
    })),
  )
  if (budgetErrors.length) {
    throw new Error(`budget guard failed, no packs written:\n${budgetErrors.join('\n')}`)
  }

  for (const c of changed) {
    c.pack.version = nextPackVersion(c.rel, c.pack.version)
    writeFileSync(path.join(PACKS, c.rel), JSON.stringify(c.pack) + '\n')
    pin[c.rel] = packPinEntry(c.pack)
    const after = coveragePct(c.pack, DENY, membership)
    console.log(
      `${c.rel}: version ${c.pack.version}, coverage ${(c.before * 100).toFixed(0)}% → ${(after * 100).toFixed(0)}%`,
    )
  }
  writeFileSync(PIN_FILE, JSON.stringify(pin, null, 2) + '\n')
  console.log('updated scripts/data/pack-pin.json — commit it together with the packs and synonym-cache')
  persistVerdicts()
}

if (import.meta.main) await main()
