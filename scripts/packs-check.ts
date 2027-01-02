#!/usr/bin/env bun
/**
 * Validate public/packs JSON files — schema, exclusive bands, license matrix,
 * ADR 0023 spoilers, ADR 0026/0028 floors, NSFW denylist on every text field
 * (lemma, gloss tokens, synonym chips, family members, example sentences —
 * #363), template-gloss, pack-language gloss (ADR 0030), hangman length 3–10,
 * Hunspell membership, person-name gloss gate (#24), hint ceiling (#146 /
 * all twenty-four EN+DE+ES+PT a1–c2).
 *
 *   bun run packs:check                                  # all 36 packs (CI)
 *   bun run packs:check -- --lang=de --levels=a1         # per-file gates for those
 *     packs only (#410); cross-pack checks (pin, budget, exclusive bands, hint
 *     ceiling) still run over all 36 packs.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import {
  C2_MIN,
  buildLemmaEasiestByLang,
  checkCompleteness,
  checkExampleGate,
  checkExtrasGate,
  checkHintCeiling,
  checkLemmaFloor,
  canonicalPackBytes,
  checkPackBudget,
  checkPackLicense,
  checkSynonymCoverage,
  posGlossMismatchErrors,
  failClosedOnHunspellMiss,
  exclusiveConflicts,
  lemmaFloor,
  validatePack,
  type ExampleGateLog,
  type PackByteSnapshot,
  type PackSnapshot,
} from './packs-check-lib'
import type { ExtrasGateLog as ExtrasLog } from './extras-gate'
import {
  deferMembershipMisses,
  ensureDicts,
  loadMembershipCache,
  MembershipDictsNeeded,
  resolveMembershipMisses,
  takeMembershipMisses,
  writeMembershipCache,
} from './lang-membership'
import { loadEnEasiestCefr, loadHintStemCache } from './hint-ceiling-data'
import { loadDenylist } from './lemma-denylist'
import { semanticPin } from './semantic-bin'
import { checkSemanticDir, semanticSizeReport } from './semantic-check'
import { boilerplateGlossErrors, familyLeakErrors, stemSpoilerErrors, type StemBaseline } from './gloss-quality'
import { loadAccentAllowlist, packDupeErrors } from './pack-dupes'
import { collectPackPinErrors, loadPackPin, type PinPack } from './pack-pin'
import { checkLemmaPos, loadLemmaPosMap, loadPosExemptions, loadPosGateLog } from './lemma-pos'
import {
  isPackCefr,
  isPackLang,
  PACK_CEFR_LEVELS,
  PACK_LANGS,
  type PackCefr,
  type PackLang,
  type WordPack,
} from '../src/packs/schema'

const ROOT = path.join(import.meta.dir, '..', 'public', 'packs')

async function walkJson(dir: string): Promise<string[]> {
  const out: string[] = []
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    const full = path.join(dir, name)
    const st = await stat(full)
    if (st.isDirectory()) {
      out.push(...(await walkJson(full)))
    } else if (name.endsWith('.json')) {
      out.push(full)
    }
  }
  return out
}

type Line = ['log' | 'warn' | 'error', unknown]

/** Returns true when the packs failed a gate. Output is buffered in `lines` so a pass with cache misses can be discarded. */
async function checkAll(files: string[], lines: Line[] = []): Promise<boolean> {
  const out = {
    log: (m: unknown) => lines.push(['log', m]),
    warn: (m: unknown) => lines.push(['warn', m]),
    error: (m: unknown) => lines.push(['error', m]),
  }
  const snapshots: PackSnapshot[] = []
  const rels: string[] = []
  const errors: string[] = []
  const pinPacks: { rel: string; pack: PinPack }[] = []
  const byteSnapshots: PackByteSnapshot[] = []
  const langBytes = new Map<string, number>()
  let totalBytes = 0

  const STEM_BASELINE = JSON.parse(
    await readFile(path.join(import.meta.dir, 'data/stem-spoiler-baseline.json'), 'utf8'),
  ) as StemBaseline
  const FAMILY_BASELINE = JSON.parse(
    await readFile(path.join(import.meta.dir, 'data/family-leak-baseline.json'), 'utf8'),
  ) as StemBaseline
  // ADR 0048: every shipped example needs a passing CEFR gate entry (#247).
  const gatePath = path.join(import.meta.dir, 'data', 'example-gate.json')
  const gateLog = (existsSync(gatePath)
    ? JSON.parse(await readFile(gatePath, 'utf8'))
    : {}) as ExampleGateLog
  // ADR 0055 / #316: every shipped ipa/family needs a passing lemma-extras gate entry.
  const extrasPath = path.join(import.meta.dir, 'data', 'lemma-extras-gate.json')
  const extrasLog = (existsSync(extrasPath)
    ? JSON.parse(await readFile(extrasPath, 'utf8'))
    : {}) as ExtrasLog
  // ADR 0055 / #315: every shipped pos must match the committed source map (or be exempt).
  const posMap = loadLemmaPosMap()
  const posExempt = loadPosExemptions()
  // ADR 0055 amended (#339): Mistral-filled pos tags are valid with a current passing pos gate entry.
  const posGate = loadPosGateLog()
  for (const file of files) {
    const text = await readFile(file, 'utf8')
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (e) {
      console.error(`${file}: invalid JSON — ${e}`)
      process.exit(1)
    }
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    rels.push(rel)
    pinPacks.push({ rel, pack: raw as PinPack })
    // Scoped runs (#410 --lang/--levels) skip the per-file gates for unselected
    // packs but still feed the global cross-pack checks below.
    const selected = isSelected(rel)
    const pack = selected ? validatePack(raw, rel) : (raw as WordPack)

    if (selected) {
      if (pack.lang !== rel.split('/')[0] || pack.cefr !== rel.split('/')[1]?.replace(/\.json$/, '')) {
        errors.push(
          `${rel}: path lang/cefr does not match JSON ${pack.lang}/${pack.cefr}`,
        )
      }

      const licenseErr = checkPackLicense(rel, pack)
      if (licenseErr) errors.push(licenseErr)

      errors.push(...boilerplateGlossErrors(rel, pack.lemmas))
      errors.push(...stemSpoilerErrors(rel, pack.lemmas, STEM_BASELINE))
      errors.push(...familyLeakErrors(rel, pack.lemmas, FAMILY_BASELINE))
      errors.push(...checkExampleGate(rel, pack, gateLog))
      errors.push(...checkExtrasGate(rel, pack, extrasLog))
      errors.push(...checkLemmaPos(rel, pack, posMap, posExempt, posGate))
      errors.push(...posGlossMismatchErrors(rel, pack))

      const floorErr = checkLemmaFloor(rel, pack)
      if (floorErr) errors.push(floorErr)

      const syn = checkSynonymCoverage(rel, pack)
      if (syn.error) errors.push(syn.error)
      if (syn.warn) out.warn(syn.warn)
    }

    snapshots.push({ rel, pack })
    const floor = lemmaFloor(pack.cefr)
    const extra = pack.cefr === 'c2' ? ` (C2_MIN=${C2_MIN})` : ''
    const bytes = canonicalPackBytes(raw)
    const kb = (bytes / 1024).toFixed(1)
    totalBytes += bytes
    byteSnapshots.push({ rel, bytes })
    langBytes.set(pack.lang, (langBytes.get(pack.lang) ?? 0) + bytes)
    if (selected) {
      out.log(
        `ok ${rel} — ${pack.lemmas.length} lemmas (${pack.lang}/${pack.cefr}, floor ${floor}${extra}, ${kb} KB)`,
      )
    }
  }

  // Pack-size sanity (ADR 0006/0026, #248): report per-language and total so
  // the --grow capacity run can diff it in the workflow log.
  for (const [lang, bytes] of [...langBytes.entries()].sort()) {
    out.log(`public/packs/${lang}: ${(bytes / 1024 / 1024).toFixed(2)} MB across 6 packs`)
  }
  out.log(
    `public/packs total: ${(totalBytes / 1024 / 1024).toFixed(2)} MB across ${snapshots.length} packs`,
  )

  // ADR 0058 budget guard, fail-closed.
  errors.push(...checkPackBudget(byteSnapshots))
  errors.push(...collectPackPinErrors(pinPacks, loadPackPin()))
  errors.push(...checkCompleteness(rels))
  errors.push(...exclusiveConflicts(snapshots))
  errors.push(
    ...packDupeErrors(
      snapshots.map(({ rel, pack }) => ({ rel, lang: pack.lang, lemmas: pack.lemmas })),
      loadAccentAllowlist(),
    ),
  )

  // Hint ceiling: read committed caches only (fail closed). Build lemma maps after every pack parsed.
  let enTags: Map<string, string>
  let stemCache: ReturnType<typeof loadHintStemCache>
  try {
    enTags = loadEnEasiestCefr()
    stemCache = loadHintStemCache()
  } catch (e) {
    out.error(e instanceof Error ? e.message : e)
    return true
  }
  const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)
  for (const { rel, pack } of snapshots) {
    errors.push(
      ...checkHintCeiling(rel, pack, lemmaEasiestByLang, stemCache, enTags),
    )
  }

  // Semantic artefacts must follow the same slot order (#415).
  const bandsByLang = new Map<PackLang, { cefr: PackCefr; words: { word: string }[] }[]>()
  for (const { pack } of snapshots) {
    const bands = bandsByLang.get(pack.lang) ?? []
    bands.push({ cefr: pack.cefr, words: pack.lemmas.map((lemma) => ({ word: lemma.word })) })
    bandsByLang.set(pack.lang, bands)
  }
  const lemmasByLang = new Map<PackLang, { word: string }[]>()
  const pinByLang = new Map<PackLang, string>()
  const pinFile = loadPackPin()
  for (const lang of PACK_LANGS) {
    const bands = bandsByLang.get(lang) ?? []
    bands.sort((a, b) => PACK_CEFR_LEVELS.indexOf(a.cefr) - PACK_CEFR_LEVELS.indexOf(b.cefr))
    lemmasByLang.set(lang, bands.flatMap((band) => band.words))
    pinByLang.set(lang, semanticPin(pinFile, lang))
  }
  const semanticRoot = path.join(import.meta.dir, '..', 'public', 'semantic')
  errors.push(...checkSemanticDir({ root: semanticRoot, lemmasByLang, pinByLang, denylist: loadDenylist() }))
  for (const line of semanticSizeReport(semanticRoot)) out.log(line)

  if (errors.length) {
    for (const e of errors) out.error(e)
    return true
  }

  out.log(`packs:check passed (${snapshots.length} file${snapshots.length === 1 ? '' : 's'})`)
  return false
}

loadMembershipCache()

/**
 * Optional --lang=de --levels=a1 scope (#410): only the selected packs get the
 * per-file gate checks below. Everything cross-pack (pin, budget, completeness,
 * exclusive bands, accent pairs, hint ceiling) is still computed over ALL 36
 * packs, so a scoped local run cannot mask a global failure; CI runs unscoped.
 */
function parseScope(): { langs: PackLang[]; levels: PackCefr[] } {
  const langs: PackLang[] = []
  const levels: PackCefr[] = []
  for (const a of process.argv.slice(2)) {
    if (a.startsWith('--lang=')) {
      for (const v of a.slice('--lang='.length).split(',')) {
        const id = v.trim().toLowerCase()
        if (!isPackLang(id)) throw new Error(`invalid --lang=${id}`)
        langs.push(id)
      }
    } else if (a.startsWith('--levels=')) {
      for (const v of a.slice('--levels='.length).split(',')) {
        const id = v.trim().toLowerCase()
        if (!isPackCefr(id)) throw new Error(`invalid --levels=${id}`)
        levels.push(id)
      }
    } else {
      throw new Error(`unknown arg ${a}`)
    }
  }
  return {
    langs: langs.length ? langs : [...PACK_LANGS],
    levels: levels.length ? levels : [...PACK_CEFR_LEVELS],
  }
}
const scope = parseScope()
const isSelected = (rel: string): boolean => {
  const [lang, file] = rel.split('/')
  const cefr = (file ?? '').replace(/\.json$/, '')
  return scope.langs.includes(lang as PackLang) && scope.levels.includes(cefr as PackCefr)
}

const files = await walkJson(ROOT)
if (files.length === 0) {
  console.error(`No pack JSON under ${ROOT}`)
  process.exit(1)
}

let failed = false
let cacheMissInCi = false
// Locally, misses are collected and resolved with only the missed languages' dicts.
// In CI a miss still throws MembershipDictsNeeded and fails closed.
if (!failClosedOnHunspellMiss()) {
  await ensureDicts()
  deferMembershipMisses()
}
try {
  try {
    // Misses answer true provisionally; resolve them and rerun from the cache.
    // Loop in case a pass threw early or a flipped verdict reaches new words.
    // Terminates: every resolved miss becomes a cache hit, so each round strictly
    // shrinks the finite set of unknown (lang, word) keys the packs can produce.
    let lines: Line[]
    for (;;) {
      lines = []
      let thrown: unknown = null
      try {
        failed = await checkAll(files, lines)
      } catch (e) {
        thrown = e
      }
      const misses = takeMembershipMisses()
      if (thrown && !misses.length) throw thrown
      if (!misses.length) break
      console.error(`packs:check: ${misses.length} Hunspell verdict cache misses — resolving`)
      await resolveMembershipMisses(misses)
    }
    for (const [kind, m] of lines) console[kind](m)
  } catch (e) {
    if (!(e instanceof MembershipDictsNeeded)) throw e
    cacheMissInCi = true
    console.error(
      'packs:check: Hunspell verdict cache miss. Run bun run packs:check locally and commit scripts/data/hunspell-verdicts.json',
    )
  }
} finally {
  if (!cacheMissInCi && writeMembershipCache()) {
    console.error(
      '::warning::packs:check rewrote scripts/data/hunspell-verdicts.json — commit it so the next run skips Hunspell',
    )
  }
}

if (cacheMissInCi) process.exit(1)

if (failed) process.exit(1)
