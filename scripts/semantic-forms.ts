/**
 * Surface → Pack-lemma forms map for Semantic mode (#415).
 *
 * Source rows are pinned wiktextract entries (CC BY-SA 4.0). The published
 * map is front-coded so the raw file stays small. A key that fold-equals a
 * Pack lemma is omitted (exact-lemma win: LEFT is never LEAVE). A key that
 * fold-equals a denylisted word is omitted and not reported.
 */
import { isDeniedLemma, nfcUpper } from './lemma-denylist'
import { foldKey, type SelectLang } from './pack-select'

/**
 * Exact denylist entries folded the same way as a forms key.
 * `spellingKey` keeps FR È, and the forms key has already folded it to É.
 */
export function foldedExactDeny(lang: SelectLang, denylist: Set<string> | undefined): Set<string> {
  const out = new Set<string>()
  if (!denylist) return out
  for (const entry of denylist) {
    const space = entry.indexOf(' ')
    if (space === -1) {
      out.add(foldKey(lang, entry))
      continue
    }
    if (entry.slice(0, space) !== lang) continue
    out.add(foldKey(lang, entry.slice(space + 1)))
  }
  return out
}

/** True when the folded key is an exact hit or a pattern hit. Does not return the stem. */
export function formsKeyDenied(
  lang: SelectLang,
  key: string,
  denylist: Set<string> | undefined,
  foldedExact: Set<string>,
): boolean {
  const folded = foldKey(lang, key)
  if (isDeniedLemma(folded, denylist, lang)) return true
  return foldedExact.has(folded)
}

/** Tags that drop a form. Informal and slang stay. */
export const EXCLUDED_FORM_TAGS: ReadonlySet<string> = new Set([
  'archaic',
  'obsolete',
  'misspelling',
  'common-misspelling',
  'typo',
  'romanization',
  'table-tags',
  'inflection-template',
  'dialectal',
  'nonstandard',
  'dated',
  'historical',
  'eye-dialect',
  'pronunciation-spelling',
  'rare',
  'deprecated',
  'humorous',
  'error',
])

const MISSPELLING_TAGS = new Set(['misspelling', 'common-misspelling', 'typo'])

/** Second token of a DE separable finite form ("fängt an"). */
const DE_PARTICLES = new Set([
  'ab',
  'an',
  'auf',
  'aus',
  'auseinander',
  'bei',
  'dar',
  'ein',
  'empor',
  'entgegen',
  'fehl',
  'fest',
  'fort',
  'frei',
  'her',
  'hin',
  'hinzu',
  'los',
  'mit',
  'nach',
  'nieder',
  'statt',
  'teil',
  'um',
  'unter',
  'vor',
  'weg',
  'weiter',
  'zu',
  'zurück',
  'zusammen',
  'über',
])

/** `ils` / `elles` are safe before `il` / `elle` because a space is required. */
const FR_PRONOUN = /^(?:tu|ils|il|elles|elle|on|je|nous|vous)\s+(\S+)$/iu

/** Bare infinitives that must not be indexed from another lemma. */
const BARE_AUX: Partial<Record<SelectLang, ReadonlySet<string>>> = {
  de: new Set(['HABEN', 'SEIN']),
}

export type FormRow = { form: string; tags?: readonly string[] }

export type FormsEntry = { word: string; forms: readonly FormRow[] }

/** Top-level `word` only. Nested `form_of` / `synonym` word keys are ignored. */
export function readTopLevelWord(entry: object): string | null {
  if (!Object.prototype.hasOwnProperty.call(entry, 'word')) return null
  const word = (entry as { word?: unknown }).word
  return typeof word === 'string' ? word : null
}

export function formTagsRejected(tags: readonly string[] | undefined): boolean {
  if (!tags || tags.length === 0) return false
  let alternative = false
  let historical = false
  let misspelling = false
  let excluded = false
  for (const tag of tags) {
    if (tag === 'alternative') alternative = true
    else if (tag === 'historical') historical = true
    else if (MISSPELLING_TAGS.has(tag)) misspelling = true
    if (tag !== 'alternative' && EXCLUDED_FORM_TAGS.has(tag)) excluded = true
  }
  if (alternative && (historical || misspelling)) return true
  return excluded
}

function apostrophes(s: string): string {
  return s.replaceAll('’', "'").replaceAll('ʼ', "'").replaceAll('´', "'")
}

function isJunk(surface: string): boolean {
  if (!surface || surface === '-' || surface === '–' || surface === '—') return true
  if (surface.includes('{{') || surface.includes('}}') || surface.includes('[[') || surface.includes(']]')) {
    return true
  }
  if (surface.includes('…') || surface.includes('...')) return true
  return false
}

/** Strip one leading FR l'/j'/d' or IT l'/dell' clitic. Does not invent clitics. */
export function stripElision(lang: SelectLang, surface: string): string {
  const folded = surface.replaceAll('’', "'").replaceAll('ʼ', "'").replaceAll('´', "'")
  if (lang === 'fr') return folded.replace(/^(?:l|j|d)'/i, '')
  if (lang === 'it') return folded.replace(/^(?:dell|l)'/i, '')
  return folded
}

/**
 * Surfaces worth indexing for one raw form.
 * Whitespace drops the form, except a DE separable particle (first token)
 * and a single leading FR subject pronoun.
 */
export function surfacesToIndex(lang: SelectLang, raw: string): string[] {
  let surface = apostrophes(raw).trim()
  if (isJunk(surface)) return []
  if (/\s/u.test(surface)) {
    if (lang === 'de') {
      const parts = /^(\S+)\s+(\S+)$/u.exec(surface)
      if (!parts || !DE_PARTICLES.has(parts[2]!.toLowerCase())) return []
      surface = parts[1]!
    } else if (lang === 'fr') {
      const pronoun = FR_PRONOUN.exec(surface)
      if (!pronoun) return []
      surface = pronoun[1]!
    } else {
      return []
    }
  }
  surface = stripElision(lang, surface)
  // Trailing "!" is the DE imperative mark, sometimes doubled in the dump. Leaving it on hides the stem.
  while (surface.endsWith('!')) surface = surface.slice(0, -1)
  if (isJunk(surface) || /\s/u.test(surface)) return []
  return [surface]
}

/** nfcUpper, then the language fold (DE ß→SS, FR È→É). ß survives nfcUpper. */
export function foldSurface(lang: SelectLang, surface: string): string {
  return foldKey(lang, nfcUpper(surface))
}

export type BuiltForms = {
  /** Fold key → sorted unique lemma indexes. */
  map: Map<string, number[]>
  lemmasWithForm: number
  droppedDenied: number
  /** Identity folds + cross-lemma folds + bare auxiliaries. */
  exactLemmaSkips: number
  identitySkips: number
  crossLemmaSkips: number
  auxSkips: number
}

/**
 * Build the forms map. `denylist` is the exact-list set from `loadDenylist`.
 * Denied keys are counted and discarded. They are not returned.
 */
export function buildFormsMap(
  lang: SelectLang,
  lemmas: readonly { word: string }[],
  entries: readonly FormsEntry[],
  denylist?: Set<string>,
): BuiltForms {
  const foldToIndex = new Map<string, number>()
  for (let i = 0; i < lemmas.length; i++) {
    const key = foldKey(lang, lemmas[i]!.word)
    if (!foldToIndex.has(key)) foldToIndex.set(key, i)
  }
  const aux = BARE_AUX[lang]
  const deniedFolds = foldedExactDeny(lang, denylist)
  const map = new Map<string, Set<number>>()
  const lemmaHas = new Set<number>()
  let droppedDenied = 0
  let identitySkips = 0
  let crossLemmaSkips = 0
  let auxSkips = 0

  for (const entry of entries) {
    const lemmaIndex = foldToIndex.get(foldKey(lang, entry.word))
    if (lemmaIndex === undefined) continue
    const lemmaFold = foldKey(lang, lemmas[lemmaIndex]!.word)
    const lemmaIsAux = aux?.has(lemmaFold) ?? false
    for (const form of entry.forms) {
      if (formTagsRejected(form.tags)) continue
      for (const surface of surfacesToIndex(lang, form.form)) {
        const key = foldSurface(lang, surface)
        if (!key) continue
        if (aux && aux.has(key) && !lemmaIsAux) {
          auxSkips++
          continue
        }
        if (formsKeyDenied(lang, key, denylist, deniedFolds)) {
          droppedDenied++
          continue
        }
        if (foldToIndex.has(key)) {
          if (key === lemmaFold) identitySkips++
          else crossLemmaSkips++
          continue
        }
        let bucket = map.get(key)
        if (!bucket) {
          bucket = new Set()
          map.set(key, bucket)
        }
        bucket.add(lemmaIndex)
        lemmaHas.add(lemmaIndex)
      }
    }
  }

  const out = new Map<string, number[]>()
  for (const [key, bucket] of map) out.set(key, [...bucket].sort((a, b) => a - b))
  const exactLemmaSkips = identitySkips + crossLemmaSkips + auxSkips
  return {
    map: out,
    lemmasWithForm: lemmaHas.size,
    droppedDenied,
    exactLemmaSkips,
    identitySkips,
    crossLemmaSkips,
    auxSkips,
  }
}

/** Count line for logs. Denied surfaces are not included. */
export function formsDropLine(built: BuiltForms): string {
  return `forms: lemmasWithForm=${built.lemmasWithForm} droppedDenied=${built.droppedDenied} exactLemmaSkips=${built.exactLemmaSkips} identity=${built.identitySkips} crossLemma=${built.crossLemmaSkips} aux=${built.auxSkips} keys=${built.map.size}`
}

function writeCount(n: number): string {
  if (n < 36) return n.toString(36)
  const body = n.toString(36)
  if (body.length > 2) throw new Error('front-coded form: count does not fit')
  return `*${body.padStart(2, '0')}`
}

function readCount(s: string, i: number): { n: number; i: number } {
  if (s[i] === '*') {
    const n = Number.parseInt(s.slice(i + 1, i + 3), 36)
    return { n, i: i + 3 }
  }
  const n = Number.parseInt(s[i] ?? '', 36)
  return { n, i: i + 1 }
}

/**
 * Front-coded ASCII body. Each record is a base36 prefix length, a base36
 * suffix length, the suffix, then comma-separated base36 indexes and `;`.
 * Lengths ≥ 36 use `*` plus two digits. The suffix is copied by length, so
 * punctuation inside a fold key is safe.
 */
export function encodeFront(map: ReadonlyMap<string, readonly number[]>): string {
  const keys = [...map.keys()].sort()
  let prev = ''
  let out = ''
  for (const key of keys) {
    let prefix = 0
    const max = Math.min(prev.length, key.length)
    while (prefix < max && prev[prefix] === key[prefix]) prefix++
    const suffix = key.slice(prefix)
    const idxs = map.get(key) ?? []
    out += `${writeCount(prefix)}${writeCount(suffix.length)}${suffix}${idxs.map((idx) => idx.toString(36)).join(',')};`
    prev = key
  }
  return out
}

export function decodeFront(fc: string): Map<string, number[]> {
  const map = new Map<string, number[]>()
  let i = 0
  let prev = ''
  while (i < fc.length) {
    const pref = readCount(fc, i)
    const len = readCount(fc, pref.i)
    if (!Number.isInteger(pref.n) || pref.n < 0 || !Number.isInteger(len.n) || len.n < 0) {
      throw new Error('front-coded form: bad header')
    }
    const suffix = fc.slice(len.i, len.i + len.n)
    if (suffix.length !== len.n) throw new Error('front-coded form: short suffix')
    i = len.i + len.n
    const semi = fc.indexOf(';', i)
    if (semi < 0) throw new Error('front-coded form: truncated record')
    const idxPart = fc.slice(i, semi)
    const idxs = idxPart.length === 0 ? [] : idxPart.split(',').map((part) => Number.parseInt(part, 36))
    if (idxs.some((n) => !Number.isInteger(n) || n < 0)) throw new Error('front-coded form: bad index')
    const key = prev.slice(0, pref.n) + suffix
    map.set(key, idxs)
    prev = key
    i = semi + 1
  }
  return map
}
