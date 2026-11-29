#!/usr/bin/env bun
/**
 * Example-sentence pipeline (ADR 0048/0049, #225/#247). All 36 packs (A1–C2) since
 * #317 / ADR 0056; before that the pilot covered EN+DE A1–B1, then the 24 A1–B2 packs.
 *
 * Source 1: Tatoeba per-language sentence dump (CC-BY 2.0 FR) — one sentence per
 * lemma: whole-Unicode-word match, shortest/cleanest, denylist + person-name
 * guards. Source 2 (fallback): original Mistral-generated sentence
 * (mistral-small-latest via MISTRAL_API_KEY, MISTRAL_MODEL to override). Tatoeba is optional (--no-tatoeba, or
 * when the dump download fails): the pipeline then ships Mistral-only examples.
 * Every candidate passes a Mistral
 * CEFR gate against the pack level; failures are rejected, not patched.
 * Verdicts cached in scripts/data/example-gate.json; packs:check enforces it.
 * Lemmas in scripts/data/example-skip.txt ship no example: no Tatoeba search
 * and no Mistral call (#279).
 * The gate log and pin are persisted after every lemma and pack level, so a
 * re-run resumes where a previous run stopped and skips levels that are
 * already complete (no cached-pass misses, no --force) without writing again.
 *
 * --dry-run selects Tatoeba sentences without Mistral calls or writes.
 * Run locally with MISTRAL_API_KEY (required unless --dry-run); committed
 * artifacts are public/packs + scripts/data/example-gate.json.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { nextPackVersion } from './pack-version'
import {
  EXAMPLE_SENTENCE_MAX,
  isPackCefr,
  isPackLang,
  PACK_CEFR_LEVELS,
  PACK_LANGS,
  type PackCefr,
  type PackLang,
  type WordPack,
} from '../src/packs/schema'
import { spoilerContains } from '../src/packs/spoilers'
import { isDeniedGlossToken, letterTokens, loadDenylist, nfcUpper } from './lemma-denylist'
import { loadNameList, onNameList } from './lemma-names'
import { GATE_VERSION, isCurrentPass } from './example-gate'
import { isStockName, stockNameInText } from './tatoeba-stock-names'
import { mistralChat, readMistralKey } from './mistral-chat'
import { packPinEntry } from './pack-pin'

const ROOT = path.join(import.meta.dir, '..')
const PACKS = path.join(ROOT, 'public', 'packs')
const DATA = path.join(ROOT, 'scripts', 'data')
const TATOEBA_DIR = path.join(DATA, 'tatoeba')
const GATE_LOG = path.join(DATA, 'example-gate.json')
const SKIP_FILE = path.join(DATA, 'example-skip.txt')
const PIN_FILE = path.join(DATA, 'pack-pin.json')

/** Tatoeba per-language exports use ISO 639-3 codes. */
const ISO3: Record<PackLang, string> = {
  en: 'eng',
  de: 'deu',
  es: 'spa',
  pt: 'por',
  fr: 'fra',
  it: 'ita',
}

const LANG_NAMES: Record<PackLang, string> = {
  en: 'English',
  de: 'German',
  es: 'Spanish',
  pt: 'Portuguese',
  fr: 'French',
  it: 'Italian',
}

/** Max Tatoeba candidates kept per lemma token, and how many go through the gate. */
const BUCKET_CAP = 400
const GATE_TRIES = 8
const GENERATE_TRIES = 3
/** Concurrent Mistral gate/generate pipelines across lemmas of one pack level. */
const MISTRAL_CONCURRENCY = 4
/** Shortest sentence we accept; shorter reads as telegraphic, not a sentence. */
const SENTENCE_MIN = 10

export type GateSource = 'tatoeba' | 'mistral' | 'fixture'
export type GateVerdict = 'pass' | 'reject'

export type ExampleGateEntry = {
  sentence: string
  source: GateSource
  verdict: GateVerdict
  level: string
  at: string
  gate: number
  /** Set on rejects: the gate's one-line reason. */
  reason?: string
}

export type ExampleGateLog = Record<string, ExampleGateEntry>

export function gateKey(rel: string, word: string): string {
  return `${rel}|${nfcUpper(word)}`
}

export function loadExampleGateLog(file = GATE_LOG): ExampleGateLog {
  if (!existsSync(file)) return {}
  return JSON.parse(readFileSync(file, 'utf8')) as ExampleGateLog
}

/** Collapse whitespace and trim; null when the line is not one clean sentence. */
export function cleanSentence(raw: string): string | null {
  const s = raw.replace(/\s+/g, ' ').trim()
  if (s.length < SENTENCE_MIN || s.length > EXAMPLE_SENTENCE_MAX) return null
  if (!/[.!?]$/.test(s)) return null
  if (/[.!?]["')\]]?\s/.test(s.slice(0, -1))) return null
  return s
}

const SKIP_KEY = /^([a-z]{2}\/[a-z][a-z0-9]*)\|([\p{L}\p{M}]+)$/u

let skipCache: Set<string> | null = null

/** `lang/cefr|WORD` keys that must ship no example (#279). */
export function loadExampleSkip(file = SKIP_FILE): Set<string> {
  if (file === SKIP_FILE && skipCache) return skipCache
  if (!existsSync(file)) throw new Error(`missing example skip list ${file}`)
  const set = new Set<string>()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const raw = line.split('#')[0]?.trim()
    if (!raw) continue
    const m = SKIP_KEY.exec(raw)
    if (!m) throw new Error(`example-skip.txt: bad line ${raw}`)
    set.add(`${m[1]}|${nfcUpper(m[2]!)}`)
  }
  if (file === SKIP_FILE) skipCache = set
  return set
}

export function exampleSkipped(lang: string, cefr: string, word: string): boolean {
  return loadExampleSkip().has(`${lang}/${cefr}|${nfcUpper(word)}`)
}

/**
 * `gate` is the only action that searches Tatoeba or calls the model.
 * Skip wins over a cached pass and over --force.
 */
export function lemmaExampleAction(
  lang: string,
  cefr: string,
  word: string,
  cached: { verdict?: string; gate?: number; sentence?: string } | null | undefined,
  force: boolean,
): 'skip' | 'reuse' | 'gate' {
  if (exampleSkipped(lang, cefr, word)) return 'skip'
  if (!force && reuseCachedPass(cached, lang, word)) return 'reuse'
  return 'gate'
}

/**
 * Guards every candidate must pass (ADR 0048): whole-word lemma match, denylist
 * (profanity/slur) tokens, no capitalized person names, and no Tatoeba stock
 * persona names at any position (#247 reopen, #279). A capitalised stock-name
 * token is rejected even when it is the lemma, except in German, where the
 * lemma's own spelling stays allowed. A lowercase use stays allowed.
 * The lemma stays exempt from the denylist (isDeniedGlossToken skips it).
 */
/** A gate-2 pass is reusable only while its sentence still clears the stock-name and AUN guards. */
export function reuseCachedPass(
  entry: { verdict?: string; gate?: number; sentence?: string } | null | undefined,
  lang: string,
  word: string,
): boolean {
  const sentence = entry?.sentence ?? ''
  return isCurrentPass(entry) && !stockNameInText(sentence, word, lang) && !aunAsiMismatch(sentence, word)
}

/**
 * Lemma AUN's gloss is todavía ("still"). Unaccented "aun" is the other word
 * ("even", including "aun así").
 */
export function aunAsiMismatch(sentence: string, word: string): boolean {
  return nfcUpper(word) === 'AUN' && /(?<![\p{L}])aun(?![\p{L}])/iu.test(sentence)
}

export function sentenceAllowed(sentence: string, lang: PackLang, word: string): boolean {
  if (!spoilerContains(sentence, word)) return false
  if (aunAsiMismatch(sentence, word)) return false
  if (stockNameInText(sentence, word, lang)) return false
  const DENY = loadDenylist()
  const NAMES = loadNameList()
  const re = /[\p{L}\p{M}]+/gu
  let m: RegExpExecArray | null
  let first = true
  while ((m = re.exec(sentence)) !== null) {
    const tok = m[0]!
    if (isDeniedGlossToken(tok, lang, word, DENY)) return false
    // A name-list token is a person name only when capitalized mid-sentence;
    // the first word is capitalized by sentence case alone. A German stock-name
    // lemma stays: nouns are capitalised, so "Die Mark…" would fail here.
    const ownGermanStockLemma =
      lang === 'de' && nfcUpper(tok) === nfcUpper(word) && isStockName(tok)
    if (!ownGermanStockLemma && !first && /^\p{Lu}/u.test(tok) && onNameList(tok, NAMES)) return false
    first = false
  }
  return true
}

/**
 * One pass over the dump: bucket clean sentences by each wanted lemma token
 * (NFC-upper), capped per token. Keeps selection O(sentences + lemmas).
 */
export function buildSentenceIndex(
  rawSentences: string[],
  wanted: ReadonlySet<string>,
  cap = BUCKET_CAP,
): Map<string, string[]> {
  const index = new Map<string, string[]>()
  for (const raw of rawSentences) {
    const s = cleanSentence(raw)
    if (!s) continue
    const seen = new Set<string>()
    for (const tok of letterTokens(s)) {
      const key = nfcUpper(tok)
      if (!wanted.has(key) || seen.has(key)) continue
      seen.add(key)
      const bucket = index.get(key)
      if (bucket) {
        if (bucket.length < cap) bucket.push(s)
      } else {
        index.set(key, [s])
      }
    }
  }
  return index
}

/** Clean, guarded Tatoeba candidates for a lemma, shortest first, up to `limit`. */
export function tatoebaCandidates(
  index: Map<string, string[]>,
  lang: PackLang,
  word: string,
  limit = BUCKET_CAP,
): string[] {
  const hits = (index.get(nfcUpper(word)) ?? []).filter((s) =>
    sentenceAllowed(s, lang, word),
  )
  hits.sort((a, b) => a.length - b.length)
  return hits.slice(0, limit)
}

/** Shortest clean candidate that passes the guards, or null. */
export function pickTatoebaCandidate(
  index: Map<string, string[]>,
  lang: PackLang,
  word: string,
): string | null {
  return tatoebaCandidates(index, lang, word)[0] ?? null
}

/** Parse the Mistral CEFR gate answer, keeping the one-line reason after PASS/FAIL. */
export function parseGateVerdict(content: string): { verdict: GateVerdict; reason: string } | null {
  const m = /^\s*(PASS|FAIL)\b\s*[:—–-]?\s*(.*)$/is.exec(content)
  if (!m) return null
  return {
    verdict: m[1]!.toUpperCase() === 'PASS' ? 'pass' : 'reject',
    reason: m[2]!.split(/\r?\n/, 1)[0]!.trim(),
  }
}

function gateEntry(
  sentence: string,
  source: GateSource,
  parsed: { verdict: GateVerdict; reason: string } | null,
  level: string,
  at: string,
): ExampleGateEntry {
  const verdict = parsed?.verdict === 'pass' ? 'pass' : 'reject'
  const entry: ExampleGateEntry = { sentence, source, verdict, level, at, gate: GATE_VERSION }
  if (verdict === 'reject') entry.reason = parsed ? parsed.reason || 'no reason given' : 'unparseable gate answer'
  return entry
}

/**
 * Log a verdict. A reject of the sentence already shipped on the lemma is kept
 * under `|reject` when a later candidate replaces the lemma key (#247).
 */
export function recordGateEntry(
  log: ExampleGateLog,
  rel: string,
  word: string,
  entry: ExampleGateEntry,
  shipped?: string,
): void {
  const key = gateKey(rel, word)
  const prev = log[key]
  if (
    shipped &&
    prev?.verdict === 'reject' &&
    prev.sentence === shipped &&
    entry.sentence !== shipped
  ) {
    log[`${key}|reject`] = prev
  }
  log[key] = entry
}

/** `null` drops a stale example when the re-gate does not pass (#247). */
export function setLemmaExample(lemma: { example?: string }, sentence: string | null): void {
  if (sentence) lemma.example = sentence
  else delete lemma.example
}

export const CONTENT_RULE =
  'It must suit a general-audience learning app: no death, killing, crime or prison, ' +
  'violence or threats, sex or affairs, drugs, self-harm, or illness used for shock.'

const GATE_SYSTEM =
  'You judge whether a sentence fits a CEFR level and sense for language learners, ' +
  'and whether it suits a general-audience app. ' +
  'Answer exactly "PASS" or "FAIL" followed by a one-line reason.'

export function gatePrompt(
  lang: PackLang,
  cefr: PackCefr,
  sentence: string,
  word: string,
  gloss?: string,
): string {
  const lines = [
    `Language: ${LANG_NAMES[lang]} (${lang}). CEFR level: ${cefr.toUpperCase()}.`,
    `Word: "${word}"${gloss ? ` — meaning: "${gloss}"` : ''}.`,
    `Sentence: "${sentence}"`,
    `PASS only if all of these hold:`,
    `1. Every word and structure is within CEFR ${cefr.toUpperCase()} for learners of ${LANG_NAMES[lang]}.`,
  ]
  if (gloss) {
    lines.push(`2. The sentence uses "${word}" in the meaning given by the gloss above.`)
  }
  lines.push(`3. ${CONTENT_RULE}`)
  return lines.join('\n')
}

const GEN_SYSTEM =
  'You write one short example sentence for a language-learning app. ' +
  'Output only the sentence, nothing else.'

export function generatePrompt(
  lang: PackLang,
  cefr: PackCefr,
  word: string,
  gloss?: string,
): string {
  const lines = [
    `Language: ${LANG_NAMES[lang]} (${lang}). CEFR level: ${cefr.toUpperCase()}.`,
    `Word: "${word}"${gloss ? ` — meaning: "${gloss}"` : ''}.`,
    `Write one original sentence in ${LANG_NAMES[lang]} at CEFR ${cefr.toUpperCase()} level that uses "${word}" as a whole word in the meaning given above.`,
    `At most 140 characters. No real person names. ${CONTENT_RULE} No translation. Output only the sentence.`,
  ]
  return lines.join('\n')
}

async function generateAndGate(
  rel: string,
  lang: PackLang,
  cefr: PackCefr,
  word: string,
  gloss: string | undefined,
  apiKey: string,
  log: ExampleGateLog,
  at: string,
  shipped?: string,
): Promise<ExampleGateEntry | null> {
  for (let i = 0; i < GENERATE_TRIES; i++) {
    const out = await mistralChat(apiKey, GEN_SYSTEM, generatePrompt(lang, cefr, word, gloss), 0.7)
    const s = cleanSentence(out)
    if (!s || !sentenceAllowed(s, lang, word)) continue
    const parsed = parseGateVerdict(
      await mistralChat(apiKey, GATE_SYSTEM, gatePrompt(lang, cefr, s, word, gloss), 0),
    )
    const entry = gateEntry(s, 'mistral', parsed, cefr, at)
    recordGateEntry(log, rel, word, entry, shipped)
    if (entry.verdict === 'pass') return entry
  }
  return null
}

/** Tatoeba dump URL for a pack language (CC-BY 2.0 FR). */
export function tatoebaUrl(lang: PackLang): string {
  const iso = ISO3[lang]
  return `https://downloads.tatoeba.org/exports/per_language/${iso}/${iso}_sentences.tsv.bz2`
}

/** Download + decompress the Tatoeba dump; returns the TSV path. */
export async function fetchTatoebaTsv(lang: PackLang, dir = TATOEBA_DIR): Promise<string> {
  const iso = ISO3[lang]
  mkdirSync(dir, { recursive: true })
  const bz2 = path.join(dir, `${iso}_sentences.tsv.bz2`)
  const tsv = path.join(dir, `${iso}_sentences.tsv`)
  if (!existsSync(tsv)) {
    if (!existsSync(bz2)) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        console.log(`downloading ${tatoebaUrl(lang)} (attempt ${attempt}/3)`)
        try {
          const res = await fetch(tatoebaUrl(lang), {
            signal: AbortSignal.timeout(10 * 60_000),
          })
          if (!res.ok || !res.body) throw new Error(`Tatoeba ${lang} dump ${res.status}`)
          await Bun.write(bz2, await res.arrayBuffer())
          break
        } catch (err) {
          rmSync(bz2, { force: true })
          if (attempt === 3) throw err
          console.warn(`  download attempt ${attempt} failed, retrying`)
        }
      }
    }
    const proc = Bun.spawnSync(['bzip2', '-dc', bz2], { stdout: 'pipe' })
    if (proc.exitCode !== 0) throw new Error(`bzip2 failed for ${bz2}`)
    writeFileSync(tsv, proc.stdout)
  }
  return tsv
}

/** Parse a Tatoeba sentences TSV (`id<TAB>lang<TAB>text`) into sentence texts. */
export function parseTatoebaTsv(text: string): string[] {
  const out: string[] = []
  for (const line of text.split('\n')) {
    const first = line.indexOf('\t')
    if (first < 0) continue
    const second = line.indexOf('\t', first + 1)
    if (second < 0) continue
    out.push(line.slice(second + 1))
  }
  return out
}

type Cli = {
  langs: PackLang[]
  levels: PackCefr[]
  dryRun: boolean
  force: boolean
  sentencesFile?: string
  noTatoeba: boolean
}

export function parseCli(argv: string[]): Cli {
  const langs: PackLang[] = []
  const levels: PackCefr[] = []
  let dryRun = false
  let force = false
  let sentencesFile: string | undefined
  let noTatoeba = false
  for (const a of argv) {
    if (a === '--dry-run') dryRun = true
    else if (a === '--force') force = true
    else if (a === '--no-tatoeba') noTatoeba = true
    else if (a.startsWith('--lang=')) {
      for (const v of a.slice(7).split(',')) {
        const id = v.trim().toLowerCase()
        if (id === 'all') langs.push(...PACK_LANGS)
        else if (isPackLang(id)) langs.push(id)
        else throw new Error(`invalid --lang=${id}`)
      }
    } else if (a.startsWith('--levels=')) {
      for (const v of a.slice(9).split(',')) {
        const id = v.trim().toLowerCase()
        if (!isPackCefr(id)) throw new Error(`invalid --levels=${id}`)
        levels.push(id)
      }
    } else if (a.startsWith('--sentences-file=')) {
      sentencesFile = a.slice(17)
    } else throw new Error(`unknown arg ${a}`)
  }
  return {
    langs: langs.length ? langs : [...PACK_LANGS],
    levels: levels.length ? levels : [...PACK_CEFR_LEVELS],
    dryRun,
    force,
    sentencesFile,
    noTatoeba,
  }
}

const TATOEBA_ATTRIBUTION =
  'Example sentences selected from Tatoeba (https://tatoeba.org), licensed CC-BY 2.0 FR.'
const TATOEBA_LICENSE = '; example sentences from Tatoeba, CC-BY 2.0 FR'

/** CC-BY credit for packs that still ship a Tatoeba sentence; drop it when none do. */
export function applyTatoebaCredit(
  pack: { attribution: string[]; license: string },
  tatoebaCount: number,
): void {
  if (tatoebaCount > 0) {
    if (!pack.attribution.includes(TATOEBA_ATTRIBUTION)) pack.attribution.push(TATOEBA_ATTRIBUTION)
    if (!pack.license.includes(TATOEBA_LICENSE)) pack.license += TATOEBA_LICENSE
    return
  }
  pack.attribution = pack.attribution.filter((line) => line !== TATOEBA_ATTRIBUTION)
  if (pack.license.endsWith(TATOEBA_LICENSE)) {
    pack.license = pack.license.slice(0, -TATOEBA_LICENSE.length)
  }
}

async function mapPool<T, R>(
  items: readonly T[],
  size: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i]!)
      }
    }),
  )
  return out
}

/** Tatoeba-first pipeline with Mistral fallback and CEFR gate; resolves the shipped source. */
async function gateLemma(
  rel: string,
  lang: PackLang,
  cefr: PackCefr,
  lemma: WordPack['lemmas'][number],
  index: Map<string, string[]>,
  apiKey: string,
  log: ExampleGateLog,
  at: string,
): Promise<'tatoeba' | 'mistral' | null> {
  const shipped = lemma.example
  for (const s of tatoebaCandidates(index, lang, lemma.word, GATE_TRIES)) {
    const parsed = parseGateVerdict(
      await mistralChat(apiKey, GATE_SYSTEM, gatePrompt(lang, cefr, s, lemma.word, lemma.gloss), 0),
    )
    const entry = gateEntry(s, 'tatoeba', parsed, cefr, at)
    recordGateEntry(log, rel, lemma.word, entry, shipped)
    if (entry.verdict === 'pass') {
      setLemmaExample(lemma, s)
      return 'tatoeba'
    }
  }
  const generated = await generateAndGate(
    rel,
    lang,
    cefr,
    lemma.word,
    lemma.gloss,
    apiKey,
    log,
    at,
    shipped,
  )
  if (generated?.verdict === 'pass') {
    setLemmaExample(lemma, generated.sentence)
    return 'mistral'
  }
  setLemmaExample(lemma, null)
  return null
}

async function main() {
  const cli = parseCli(process.argv.slice(2))
  const apiKey = readMistralKey()
  if (!cli.dryRun && !apiKey) {
    console.error('set MISTRAL_API_KEY (required unless --dry-run)')
    process.exit(1)
  }
  const at = new Date().toISOString().slice(0, 10)
  const log = loadExampleGateLog()
  const pin = JSON.parse(readFileSync(PIN_FILE, 'utf8')) as Record<string, unknown>
  // Persist verdicts incrementally: a crashed or re-run job then resumes here.
  const persist = (): void => {
    writeFileSync(GATE_LOG, JSON.stringify(log, null, 2) + '\n')
    writeFileSync(PIN_FILE, JSON.stringify(pin, null, 2) + '\n')
  }

  for (const lang of cli.langs) {
    let index: Map<string, string[]> | null = null
    for (const cefr of cli.levels) {
      const rel = `${lang}/${cefr}.json`
      const file = path.join(PACKS, rel)
      if (!existsSync(file)) {
        console.error(`${rel}: no such pack`)
        process.exit(1)
      }
      const pack = JSON.parse(readFileSync(file, 'utf8')) as WordPack
      // Tatoeba selection runs even in --dry-run (no Mistral, no writes);
      // --sentences-file points at an already-downloaded TSV instead.
      if (!index) {
        let tsv = cli.sentencesFile
        if (!tsv && !cli.noTatoeba) {
          try {
            tsv = await fetchTatoebaTsv(lang)
          } catch (err) {
            console.warn(
              `Tatoeba dump for ${lang} unavailable (${(err as Error).message}); continuing with Mistral-only examples`,
            )
          }
        }
        const wanted = new Set(
          cli.levels
            .flatMap((c) => {
              const f = path.join(PACKS, lang, `${c}.json`)
              return existsSync(f)
                ? (JSON.parse(readFileSync(f, 'utf8')) as WordPack).lemmas
                    .filter((l) => !exampleSkipped(lang, c, l.word))
                    .map((l) => nfcUpper(l.word))
                : []
            }),
        )
        index = tsv
          ? buildSentenceIndex(parseTatoebaTsv(readFileSync(tsv, 'utf8')), wanted)
          : new Map()
      }

      let tatoebaCount = 0
      let generatedCount = 0
      let skipped = 0
      const original = readFileSync(file, 'utf8')

      const pending: WordPack['lemmas'] = []
      for (const lemma of pack.lemmas) {
        const cached = log[gateKey(rel, lemma.word)]
        const action = lemmaExampleAction(lang, cefr, lemma.word, cached, cli.force)
        if (action === 'skip') {
          setLemmaExample(lemma, null)
          continue
        }
        // Gate version 2 (#247 reopen): entries with no version or version 1 are
        // stale — every existing verdict must re-run once under the stricter gate.
        if (action === 'reuse') {
          if (cached.sentence !== lemma.example) lemma.example = cached.sentence
          if (cached.source === 'tatoeba') tatoebaCount++
          else if (cached.source === 'mistral') generatedCount++
          continue
        }
        if (cli.dryRun) {
          const candidate = pickTatoebaCandidate(index, lang, lemma.word)
          if (candidate) {
            tatoebaCount++
            console.log(`${rel} ${lemma.word} <- tatoeba: ${candidate}`)
          } else {
            skipped++
          }
          continue
        }
        pending.push(lemma)
      }

      if (pending.length) {
        const sources = await mapPool(pending, MISTRAL_CONCURRENCY, async (lemma) => {
          const source = await gateLemma(rel, lang, cefr, lemma, index!, apiKey!, log, at)
          persist()
          return source
        })
        for (const source of sources) {
          if (source === 'tatoeba') tatoebaCount++
          else if (source === 'mistral') generatedCount++
          else skipped++
        }
      }

      if (cli.dryRun) {
        console.log(
          `${rel} dry-run: ${tatoebaCount} tatoeba candidates, ${skipped} without a qualifying Tatoeba sentence (would need Mistral fallback)`,
        )
        continue
      }

      applyTatoebaCredit(pack, tatoebaCount)
      let out = JSON.stringify(pack, null, 2) + '\n'
      if (out === original) {
        console.log(`${rel}: pack already up to date, no changes (${skipped} skipped)`)
      } else {
        pack.version = nextPackVersion(rel, pack.version)
        out = JSON.stringify(pack, null, 2) + '\n'
        writeFileSync(file, out)
        pin[rel] = packPinEntry(pack)
        console.log(
          `${rel}: ${tatoebaCount} tatoeba + ${generatedCount} generated, ${skipped} skipped; version ${pack.version}; ${original.length} -> ${out.length} bytes (+${out.length - original.length})`,
        )
      }
      persist()
    }
  }
}

if (import.meta.main) await main()
