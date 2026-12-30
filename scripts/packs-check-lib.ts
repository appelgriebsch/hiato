/**
 * Pack completeness, exclusive bands, floors, license matrix (ADR 0026–0029),
 * #24 name/Hunspell/chip gates, pack-language gloss (ADR 0030), and the #362
 * chip language gate (gate languages, pt first: every chip token must be a
 * word of the pack language per Hunspell; no letter-less `[]`-style chips).
 * Pure helpers so bun:test can cover exclusive/license without walking disk twice.
 */
import {
  EXAMPLE_SENTENCE_MAX,
  FAMILY_MAX,
  IPA_MAX,
  PACK_CEFR_LEVELS,
  PACK_CEFRS,
  PACK_LANGS,
  PACK_POS,
  isPackCefr,
  isPackLang,
  isPackPos,
  type PackCefr,
  type PackLang,
  type PackPos,
  type WordPack,
} from '../src/packs/schema'
import { spoilerContains } from '../src/packs/spoilers'
import { isDeniedGlossToken, isDeniedLemma, isDeniedTextToken, letterTokens, loadDenylist, nfcUpper, spellingKey } from './lemma-denylist'
import { isReintroduceDenied, loadReintroduceDeny } from './lemma-reintroduce'
import { listedNameRejected, loadNameList, onNameList } from './lemma-names'
import { GATE_VERSION, isCurrentPass } from './example-gate'
import { exampleSkipped } from './example-sentences'
import { aunAsiMismatch, capitalizedNameRejected, sentenceContentAllowed } from './example-sentence-rules'
import { stockNameInText } from './tatoeba-stock-names'
import { isFrPersonGloss, isItNameOrPlaceGloss, isNameOrPlaceGloss, isPersonNameGloss } from './name-gloss'
import { isTemplateGloss, isWrongLanguageGloss, TEMPLATE_GLOSS_RE } from './gloss-quality'
import { dictsReady, isWordOfLang, membershipCacheArmed } from './lang-membership'
import {
  SYNONYM_CHIP_CAP,
  SYNONYM_COVERAGE_FLOOR,
  invalidSynonymChipReason,
  synonymCoverageRatio,
} from './synonym-chips'
import { EXISTING_CEFRS, foldKey, hangmanOk } from './pack-select'
import {
  buildLemmaEasiestByLang,
  hintCeilingViolations,
  isHintCeilingEnforcedRel,
  type PackBandSnapshot,
} from './hint-ceiling'
import {
  extrasGateKey,
  isCurrentExtrasPass,
  EXTRAS_GATE_VERSION,
  type ExtrasGateLog,
} from './extras-gate'

export { GATE_VERSION, isCurrentPass }

/**
 * ADR 0055 / #316: every shipped `ipa` / `family` must have a passing entry in
 * the committed gate log (scripts/data/lemma-extras-gate.json), the logged value
 * must match the pack exactly (tamper guard), and the entry must be current.
 */
export function checkExtrasGate(
  rel: string,
  pack: WordPack,
  gate: ExtrasGateLog,
): string[] {
  const errors: string[] = []
  for (const L of pack.lemmas) {
    for (const field of ['ipa', 'family'] as const) {
      const value = field === 'ipa' ? L.ipa : L.family
      if (value === undefined) continue
      const key = extrasGateKey(pack.lang, L.word, field)
      const entry = gate[key]
      const shown = field === 'ipa' ? `"${value}"` : JSON.stringify(value)
      if (!entry) {
        errors.push(
          `${rel}: ${field} for "${L.word}" has no gate entry (scripts/data/lemma-extras-gate.json) — run scripts/lemma-extras.ts`,
        )
        continue
      }
      if (entry.verdict !== 'pass') {
        errors.push(
          `${rel}: ${field} for "${L.word}" is gated ${entry.verdict.toUpperCase()} — ${shown}`,
        )
        continue
      }
      if (!isCurrentExtrasPass(entry)) {
        errors.push(
          `${rel}: ${field} for "${L.word}" has a stale gate entry (gate ${entry.gate ?? 'none'}, need ${EXTRAS_GATE_VERSION}) — re-run scripts/lemma-extras.ts`,
        )
        continue
      }
      const logged = field === 'ipa' ? entry.value : JSON.stringify(entry.value)
      const want = field === 'ipa' ? value : JSON.stringify(value)
      if (logged !== want) {
        errors.push(
          `${rel}: ${field} for "${L.word}" differs from the gated value — ${shown} vs gate ${logged}`,
        )
      }
    }
  }
  return errors
}

/**
 * ADR 0055: one `/…/` IPA transcription. Allowlist = all Latin-script letters
 * (\p{Script=Latin} — wiktextract transcriptions use precomposed Latin vowels
 * like ã õ ø œ ŋ, not only IPA Extensions), IPA Extensions (U+0250–02AF),
 * Spacing Modifier Letters (U+02B0–02FF, covers stress / length / aspiration
 * marks), Combining Diacritical Marks (any Unicode mark, \p{M}, covers
 * U+0300–036F and the double tie U+0361), undertie (U+203F), syllable break
 * `.` and ASCII secondary stress `'`. No spaces — one word.
 */
export const IPA_FORM_RE =
  /^\/[\p{Script=Latin}\u0250-\u02AF\u02B0-\u02FF\p{M}\u203F.']+\/$/u

/** Hunspell, or a committed verdict cache that can answer without loading it. */
function membershipActive(): boolean {
  return dictsReady() || membershipCacheArmed()
}

export const PACK_MIN = 350
/** ADR 0058 amends ADR 0028: the C2 floor is 350 like every other band. */
export const C2_MIN = 350
/** Fail-closed byte budget per language (6 packs), ADR 0058. */
export const PACK_LANG_MAX_BYTES = 2.5 * 1024 * 1024
/** Fail-closed byte budget across all shipped packs, ADR 0058. */
export const PACK_TOTAL_MAX_BYTES = 12 * 1024 * 1024
/** Warn (do not fail) when B2, C1, or C2 synonym coverage is under 70%. */
export const SYNONYM_WARN = 0.7
/** Fail C1/C2 only if synonym coverage is ~0 (pipeline broken). Not applied to B2. */
export const SYNONYM_BROKEN = 0.05

const DENY = loadDenylist()
const NAMES = loadNameList()
// #426: a lemma QA already replaced in-slot must not ship again (hard fail).
const REINTRODUCE = loadReintroduceDeny()

export type PackSnapshot = {
  rel: string
  pack: WordPack
}

export function expectedPackCount(): number {
  return PACK_LANGS.length * PACK_CEFRS.length
}

export function expectedPackRels(): string[] {
  return PACK_LANGS.flatMap((lang) =>
    PACK_CEFRS.map((cefr) => `${lang}/${cefr}.json`),
  )
}

export function packPathPattern(): RegExp {
  return new RegExp(
    `^(${PACK_LANGS.join('|')})/(${PACK_CEFR_LEVELS.join('|')})\\.json$`,
  )
}

export function lemmaFloor(cefr: PackCefr): number {
  return cefr === 'c2' ? C2_MIN : PACK_MIN
}

export type PackByteSnapshot = {
  rel: string
  bytes: number
}

/**
 * Canonical on-device bytes of a pack: `JSON.stringify` of the parsed pack —
 * byte-for-byte what the localStorage mirror (`writeLocal`) and the SW cache
 * (decoded body, verified in Chromium) hold, not the pretty on-disk bytes
 * (#412/#424). Pack writers emit this minified form plus one trailing newline.
 */
export function canonicalPackBytes(pack: unknown): number {
  return Buffer.byteLength(JSON.stringify(pack), 'utf8')
}

/**
 * ADR 0058 budget guard, pure so bun:test can cover it: ≤ PACK_LANG_MAX_BYTES
 * per language and ≤ PACK_TOTAL_MAX_BYTES across all packs, measured in
 * canonical bytes (#412/#424). Returns errors.
 */
export function checkPackBudget(files: readonly PackByteSnapshot[]): string[] {
  const errors: string[] = []
  const perLang = new Map<string, number>()
  let total = 0
  for (const { rel, bytes } of files) {
    const lang = rel.split('/')[0] ?? rel
    perLang.set(lang, (perLang.get(lang) ?? 0) + bytes)
    total += bytes
  }
  const mb = (b: number) => (b / 1024 / 1024).toFixed(2)
  for (const [lang, bytes] of [...perLang.entries()].sort()) {
    if (bytes > PACK_LANG_MAX_BYTES) {
      errors.push(
        `public/packs/${lang}: ${mb(bytes)} MB exceeds the per-language budget ${mb(PACK_LANG_MAX_BYTES)} MB (ADR 0058)`,
      )
    }
  }
  if (total > PACK_TOTAL_MAX_BYTES) {
    errors.push(
      `public/packs total: ${mb(total)} MB exceeds the budget ${mb(PACK_TOTAL_MAX_BYTES)} MB (ADR 0058)`,
    )
  }
  return errors
}

export function licenseBlob(pack: Pick<WordPack, 'license' | 'attribution'>): string {
  return [pack.license, ...pack.attribution].join('\n')
}

function hasCcBySa(blob: string): boolean {
  return /cc-by-sa/i.test(blob)
}

function hasCc0(blob: string): boolean {
  return /cc0/i.test(blob)
}

/** EN A1–B2 are CEFR-J Wordlist terms; every other pack is SA (ADR 0029, #169, #171). */
export function requiresCcBySa(lang: PackLang, cefr: PackCefr): boolean {
  return lang !== 'en' || cefr === 'c1' || cefr === 'c2'
}

/** No shipped learner pack is a CC0 dedication. CEFR-J requires citation. */
export function requiresCc0Style(_lang: PackLang, _cefr: PackCefr): boolean {
  return false
}

export function checkPackLicense(rel: string, pack: WordPack): string | null {
  const blob = licenseBlob(pack)
  const sa = hasCcBySa(blob)
  const cc0 = hasCc0(blob)
  const level = `${pack.lang.toUpperCase()} ${pack.cefr.toUpperCase()}`

  if (cc0) {
    return `${rel}: ${level} must not be labelled CC0`
  }

  if (requiresCcBySa(pack.lang, pack.cefr)) {
    if (!sa) {
      return `${rel}: ${level} license/attribution must mention CC-BY-SA`
    }
    return null
  }

  if (sa) {
    return `${rel}: ${level} must not be labelled CC-BY-SA (CEFR-J Wordlist terms)`
  }
  if (!/cefr-j/i.test(blob) || !/tono/i.test(blob)) {
    return `${rel}: ${level} must cite the CEFR-J Wordlist / Tono Laboratory`
  }
  return null
}

/** GitHub Actions and Cloudflare Pages set CI. A verdict-cache miss must fail there without loading Hunspell. */
export function failClosedOnHunspellMiss(env: { CI?: string } = process.env): boolean {
  return env.CI === 'true' || env.CI === '1'
}

export function checkLemmaFloor(rel: string, pack: WordPack): string | null {
  const floor = lemmaFloor(pack.cefr)
  if (pack.lemmas.length < floor) {
    return `${rel}: lemma count ${pack.lemmas.length} is below floor ${floor} (ADR 0026/0028)`
  }
  return null
}

/** One CEFR-gate verdict per shipped example (ADR 0048; written by scripts/example-sentences.ts). */
export type ExampleGateEntry = {
  sentence: string
  source: 'tatoeba' | 'mistral' | 'fixture'
  verdict: 'pass' | 'reject'
  level: string
  at: string
  gate?: number
  reason?: string
}

export type ExampleGateLog = Record<string, ExampleGateEntry>

export function exampleGateKey(rel: string, word: string): string {
  return `${rel}|${nfcUpper(word)}`
}

/**
 * ADR 0048: every shipped `example` must have a passing entry in the gate log,
 * the logged sentence must match the pack exactly (tamper guard), the entry must
 * be gate version 2 (version 1 / missing is stale — #247 reopen),
 * the example must not contain a capitalised Tatoeba stock name (including
 * the lemma's own spelling, except in German, #279), and a skip-listed lemma
 * must have none.
 */
export function checkExampleGate(
  rel: string,
  pack: WordPack,
  gate: ExampleGateLog,
): string[] {
  const errors: string[] = []
  for (const L of pack.lemmas) {
    if (L.example === undefined) continue
    if (exampleSkipped(pack.lang, pack.cefr, L.word)) {
      errors.push(
        `${rel}: example for "${L.word}" is on the no-example list (scripts/data/example-skip.txt) — "${L.example}"`,
      )
      continue
    }
    if (aunAsiMismatch(L.example, L.word)) {
      errors.push(
        `${rel}: example for "${L.word}" uses unaccented "aun" (even), not gloss todavía — "${L.example}"`,
      )
      continue
    }
    const stock = stockNameInText(L.example, L.word, pack.lang)
    if (stock) {
      errors.push(
        `${rel}: example for "${L.word}" contains Tatoeba stock name "${stock}" — "${L.example}"`,
      )
      continue
    }
    if (!sentenceContentAllowed(L.example, pack.lang, L.word)) {
      errors.push(
        `${rel}: example for "${L.word}" fails current denylist or person name rules — "${L.example}"`,
      )
      continue
    }
    const entry = gate[exampleGateKey(rel, L.word)]
    if (!entry) {
      errors.push(
        `${rel}: example for "${L.word}" has no CEFR gate entry (scripts/data/example-gate.json) — run scripts/example-sentences.ts`,
      )
      continue
    }
    if (entry.verdict !== 'pass') {
      errors.push(
        `${rel}: example for "${L.word}" is gated ${entry.verdict.toUpperCase()} (above level or rejected) — "${L.example}"`,
      )
      continue
    }
    if (!isCurrentPass(entry)) {
      errors.push(
        `${rel}: example for "${L.word}" has a stale gate entry (gate ${entry.gate ?? 'none'}, need ${GATE_VERSION}) — re-run scripts/example-sentences.ts`,
      )
      continue
    }
    if (entry.sentence !== L.example) {
      errors.push(
        `${rel}: example for "${L.word}" differs from the gated sentence — "${L.example}" vs gate "${entry.sentence}"`,
      )
    }
  }
  return errors
}

export function synonymCoverage(pack: WordPack): number {
  if (pack.lemmas.length === 0) return 0
  const withSyn = pack.lemmas.filter(
    (L) => Array.isArray(L.synonyms) && L.synonyms.length > 0,
  ).length
  return withSyn / pack.lemmas.length
}

export function checkSynonymCoverage(
  rel: string,
  pack: WordPack,
): { error: string | null; warn: string | null } {
  if ((EXISTING_CEFRS as readonly string[]).includes(pack.cefr)) {
    // #362: same chip gate predicate as validatePack, so coverage and
    // validation can never drift apart.
    const pct = synonymCoverageRatio(
      pack.lemmas,
      DENY,
      pack.lang,
      membershipActive() ? isWordOfLang : undefined,
    )
    if (pct < SYNONYM_COVERAGE_FLOOR) {
      return {
        error: `${rel}: synonym chip coverage ${(pct * 100).toFixed(1)}% is below ${(SYNONYM_COVERAGE_FLOOR * 100).toFixed(0)}%`,
        warn: null,
      }
    }
    return { error: null, warn: null }
  }
  const scored = pack.cefr === 'b2' || pack.cefr === 'c1' || pack.cefr === 'c2'
  if (!scored) return { error: null, warn: null }
  const pct = synonymCoverage(pack)
  if ((pack.cefr === 'c1' || pack.cefr === 'c2') && pct < SYNONYM_BROKEN) {
    return {
      error: `${rel}: C1/C2 synonym coverage ${(pct * 100).toFixed(0)}% looks broken (pipeline ~0)`,
      warn: null,
    }
  }
  if (pct < SYNONYM_WARN) {
    return {
      error: null,
      warn: `${rel}: synonym coverage ${(pct * 100).toFixed(0)}% < ${(SYNONYM_WARN * 100).toFixed(0)}% (unique referents allowed; not failing)`,
    }
  }
  return { error: null, warn: null }
}

/**
 * A lemma may appear in at most one pack per language (ADR 0028).
 * A1–B1 fold-key duplicates are not exempt (#208).
 */
function exclusiveFoldLabel(lang: string): string {
  if (lang === 'de') return 'DE ß/SS fold'
  if (lang === 'fr') return 'FR È/É fold'
  return 'exact match'
}

export function exclusiveConflicts(files: PackSnapshot[]): string[] {
  const first = new Map<string, string>()
  const errors: string[] = []
  for (const { rel, pack } of files) {
    for (const L of pack.lemmas) {
      const key = `${pack.lang}:${foldKey(pack.lang, L.word)}`
      const prev = first.get(key)
      if (prev && prev !== rel) {
        errors.push(
          `lemma "${L.word}" in ${prev} and ${rel} (exclusive bands; ${exclusiveFoldLabel(pack.lang)})`,
        )
      } else if (!prev) {
        first.set(key, rel)
      }
    }
  }
  return errors
}

export function checkCompleteness(rels: string[]): string[] {
  const errors: string[] = []
  const expected = expectedPackRels()
  const want = expectedPackCount()
  const pathRe = packPathPattern()
  const seen = new Set<string>()

  for (const rel of rels) {
    const posix = rel.split('\\').join('/')
    if (!pathRe.test(posix)) {
      errors.push(`${rel}: stray JSON (expected packs/{lang}/{cefr}.json)`)
      continue
    }
    seen.add(posix)
  }

  if (rels.length !== want) {
    errors.push(
      `expected exactly ${want} pack files (PACK_LANGS × PACK_CEFRS), found ${rels.length}`,
    )
  }

  for (const rel of expected) {
    if (!seen.has(rel)) {
      errors.push(`missing shipped pack public/packs/${rel}`)
    }
  }

  return errors
}

function assertString(v: unknown, label: string): string {
  if (typeof v !== 'string' || !v.trim()) {
    throw new Error(`${label} must be a non-empty string`)
  }
  return v
}

export function validatePack(raw: unknown, file: string): WordPack {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${file}: root must be an object`)
  }
  const o = raw as Record<string, unknown>

  if (typeof o.version !== 'number' || !Number.isFinite(o.version)) {
    throw new Error(`${file}: version must be a number`)
  }
  if (!isPackLang(o.lang)) {
    throw new Error(`${file}: lang must be en|de|es|pt|fr`)
  }
  if (!isPackCefr(o.cefr)) {
    throw new Error(`${file}: cefr must be ${PACK_CEFR_LEVELS.join('|')}`)
  }
  assertString(o.license, `${file}: license`)
  if (!Array.isArray(o.attribution) || o.attribution.length === 0) {
    throw new Error(`${file}: attribution must be a non-empty string[]`)
  }
  for (const [i, a] of o.attribution.entries()) {
    assertString(a, `${file}: attribution[${i}]`)
  }
  if (!Array.isArray(o.lemmas) || o.lemmas.length === 0) {
    throw new Error(`${file}: lemmas must be a non-empty array`)
  }

  const seenFold = new Set<string>()
  const lemmas = o.lemmas.map((entry, i) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`${file}: lemmas[${i}] must be an object`)
    }
    const e = entry as Record<string, unknown>
    const word = assertString(e.word, `${file}: lemmas[${i}].word`).normalize('NFC')
    if (!hangmanOk(o.lang as PackLang, word)) {
      throw new Error(
        `${file}: lemmas[${i}] hangman — "${word}" must be 3–10 letters of ${o.lang}`,
      )
    }
    const fold = foldKey(o.lang as PackLang, word)
    if (seenFold.has(fold)) {
      throw new Error(`${file}: lemmas[${i}] duplicate fold-key "${word}"`)
    }
    seenFold.add(fold)
    const gloss = assertString(e.gloss, `${file}: lemmas[${i}].gloss`).normalize(
      'NFC',
    )
    let synonyms: string[] | undefined
    if (e.synonyms !== undefined) {
      if (!Array.isArray(e.synonyms)) {
        throw new Error(`${file}: lemmas[${i}].synonyms must be an array`)
      }
      // #426: an empty chip array is a writer bug, not a unique referent —
      // writers must omit the key instead of writing `[]` (same for blanks).
      if (e.synonyms.length === 0) {
        throw new Error(
          `${file}: lemmas[${i}].synonyms is an empty array — omit the key for a unique referent`,
        )
      }
      if (e.synonyms.length > SYNONYM_CHIP_CAP) {
        throw new Error(
          `${file}: lemmas[${i}] synonyms length ${e.synonyms.length} exceeds cap ${SYNONYM_CHIP_CAP}`,
        )
      }
      synonyms = e.synonyms.map((s, j) => {
        const raw = assertString(s, `${file}: lemmas[${i}].synonyms[${j}]`)
        if (!raw.trim()) {
          throw new Error(`${file}: lemmas[${i}].synonyms[${j}] is blank — omit empty chips (#426)`)
        }
        for (const tok of letterTokens(raw)) {
          if (capitalizedNameRejected(o.lang as PackLang, tok)) {
            throw new Error(
              `${file}: lemmas[${i}] synonyms[${j}] person-name list — "${raw}"`,
            )
          }
        }
        // #362 / #366: every pack language is chip-gated — every chip token
        // must be a word of the pack language (Hunspell).
        const reason = invalidSynonymChipReason(
          word,
          raw,
          DENY,
          o.lang as string,
          membershipActive() ? isWordOfLang : undefined,
        )
        if (reason) {
          throw new Error(
            `${file}: lemmas[${i}] synonyms[${j}] ${reason} — "${raw}"`,
          )
        }
        return raw.normalize('NFC')
      })
    }

    if (isDeniedLemma(word, DENY, o.lang as string)) {
      throw new Error(`${file}: lemmas[${i}] denylist — lemma "${word}"`)
    }
    // #426: a QA-replaced lemma (lemma-reintroduce-deny.txt) must not ship —
    // #423 grow re-appended several of these as new slots.
    if (isReintroduceDenied(word, o.lang as string, REINTRODUCE)) {
      throw new Error(`${file}: lemmas[${i}] reintroduce-deny — lemma "${word}"`)
    }
    for (const tok of letterTokens(gloss)) {
      if (isDeniedGlossToken(tok, o.lang as string, word, DENY)) {
        throw new Error(`${file}: lemmas[${i}] denylist — gloss "${word}" token "${tok}"`)
      }
    }
    if (membershipActive() && !isWordOfLang(o.lang as PackLang, word)) {
      throw new Error(
        `${file}: lemmas[${i}] not a word of ${o.lang} — "${word}"`,
      )
    }
    if (isTemplateGloss(gloss)) {
      throw new Error(
        `${file}: lemmas[${i}] template gloss — "${word}" matches ${TEMPLATE_GLOSS_RE}`,
      )
    }
    if (
      isWrongLanguageGloss(
        o.lang as string,
        gloss,
        membershipActive() ? isWordOfLang : undefined,
        // #357: glosses get the strict free-text-English membership vote;
        // examples may legitimately quote a loanword ("sold out").
        { strictMembership: true },
      )
    ) {
      throw new Error(
        `${file}: lemmas[${i}] gloss not in pack language ${o.lang} — "${word}" / "${gloss}"`,
      )
    }
    // #366: a name-list lemma fails whatever the gloss says, unless the
    // homograph allowlist records a common-word reading for this language.
    if (listedNameRejected(o.lang as string, word, NAMES)) {
      throw new Error(`${file}: lemmas[${i}] person-name list — "${word}"`)
    }
    if (
      (onNameList(word, NAMES) && isPersonNameGloss(gloss, o.lang as string)) ||
      (o.lang === 'fr' && isFrPersonGloss(gloss)) ||
      (o.lang === 'it' && isItNameOrPlaceGloss(gloss)) ||
      isNameOrPlaceGloss(gloss, o.lang as string)
    ) {
      throw new Error(
        `${file}: lemmas[${i}] person-name gloss — "${word}" / "${gloss}"`,
      )
    }
    if (gloss && spoilerContains(gloss, word)) {
      throw new Error(
        `${file}: lemmas[${i}] spoiler — gloss contains lemma "${word}"`,
      )
    }
    if (synonyms) {
      for (const [j, s] of synonyms.entries()) {
        if (spoilerContains(s, word)) {
          throw new Error(
            `${file}: lemmas[${i}] spoiler — synonyms[${j}] contains lemma "${word}"`,
          )
        }
      }
    }

    let example: string | undefined
    if (e.example !== undefined) {
      example = assertString(e.example, `${file}: lemmas[${i}].example`).normalize('NFC')
      if (example.length > EXAMPLE_SENTENCE_MAX) {
        throw new Error(
          `${file}: lemmas[${i}] example length ${example.length} exceeds cap ${EXAMPLE_SENTENCE_MAX} — "${word}"`,
        )
      }
      if (!spoilerContains(example, word)) {
        throw new Error(
          `${file}: lemmas[${i}] example must contain the lemma as a whole word — "${word}" / "${example}"`,
        )
      }
      if (
        isWrongLanguageGloss(
          o.lang as string,
          example,
          membershipActive() ? isWordOfLang : undefined,
        )
      ) {
        throw new Error(
          `${file}: lemmas[${i}] example not in pack language ${o.lang} — "${word}" / "${example}"`,
        )
      }
      // #363: scan example sentences like glosses (profanity/slur exact hits +
      // patterns, gloss-exempt aware, own lemma skipped).
      for (const tok of letterTokens(example)) {
        if (isDeniedGlossToken(tok, o.lang as string, word, DENY)) {
          throw new Error(
            `${file}: lemmas[${i}] denylist — example "${word}" token "${tok}"`,
          )
        }
      }
    }

    // ADR 0055: optional pos / ipa / family extras (EndCard-only, anti-spoiler).
    let pos: PackPos | undefined
    if (e.pos !== undefined) {
      if (!isPackPos(e.pos)) {
        throw new Error(
          `${file}: lemmas[${i}].pos must be ${PACK_POS.join('|')} — "${String(e.pos)}"`,
        )
      }
      pos = e.pos
    }

    let ipa: string | undefined
    if (e.ipa !== undefined) {
      ipa = assertString(e.ipa, `${file}: lemmas[${i}].ipa`).normalize('NFC')
      if (!IPA_FORM_RE.test(ipa)) {
        throw new Error(
          `${file}: lemmas[${i}] ipa must be one /…/ transcription in the IPA allowlist — "${word}" / "${ipa}"`,
        )
      }
      if (ipa.length > IPA_MAX) {
        throw new Error(
          `${file}: lemmas[${i}] ipa length ${ipa.length} exceeds cap ${IPA_MAX} — "${word}"`,
        )
      }
    }

    let family: string[] | undefined
    if (e.family !== undefined) {
      if (!Array.isArray(e.family)) {
        throw new Error(`${file}: lemmas[${i}].family must be an array`)
      }
      if (e.family.length > FAMILY_MAX) {
        throw new Error(
          `${file}: lemmas[${i}] family length ${e.family.length} exceeds cap ${FAMILY_MAX} — "${word}"`,
        )
      }
      const seenFamily = new Set<string>()
      family = e.family.map((f, j) => {
        const raw = assertString(f, `${file}: lemmas[${i}].family[${j}]`).normalize('NFC')
        if (spellingKey(raw) === spellingKey(word)) {
          throw new Error(
            `${file}: lemmas[${i}] family[${j}] must differ from the lemma — "${raw}"`,
          )
        }
        if (spoilerContains(raw, word)) {
          throw new Error(
            `${file}: lemmas[${i}] spoiler — family[${j}] contains lemma "${word}" — "${raw}"`,
          )
        }
        if (isDeniedTextToken(raw, o.lang as string, word, DENY)) {
          throw new Error(`${file}: lemmas[${i}] denylist — family[${j}] "${raw}"`)
        }
        // Same token pass as synonym chips, so hyphen/slash-joined denied
        // tokens inside an entry are caught too.
        for (const tok of letterTokens(raw)) {
          if (isDeniedTextToken(tok, o.lang as string, word, DENY)) {
            throw new Error(
              `${file}: lemmas[${i}] denylist — family[${j}] token "${tok}" — "${raw}"`,
            )
          }
          if (capitalizedNameRejected(o.lang as PackLang, tok)) {
            throw new Error(
              `${file}: lemmas[${i}] family[${j}] person-name list — "${raw}"`,
            )
          }
        }
        if (membershipActive() && !isWordOfLang(o.lang as PackLang, raw)) {
          throw new Error(
            `${file}: lemmas[${i}] family[${j}] not a word of ${o.lang} — "${raw}"`,
          )
        }
        const key = nfcUpper(raw)
        if (seenFamily.has(key)) {
          throw new Error(
            `${file}: lemmas[${i}] family[${j}] duplicate — "${raw}"`,
          )
        }
        seenFamily.add(key)
        return raw
      })
    }

    return { word, gloss, synonyms, example, pos, ipa, family }
  })

  return {
    version: o.version,
    lang: o.lang,
    cefr: o.cefr,
    license: o.license as string,
    attribution: o.attribution as string[],
    lemmas,
  }
}

export { buildLemmaEasiestByLang, isHintCeilingEnforcedRel }

/**
 * #357: POS-vs-gloss consistency heuristic. German learner glosses of the
 * form "jemand/etwas, der/die/das …" define a noun (or participial adjective),
 * never a verb — a verb tagged lemma with such a gloss contradicts its gloss.
 * High-precision on purpose: accusative verb glosses ("jemanden töten") do not
 * match because they lack the comma + relative pronoun.
 */
export const DE_RELATIVE_CLAUSE_GLOSS_RE = /^(?:jemand|etwas)\s*,\s*(?:der|die|das|was|wer)\b/i

/**
 * #358: English infinitive glosses ("to …") define a verb. A lemma tagged
 * noun/adjective/adverb with such a gloss contradicts its gloss — for dual-use
 * words the gloss and POS must describe the same sense.
 */
export const EN_INFINITIVE_GLOSS_RE = /^to\s/i

/**
 * #426: a FR Gloss that names a conjugated form of another verb ("forme du
 * verbe savoir au futur pour 'je'" — the SAURAI shape) defines a verb form,
 * never a citation-form lemma. High-precision on purpose: the tense/person
 * word is required, so "forme du verbe loser"-style shipped rows without a
 * tense marker do not match (already-shipped drifts are out of scope).
 */
export const FR_VERB_FORM_GLOSS_RE =
  /\bforme\s+(?:du|d’un|d'un|d'une)\s+verbe\b[^.;]*\b(?:futur|présent|passé|imparfait|conditionnel|subjonctif|impératif|participe|infinitif)\b/i

/**
 * #426: the IT twin — "forma del passato remoto del verbo …" (the SCESE
 * shape). Requires both a tense word and `verbo`, so noun glosses that merely
 * contain "forma" ("forma d’arte …") do not match.
 */
export const IT_VERB_FORM_GLOSS_RE =
  /\bforma\b[^.;]*\b(?:passato remoto|congiuntivo|imperfetto|presente|condizionale|gerundio|participio|infinito|futuro|imperativo)\b[^.;]*\bverbo\b/i

export function posGlossMismatchErrors(
  rel: string,
  pack: WordPack,
): string[] {
  const errors: string[] = []
  for (const L of pack.lemmas) {
    if (pack.lang === 'de') {
      if (L.pos !== 'verb') continue
      if (!L.gloss || !DE_RELATIVE_CLAUSE_GLOSS_RE.test(L.gloss)) continue
      errors.push(
        `${rel}: pos-vs-gloss — "${L.word}" is tagged verb but the gloss "${L.gloss}" defines a noun/participle`,
      )
    } else if (pack.lang === 'en') {
      if (L.pos === 'verb') continue
      if (!L.gloss || !EN_INFINITIVE_GLOSS_RE.test(L.gloss.trimStart())) continue
      errors.push(
        `${rel}: pos-vs-gloss — "${L.word}" is tagged ${L.pos ?? 'none'} but the gloss "${L.gloss}" starts with "to …": retag the POS as verb or reword the Gloss so both describe the same sense (#358)`,
      )
    } else if (pack.lang === 'fr' || pack.lang === 'it') {
      // #426: a verb-form Gloss must not carry a non-verb POS — a conjugated
      // form is not a citation-form lemma (#360/#361 policy).
      if (L.pos === 'verb') continue
      const re = pack.lang === 'fr' ? FR_VERB_FORM_GLOSS_RE : IT_VERB_FORM_GLOSS_RE
      if (!L.gloss || !re.test(L.gloss)) continue
      errors.push(
        `${rel}: pos-vs-gloss — "${L.word}" is tagged ${L.pos ?? 'none'} but the gloss "${L.gloss}" names a verb form: replace the lemma in-slot or reword the Gloss (#426)`,
      )
    }
  }
  return errors
}

/**
 * Enforce hint ceiling for pack-lang A1–C2 rels (all twenty-four).
 * lemmaEasiestByLang must be built from the full snapshot AFTER every pack is parsed.
 */
export function checkHintCeiling(
  rel: string,
  pack: WordPack,
  lemmaEasiestByLang: Map<string, Map<string, string>>,
  stemCache: Record<string, Map<string, string[]>>,
  enTags: Map<string, string> | null,
): string[] {
  if (!isHintCeilingEnforcedRel(rel)) return []
  const easiest = lemmaEasiestByLang.get(pack.lang) ?? new Map()
  const stems = stemCache[pack.lang] ?? new Map()
  const errors: string[] = []
  for (const L of pack.lemmas) {
    const hits = hintCeilingViolations({
      lang: pack.lang,
      packBand: pack.cefr,
      gloss: L.gloss ?? '',
      synonyms: L.synonyms ?? [],
      lemmaEasiestBand: easiest,
      stemCache: stems,
      enEasiestTag: pack.lang === 'en' ? enTags : null,
    })
    for (const h of hits) {
      const where = h.kind === 'gloss' ? 'gloss' : 'synonym'
      const via = h.via === 'cefr-tag' ? 'CEFR tag' : h.via === 'stem' ? 'stem' : 'pack lemma'
      errors.push(
        `${rel}: hint ceiling — lemma "${L.word}" ${where} token "${h.token}" is ${h.band.toUpperCase()} (${via}${h.lemma ? `→${h.lemma}` : ''}); pack is ${pack.cefr.toUpperCase()}`,
      )
    }
  }
  return errors
}

export type { PackBandSnapshot }

