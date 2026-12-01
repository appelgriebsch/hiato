#!/usr/bin/env bun
/**
 * Expand public/packs B2–C2 only (ADR 0028, 0029). Never overwrites A1–B1 lemmas.
 * Sources: CEFR-J B2; Octanove C1/C2; wordhoard v0.1.0 frequency-rank bands (DE/ES);
 * FrequencyWords PT. Same #24 gates as A1–B1: Hunspell membership, person-name
 * list skip, denylist, pack-language gloss (ADR 0030). --dry-run selects without
 * Mistral or writes. --repair-gloss rewrites English leaks in any shipped pack's gloss.
 * --grow [--lang=X] [--levels=…] [--dry-run] (ADR 0058, #328) appends in-band
 * candidates from the widened windows to all six packs of a language, keeping
 * existing slots, and is the only mode that may write a1–b1 for en/pt/de/es.
 */
import { Database } from 'bun:sqlite'
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { isDeniedGlossToken, letterTokens, loadDenylist, nfcUpper } from './lemma-denylist'
import { isReintroduceDenied, loadReintroduceDeny } from './lemma-reintroduce'
import { listedNameRejected, loadNameList, onNameList } from './lemma-names'
import { isPersonNameGloss } from './name-gloss'
import {
  familyLeakTokens,
  isTemplateGloss,
  isWrongLanguageGloss,
  stemSpoilerTokens,
} from './gloss-quality'
import { gateGrownLemma, gateKeptFixpoint } from './grow-gate'
import { dictsReady, ensureDicts, isWordOfLang } from './lang-membership'
import { filterSynonymChips } from './synonym-chips'
import { generateSynonyms } from './synonym-generate'
import { mistralChat, readMistralKey } from './mistral-chat'
import { filterFrRows, frItGrowBand, selectFrBands, type FrCefr, type FrFiltered, type WordhoardBandLang } from './fr-pack'
import { posSourceInfo } from './lemma-pos'
import {
  DE_ES_BANDS,
  EXISTING_CEFRS,
  FLOOR_C2,
  NEW_CEFRS,
  PACK_TARGET_CAP,
  PT_BANDS,
  TARGET,
  type GrowBandPlan,
  type NewCefr,
  type SelectLang as Lang,
  assertGrowAppendOnly,
  assertPackWriteAllowed,
  assignExclusiveBands,
  bandFloor,
  bandWindow,
  foldKey,
  hangmanOk,
  isExistingCefr,
  isNewCefr,
  loadFoldKeysFromPackLemmas,
  planGrowBand,
  PT_EXPAND_EXCLUDE,
} from './pack-select'
import {
  appendBreakIndex,
  appendBreaksCeiling,
  buildLemmaEasiestBand,
  CEFR_RANK,
} from './hint-ceiling'
import { loadEnEasiestCefr, loadHintStemCache } from './hint-ceiling-data'
import { canonicalPackBytes, checkPackBudget, type PackByteSnapshot } from './packs-check-lib'
import { loadPackPin, packPinEntry } from './pack-pin'
import { nextPackVersion } from './pack-version'
import { accentKey, accentPairAllowed, loadAccentAllowlist } from './pack-dupes'
import { PACK_CEFR_LEVELS, type PackCefr, type PackPos } from '../src/packs/schema'

const ROOT = path.join(import.meta.dir, '..')
const DATA = path.join(ROOT, 'scripts/data')
const LANGS = ['en', 'pt', 'de', 'es'] as const
const ALL_LANGS = ['en', 'pt', 'de', 'es', 'fr', 'it'] as const

type Lemma = { word: string; gloss?: string; synonyms?: string[]; pos?: PackPos }

const DENY = loadDenylist()
const NAMES = loadNameList()
// #426: QA-removed lemmas (lemma-reintroduce-deny.txt) must never come back
// through any expansion path. They join the candidate denylist (hangmanOk /
// takeExclusive / filterFrRows all match `lang KEY` keys) but stay out of the
// gloss/chip scans, which keep the profanity denylist only.
const REINTRODUCE = loadReintroduceDeny()
const GROW_DENY = new Set([...DENY, ...REINTRODUCE])

const EXTRA_STOP = new Set(
  `
OKAY YEAH NAH YEP NOPE GONNA WANNA GOTTA ALRIGHT HELLO THANKS PLEASE
ISSO ISTO VOCÊ VOCÊS QUÉ ÉSTO ESTO ESO VAMOS BUENO TENGO QUIERO
JETZT ALLES WEISS NICHTS ETWAS IMMER WIEDER VIELLEICHT
ABOUT ABOVE AFTER AGAIN AGO ALL ALSO ALWAYS AMONG AROUND AWAY BACK
BECAUSE BEFORE BEHIND BELOW BETWEEN BOTH DURING EACH EITHER ENOUGH EVER EVERY
FURTHER HERE HOW HOWEVER INTO JUST LEAST LESS MANY MAYBE MORE MOST MUCH
NEAR NEVER OFF ONCE ONLY ONTO OTHER OTHERWISE OVER OWN PERHAPS QUITE RATHER
REALLY SAME SINCE SOME SOMEHOW SOMEONE SOMETHING SOMEWHERE STILL SUCH THAN
THEN THERE THEREFORE THESE THIS THOSE THOUGH THROUGH THUS TOO TOWARD TOWARDS
UNDER UNTIL UPON VERY WELL WHAT WHEN WHERE WHETHER WHICH WHILE WHO WHOM WHOSE WHY
WITH WITHIN WITHOUT YET ABLE ACROSS AGAINST ABORIGINE ABNORMAL
AQUELLA AQUELLO ESTOS ESTAS ESOS ESAS MINHAS MEUS TUAS TEUS
PRIMEIRA PRIMEIRO SEGUNDA SEGUNDO AQUELA AQUELE DIESE DIESER DIESES
KEINE DORT HIER DANN DOCH DENN SEHR ALI TUDO NADA NUNCA SEMPRE TAMBÉM ENTÃO ASSIM
FAZER TER COISA DIZER POSSO ACHO FALAR DISSE AINDA DETERMINER
DIABOS XERIFE
ESTAREI ESTARIA ESTIVER ESTAVA ESTAVAM
WOZU WOHER WOHIN WIESO
MÍO MÍA TÚYO SUYO
TENIA TENÍAS
DANKE GRACIAS THANKS SIR HAUSE DESTA NESTE NESTA DESTES DESTAS TIVE SINTO ESPERO QUERO POSSO ACHO VAMOS
`.trim().split(/\s+/).map(nfcUpper),
)

function okLemma(lang: Lang, raw: string, skipNameList = true): string | null {
  const word = hangmanOk(lang, raw, GROW_DENY)
  if (!word || EXTRA_STOP.has(word)) return null
  if (!isWordOfLang(lang, word)) return null
  // #369 (S4): pt-scoped exclusion — BRA/PENCE/LAS are real words in en/fr
  // but proper nouns in PT and must not come back through expansion.
  if (lang === 'pt' && PT_EXPAND_EXCLUDE.has(word)) return null
  // #426: a lemma QA already replaced in-slot (#404, ADR 0061 / #361) is not a
  // valid candidate again — #423 re-appended FLEHEN/BOUGE/CESSO/… this way.
  if (isReintroduceDenied(word, lang, REINTRODUCE)) return null
  // #366: every language, including fr and it. A listed name is out whatever
  // the gloss would say. Allowlisted homographs (WILL, MERVEILLE) stay.
  if (skipNameList && listedNameRejected(lang, word, NAMES)) return null
  return word
}

function uniqueOk(lang: Lang, words: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of words) {
    const word = okLemma(lang, raw)
    if (!word) continue
    const key = foldKey(lang, word)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(word)
  }
  return out
}

const CEFRJ_PATH = path.join(DATA, 'cefrj-en-with-b2.json')
const OCTANOVE_PATH = path.join(DATA, 'octanove-vocabulary-profile-c1c2-1.0.csv')
const WORDHOARD_GZ = path.join(DATA, 'wordhoard-v0.1.0.db.gz')
const WORDHOARD_DB = path.join(DATA, 'wordhoard-v0.1.0.db')
const PT_FREQ_PATH = path.join(DATA, 'pt.txt')

const WORDHOARD_GZ_URL =
  'https://github.com/natema/wordhoard/releases/download/v0.1.0/wordhoard.db.gz'
const CEFRJ_CSV_URL =
  'https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/cefrj-vocabulary-profile-1.5.csv'
const OCTANOVE_CSV_URL =
  'https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/octanove-vocabulary-profile-c1c2-1.0.csv'
const PT_FREQ_URL =
  'https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/pt/pt_50k.txt'

const CONTENT_POS_EN = /^(noun|verb|adjective|adverb)$/i

async function download(url: string, dest: string, label: string, binary = false): Promise<void> {
  if (existsSync(dest)) return
  console.log(`Downloading ${label}…`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to download ${label}: ${res.status}`)
  mkdirSync(path.dirname(dest), { recursive: true })
  if (binary) {
    await Bun.write(dest, await res.arrayBuffer())
  } else {
    await Bun.write(dest, await res.text())
  }
}

function cefrjCacheHasB2(file: string): boolean {
  if (!existsSync(file)) return false
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const b2 = raw.B2 ?? raw.b2
    return Array.isArray(b2) && b2.length > 0
  } catch {
    return false
  }
}

function buildCefrjFromCsv(text: string): Record<string, string[]> {
  const by: Record<string, string[]> = { A1: [], A2: [], B1: [], B2: [] }
  for (const line of text.trim().split('\n').slice(1)) {
    const [head, pos, cefr] = line.split(',')
    if (!cefr || !by[cefr]) continue
    if (!CONTENT_POS_EN.test(pos || '')) continue
    const w = okLemma('en', (head || '').split('/')[0]?.trim() || '')
    if (w) by[cefr].push(w)
  }
  for (const k of Object.keys(by)) by[k] = [...new Set(by[k])]
  return by
}

async function ensureCefrj(): Promise<void> {
  if (cefrjCacheHasB2(CEFRJ_PATH)) return
  console.log('Building cefrj-en-with-b2.json from CEFR-J CSV…')
  const res = await fetch(CEFRJ_CSV_URL)
  if (!res.ok) throw new Error(`CEFR-J download failed: ${res.status}`)
  const by = buildCefrjFromCsv(await res.text())
  if (!by.B2?.length) throw new Error('CEFR-J rebuild produced no B2 lemmas')
  await Bun.write(CEFRJ_PATH, JSON.stringify(by, null, 2) + '\n')
}

function ensureWordhoardDb(): string {
  if (existsSync(WORDHOARD_DB)) return WORDHOARD_DB
  if (!existsSync(WORDHOARD_GZ)) {
    throw new Error(`Missing ${WORDHOARD_GZ} — download wordhoard v0.1.0 first`)
  }
  console.log('Decompressing wordhoard v0.1.0 db…')
  writeFileSync(WORDHOARD_DB, gunzipSync(readFileSync(WORDHOARD_GZ)))
  return WORDHOARD_DB
}

async function ensureSources(): Promise<void> {
  mkdirSync(DATA, { recursive: true })
  await download(PT_FREQ_URL, PT_FREQ_PATH, 'PT FrequencyWords')
  await download(OCTANOVE_CSV_URL, OCTANOVE_PATH, 'Octanove C1/C2')
  await download(WORDHOARD_GZ_URL, WORDHOARD_GZ, 'wordhoard v0.1.0 db.gz', true)
  ensureWordhoardDb()
  await ensureCefrj()
}

/** Full CEFR-J content-POS pool for one EN band (ADR 0058 grow source for A1–B2). */
function parseCefrjLevel(cefr: 'a1' | 'a2' | 'b1' | 'b2'): string[] {
  if (!existsSync(CEFRJ_PATH)) return []
  const raw = JSON.parse(readFileSync(CEFRJ_PATH, 'utf8')) as Record<string, string[]>
  const words = raw[cefr.toUpperCase()] ?? raw[cefr] ?? []
  return uniqueOk('en', words)
}

function parseCefrjB2(): string[] {
  return parseCefrjLevel('b2')
}

function parseOctanove(): Record<'c1' | 'c2', string[]> {
  const out: Record<'c1' | 'c2', string[]> = { c1: [], c2: [] }
  if (!existsSync(OCTANOVE_PATH)) return out
  const text = readFileSync(OCTANOVE_PATH, 'utf8')
  for (const line of text.trim().split('\n').slice(1)) {
    const [head, pos, cefrRaw] = line.split(',')
    const cefr = (cefrRaw || '').trim().toLowerCase()
    if (cefr !== 'c1' && cefr !== 'c2') continue
    if (!CONTENT_POS_EN.test(pos || '')) continue
    const w = okLemma('en', (head || '').split('/')[0]?.trim() || '')
    if (w) out[cefr].push(w)
  }
  return { c1: uniqueOk('en', out.c1), c2: uniqueOk('en', out.c2) }
}

function parseWordhoardRankList(lang: 'de' | 'es'): string[] {
  const db = new Database(ensureWordhoardDb(), { readonly: true })
  try {
    const rows = db
      .query(
        `SELECT lemma, frequency_rank AS rank
         FROM word
         WHERE lang = ? AND pos IN ('NOUN', 'VERB', 'ADJ', 'ADV')
         ORDER BY frequency_rank ASC`,
      )
      .all(lang) as { lemma: string; rank: number }[]
    return uniqueOk(
      lang,
      rows.map((r) => r.lemma),
    )
  } finally {
    db.close()
  }
}

function deEsBandSlice(all: string[], cefr: NewCefr): string[] {
  const [lo, hi] = DE_ES_BANDS[cefr]
  return all.slice(lo, hi)
}

function parseWordhoardBands(lang: 'de' | 'es'): Record<NewCefr, string[]> {
  const all = parseWordhoardRankList(lang)
  return {
    b2: deEsBandSlice(all, 'b2'),
    c1: deEsBandSlice(all, 'c1'),
    c2: deEsBandSlice(all, 'c2'),
  }
}

function parseFreqPt(): string[] {
  const file = PT_FREQ_PATH
  const lines = readFileSync(file, 'utf8').split('\n')
  const stop = new Set(
    `QUE PARA COM UMA POR MAIS COMO MAS DOS DAS NOS NAS SEM ELE ELA ELES ELAS
     ISSO ISTO AQUI ALI TUDO NADA NUNCA SEMPRE TAMBÉM PORQUE ENTÃO ASSIM
     FAZER VAMOS VOCÊ TER COISA DIZER QUERO ESTAVA POSSO ACHO FALAR DISSE AINDA
     FOI SER ESTAR TEM TÊM FOI FORAM SOBRE ENTRE ATÉ DEPOIS ANTES AGORA HOJE
     MUITO POUCO TODO TODA TODOS OUTRO OUTRA MESMO MESMA BOM BOA BEM MAL
     SEI VOU VAI VÃO QUERO PODE PODEM SOU SOMOS SÃO ERA ERAM ESTOU ESTÁ
     MIM COMIGO CONTIGO NOSCO DELE DELA DELES DELAS NELE NELA`.split(/\s+/).map(nfcUpper),
  )
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of lines) {
    const raw = line.trim().split(/\s+/)[0]
    if (!raw) continue
    const word = okLemma('pt', raw)
    if (!word || stop.has(word) || seen.has(word)) continue
    seen.add(word)
    out.push(word)
  }
  return out.slice(200)
}

function ptBandSlice(all: string[], cefr: NewCefr): string[] {
  const [lo, hi] = PT_BANDS[cefr]
  return all.slice(lo, hi)
}

function spoiler(hay: string, lemma: string): boolean {
  const h = hay.normalize('NFC').toLowerCase()
  const n = lemma.normalize('NFC').toLowerCase().trim()
  if (!n) return false
  const re = new RegExp(`(?:^|[^\\p{L}\\p{M}])${escapeRe(n)}(?:[^\\p{L}\\p{M}]|$)`, 'iu')
  return re.test(h)
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function glossCachePath(lang: Lang) {
  return path.join(DATA, 'gloss-cache', `${lang}.json`)
}

function synonymCachePath(lang: Lang) {
  return path.join(DATA, 'synonym-cache', `${lang}.json`)
}

function loadGlossCache(lang: Lang): Record<string, string> {
  const f = glossCachePath(lang)
  if (!existsSync(f)) return {}
  return JSON.parse(readFileSync(f, 'utf8')) as Record<string, string>
}

function saveGlossCache(lang: Lang, cache: Record<string, string>) {
  mkdirSync(path.dirname(glossCachePath(lang)), { recursive: true })
  writeFileSync(glossCachePath(lang), JSON.stringify(cache, null, 2) + '\n')
}

function loadSynonymCache(lang: Lang): Record<string, string[]> {
  const f = synonymCachePath(lang)
  if (!existsSync(f)) return {}
  return JSON.parse(readFileSync(f, 'utf8')) as Record<string, string[]>
}

function saveSynonymCache(lang: Lang, cache: Record<string, string[]>) {
  mkdirSync(path.dirname(synonymCachePath(lang)), { recursive: true })
  writeFileSync(synonymCachePath(lang), JSON.stringify(cache, null, 2) + '\n')
}

/** On-disk packs not in the write set are frozen exclusive keys (ADR 0028). */
function loadFrozenFoldKeys(lang: Lang, writeLevels: ReadonlySet<string>): Set<string> {
  const packs: { lemmas: { word: string }[] }[] = []
  for (const cefr of [...EXISTING_CEFRS, ...NEW_CEFRS]) {
    if (writeLevels.has(cefr)) continue
    const file = path.join(ROOT, 'public/packs', lang, `${cefr}.json`)
    if (!existsSync(file)) continue
    packs.push(JSON.parse(readFileSync(file, 'utf8')) as { lemmas: { word: string }[] })
  }
  return loadFoldKeysFromPackLemmas(lang, packs)
}

function sourceCandidates(lang: Lang, ptAll: string[] | null): Record<NewCefr, string[]> {
  if (lang === 'en') {
    const oct = parseOctanove()
    return { b2: parseCefrjB2(), c1: oct.c1, c2: oct.c2 }
  }
  if (lang === 'pt') {
    const all = ptAll ?? parseFreqPt()
    return {
      b2: ptBandSlice(all, 'b2'),
      c1: ptBandSlice(all, 'c1'),
      c2: ptBandSlice(all, 'c2'),
    }
  }
  if (lang === 'fr' || lang === 'it') {
    throw new Error(`${lang} bands come from selectFrBands, not sourceCandidates`)
  }
  return parseWordhoardBands(lang)
}

const LANG_NAME: Record<Lang, string> = {
  en: 'English',
  de: 'German',
  es: 'Spanish',
  pt: 'Portuguese',
  fr: 'French',
  it: 'Italian',
}

const GLOSS_STYLE: Record<Lang, string> = {
  en: 'Prefer "a/an/the …" or "to …" style definitions.',
  de: 'Schreib ausschließlich auf Deutsch — kein Englisch. Bevorzuge "ein/eine/der …" oder einen Infinitiv ohne "to".',
  es: 'Escribe únicamente en español — nunca inglés. Prefiere "un/una/el …" o un infinitivo sin "to".',
  pt: 'Escreve apenas em português — nunca inglês. Prefere "um/uma/o/a …" ou um infinitivo sem "to".',
  fr: 'Écris uniquement en français — jamais en anglais. Préfère « un/une/le/la … » ou un infinitif. Écris œ, pas oe.',
  it: 'Scrivi solo in italiano — mai in inglese. Preferisci « un/una/il/la … » o un infinito. Scrivi à, è, é, ì, ò, ù, non la forma senza accento.',
}

function glossRejected(lang: Lang, word: string, gloss: string | undefined): boolean {
  if (!gloss || isTemplateGloss(gloss) || spoiler(gloss, word)) return true
  // #179/#193: packs:check fails stem/family spoilers on every pack (empty
  // baseline), so generation rejects a leaking gloss instead of caching it.
  if (stemSpoilerTokens(gloss, word).length > 0) return true
  if (familyLeakTokens(gloss, word, lang).length > 0) return true
  // #366: the gloss cannot rescue a listed name. Allowlisted homographs stay.
  if (listedNameRejected(lang, word, NAMES)) return true
  if (onNameList(word, NAMES) && isPersonNameGloss(gloss, lang)) return true
  // The pack content policy applies the same denylist guards before anything
  // reaches the caches: a gloss token the checker would reject (ADR 0066
  // pattern hits, profanity/slur exacts) is never cached or shipped.
  for (const tok of letterTokens(gloss)) {
    if (isDeniedGlossToken(tok, lang, word)) return true
  }
  return isWrongLanguageGloss(lang, gloss, isWordOfLang)
}

function parseJsonObject(content: string): Record<string, unknown> | null {
  const jsonMatch = content.match(/\{[\s\S]*\}/)
  if (!jsonMatch) return null
  try {
    return JSON.parse(jsonMatch[0]) as Record<string, unknown>
  } catch {
    return null
  }
}

function lookupParsed(parsed: Record<string, unknown>, w: string): unknown {
  return (
    parsed[w] ??
    parsed[w.toLowerCase()] ??
    parsed[nfcUpper(w)] ??
    Object.entries(parsed).find(([k]) => nfcUpper(k) === w)?.[1]
  )
}

async function generateGlosses(
  lang: Lang,
  words: string[],
  cache: Record<string, string>,
  /** #423: target pack band — when set, the prompt demands CEFR-band-safe words. */
  cefr?: PackCefr,
  /** #423: allowed vocabulary (pack lemmas at or below `cefr`), embedded in the prompt. */
  allowedWords?: string[],
  /** lemma → gloss tokens the grow gate rejected (above ceiling / stem leak); the prompt forbids them for that lemma. */
  forbiddenByWord?: Record<string, readonly string[]>,
): Promise<void> {
  const missing = words.filter((w) => glossRejected(lang, w, cache[w]))
  if (missing.length === 0) return

  const key = readMistralKey()
  if (!key) {
    throw new Error(
      `Need glosses for ${missing.length} ${lang} lemmas but no Mistral key (set MISTRAL_API_KEY)`,
    )
  }

  // #423: band-aware + stem-safe rules, so --grow glosses do not fail the
  // hint ceiling or the stem/family spoiler gate on first write.
  const bandRules = cefr
    ? `CEFR level ${cefr.toUpperCase()}: use ONLY words a ${cefr.toUpperCase()} learner already knows — no word above ${cefr.toUpperCase()} level. ` +
      `Never use the lemma itself, any inflected/derived form of it, or any word sharing its first 4 letters or its word stem. ` +
      (allowedWords?.length
        ? `Allowed vocabulary (use ONLY words from this list, normal inflections fine): ${allowedWords.join(', ')}. `
        : '')
    : ''

  const BATCH = 60
  console.log(`Generating ${missing.length} ${lang} glosses in batches of ${BATCH}…`)
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH)
    const lemmaLines = batch.map((w) => {
      const fb = forbiddenByWord?.[w]
      return fb?.length ? `${w} (do NOT use: ${fb.join(', ')})` : w
    })
    const forbiddenRule = batch.some((w) => (forbiddenByWord?.[w] ?? []).length)
      ? `A lemma annotated "(do NOT use: …)" lists words that are above the ${cefr?.toUpperCase() ?? ''} level or leak the lemma — never use them in that lemma's gloss.\n`
      : ''
    const prompt =
      `Language: ${LANG_NAME[lang]} (${lang}).\n` +
      `Write a short learner dictionary gloss for each lemma in ${LANG_NAME[lang]} only (one simple sentence or clause).\n` +
      `Rules: ${bandRules}${forbiddenRule}` +
      `never include the lemma itself as a whole word in its gloss (do not start with the lemma); ` +
      `no letter-count or classroom-template fluff; no NSFW; never define a lemma as a given name, surname, or person. ${GLOSS_STYLE[lang]}\n` +
      `Return JSON object mapping each UPPERCASE lemma to its gloss string.\n` +
      `Lemmas:\n${lemmaLines.join('\n')}`

    const content = await mistralChat(
      key,
      `You write concise learner-dictionary glosses in ${LANG_NAME[lang]} only (ADR 0030). Reply with a single JSON object only.`,
      prompt,
      0.2,
    )
    const parsed = parseJsonObject(content)
    if (!parsed) throw new Error(`No JSON in gloss response: ${content.slice(0, 200)}`)
    for (const w of batch) {
      const g = lookupParsed(parsed, w)
      if (!g || typeof g !== 'string') {
        console.warn(`  missing gloss for ${w}`)
        continue
      }
      const gloss = g.trim()
      if (glossRejected(lang, w, gloss)) {
        console.warn(`  rejected gloss for ${w}: ${gloss.slice(0, 60)}`)
        continue
      }
      cache[w] = gloss
    }
    saveGlossCache(lang, cache)
    console.log(`  ${lang} glosses ${Math.min(i + BATCH, missing.length)}/${missing.length}`)
  }

  let leftovers = words.filter((w) => glossRejected(lang, w, cache[w]))
  for (let attempt = 0; attempt < 3 && leftovers.length; attempt++) {
    console.log(`  ${lang} retry ${attempt + 1}: ${leftovers.length} leftovers`)
    for (let i = 0; i < leftovers.length; i += 20) {
      const batch = leftovers.slice(i, i + 20)
      const prompt =
        `Language: ${LANG_NAME[lang]} (${lang}).\n` +
        `For each lemma, write a short ${LANG_NAME[lang]} learner gloss that does NOT contain the lemma as a whole word at all.\n` +
        (cefr
          ? `CEFR level ${cefr.toUpperCase()}: use ONLY words a ${cefr.toUpperCase()} learner already knows. Do NOT use the lemma, any inflected/derived form of it, or any word sharing its first 4 letters or its word stem. ` +
            (allowedWords?.length
              ? `Allowed vocabulary (only these words, inflections fine): ${allowedWords.join(', ')}. `
              : '') +
            '\n'
          : '') +
        `${GLOSS_STYLE[lang]} Define the meaning using other ${LANG_NAME[lang]} words only. JSON object mapping UPPERCASE lemma → gloss.\n` +
        batch
          .map((w) => {
            const fb = forbiddenByWord?.[w]
            return fb?.length ? `- ${w} (do NOT use: ${fb.join(', ')})` : `- ${w}`
          })
          .join('\n')
      try {
        const content = await mistralChat(
          key,
          `JSON only. Gloss in ${LANG_NAME[lang]} only (ADR 0030). Each gloss must avoid the headword as a whole word (ADR 0023).`,
          prompt,
          0.4,
        )
        const parsed = parseJsonObject(content)
        if (!parsed) continue
        for (const w of batch) {
          const g = lookupParsed(parsed, w)
          if (!g || typeof g !== 'string') continue
          const gloss = g.trim()
          if (glossRejected(lang, w, gloss)) continue
          cache[w] = gloss
        }
      } catch {
        /* retry leftover batch later */
      }
      saveGlossCache(lang, cache)
    }
    leftovers = words.filter((w) => glossRejected(lang, w, cache[w]))
  }
  if (leftovers.length) {
    console.warn(`  ${lang} still missing glosses: ${leftovers.join(', ')}`)
  }
}

function cleanSynonyms(lang: Lang, lemma: string, raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === 'string')
    : typeof raw === 'string'
      ? raw.split(/[,;|/]/)
      : []
  // #362: generation applies the same chip language gate as packs:check
  // (gate languages, pt first) whenever the Hunspell dicts are loaded.
  return filterSynonymChips(lemma, list, DENY, lang, dictsReady() ? isWordOfLang : undefined)
}

function attribution(lang: Lang, cefr: PackCefr): { license: string; attribution: string[] } {
  const level = cefr.toUpperCase()
  if (lang === 'en' && cefr === 'b2') {
    return {
      license:
        'CEFR-J Wordlist terms: free use with citation (© Tono Laboratory, TUFS)',
      attribution: [
        `Hiato EN ${level} learner pack — original glosses and synonym chips (2026).`,
        'The CEFR-J Wordlist Version 1.5. Compiled by Yukio Tono, Tokyo University of Foreign Studies. Retrieved from http://www.cefr-j.org/download.html on 1/20/2020 (via openlanguageprofiles/olp-en-cefrj).',
        'English B2 lemmas selected from that wordlist at the same level. Not a public-domain dedication and not a verbatim dump. Glosses and synonym chips are original Hiato learner copy.',
      ],
    }
  }
  if (lang === 'en') {
    return {
      license:
        'CC-BY-SA-4.0 (lemmas from Octanove Vocabulary Profile C1/C2; glosses original to Hiato)',
      attribution: [
        `Hiato EN ${level} learner pack — original glosses and synonym chips (2026).`,
        'English C1/C2 lemmas selected from the Octanove Vocabulary Profile (CC-BY-SA-4.0) as a tagged add-on above CEFR-J.',
        'Creator: Octanove Labs. Source: https://github.com/openlanguageprofiles/olp-en-cefrj',
        'Share-alike applies to the redistributed lemma list. Glosses and synonym chips are original Hiato learner copy (2026).',
      ],
    }
  }
  if (lang === 'fr' || lang === 'it') {
    const code = lang === 'fr' ? 'FR' : 'IT'
    const honesty =
      lang === 'fr'
        ? 'FR A1–C2 lemmas are frequency-rank bands from wordhoard v0.1.0 (CC-BY-SA-4.0), not DELF or DALF lists (ADR 0040).'
        : 'IT A1–C2 lemmas are frequency-rank bands from wordhoard v0.1.0 (CC-BY-SA-4.0), not CELI, CILS, or PLIDA lists (ADR 0040).'
    return {
      license:
        'CC-BY-SA-4.0 (lemmas from wordhoard frequency-rank bands; glosses original to Hiato)',
      attribution: [
        `Hiato ${code} ${level} learner pack — original glosses and synonym chips (2026).`,
        honesty,
        'Creator: natema. Source: https://github.com/natema/wordhoard. Also credit Wiktionary contributors and OpenSubtitles via hermitdave/FrequencyWords, as the wordhoard NOTICE requires.',
        'Share-alike applies to the redistributed lemma list. Glosses and synonym chips are original Hiato learner copy (2026).',
      ],
    }
  }
  if (lang === 'pt') {
    return {
      license: 'CC-BY-SA-4.0 (FrequencyWords pt_50k; glosses original to Hiato)',
      attribution: [
        `Hiato PT ${level} learner pack — original glosses and synonym chips (2026).`,
        'Portuguese lemmas, including the original v0 packs and later bands, come from hermitdave/FrequencyWords content/2018/pt/pt_50k.txt (OpenSubtitles frequency). Content CC-BY-SA-4.0; the FrequencyWords code is MIT. Not a Wiktionary dump.',
        'Creator: Hermit Dave. Source: https://github.com/hermitdave/FrequencyWords',
        'C-levels are frequency-rank slices, not CAPLE lists (ADR 0029).',
        'Glosses and synonym chips are original Hiato learner copy (2026).',
      ],
    }
  }
  const names: Record<'de' | 'es', string> = { de: 'DE', es: 'ES' }
  const honesty =
    lang === 'de'
      ? 'DE B2–C2 lemmas are frequency-rank bands from wordhoard v0.1.0 (CC-BY-SA-4.0). German CEFR labels in that dataset are calibrated against Goethe-Institut lists, not copied from them (ADR 0029).'
      : 'ES B2–C2 lemmas are frequency-rank bands from wordhoard v0.1.0 (CC-BY-SA-4.0), not Instituto Cervantes lists (ADR 0029).'
  return {
    license:
      'CC-BY-SA-4.0 (lemmas from wordhoard frequency-rank bands; glosses original to Hiato)',
    attribution: [
      `Hiato ${names[lang]} ${level} learner pack — original glosses and synonym chips (2026).`,
      honesty,
      'Creator: natema. Source: https://github.com/natema/wordhoard. Also credit Wiktionary contributors and OpenSubtitles via hermitdave/FrequencyWords, as the wordhoard NOTICE requires.',
      'Share-alike applies to the redistributed lemma list. Glosses and synonym chips are original Hiato learner copy (2026).',
    ],
  }
}

function hasRealGloss(lang: Lang, word: string, cache: Record<string, string>): boolean {
  return !glossRejected(lang, word, cache[word])
}

function buildLemmas(
  lang: Lang,
  cefr: PackCefr,
  words: string[],
  glossCache: Record<string, string>,
  synCache: Record<string, string[]>,
): Lemma[] {
  const lemmas: Lemma[] = []
  for (const w of words) {
    const gloss = glossCache[w]
    if (glossRejected(lang, w, gloss)) {
      throw new Error(`${lang}: missing real gloss for ${w}`)
    }
    const synonyms = cleanSynonyms(lang, w, synCache[w])
    // ADR 0055 / #315: carry the source pos through (CEFR-J/Octanove for EN,
    // wordhoard word.pos for DE/ES/FR/IT; PT has no licensed pos source).
    const pos = posSourceInfo(lang, cefr, w).pos
    lemmas.push({
      word: w,
      gloss,
      ...(synonyms.length ? { synonyms } : {}),
      ...(pos ? { pos } : {}),
    })
  }
  return lemmas
}

function parseArgs(argv: string[]) {
  let dryRun = false
  let repairGloss = false
  let forceGloss = false
  let grow = false
  let levelsExplicit = false
  let langExplicit = false
  let levels: PackCefr[] = [...NEW_CEFRS]
  let langs: Lang[] = [...LANGS]
  for (const a of argv) {
    if (a === '--dry-run') dryRun = true
    else if (a === '--repair-gloss') repairGloss = true
    else if (a === '--force-gloss') forceGloss = true
    else if (a === '--grow') grow = true
    else if (a.startsWith('--lang=')) {
      const id = a.slice('--lang='.length).trim().toLowerCase()
      if (!['en', 'pt', 'de', 'es', 'fr', 'it'].includes(id)) {
        throw new Error(`invalid --lang=${id}`)
      }
      langs = [id as Lang]
      langExplicit = true
    } else if (a.startsWith('--levels=')) {
      const parts = a
        .slice('--levels='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
      if (parts.length === 0) throw new Error('--levels= must list at least one CEFR band')
      for (const p of parts) {
        if (!(PACK_CEFR_LEVELS as readonly string[]).includes(p)) {
          throw new Error(`invalid level ${p}`)
        }
      }
      levelsExplicit = true
      levels = parts as PackCefr[]
    }
  }
  // --grow covers all 36 packs unless narrowed (ADR 0058).
  if (grow) {
    if (!langExplicit) langs = [...ALL_LANGS]
    if (!levelsExplicit) levels = [...PACK_CEFR_LEVELS]
  }
  return { dryRun, repairGloss, forceGloss, grow, levels, levelsExplicit, langs }
}

function writePack(
  lang: Lang,
  cefr: PackCefr,
  lemmas: Lemma[],
  opts?: { bootstrapLang?: 'fr' | 'it' },
) {
  const outFile = path.join(ROOT, 'public/packs', lang, `${cefr}.json`)
  mkdirSync(path.dirname(outFile), { recursive: true })
  assertPackWriteAllowed(outFile, cefr, opts)
  const meta = attribution(lang, cefr)
  const pack = {
    version: 3,
    lang,
    cefr,
    license: meta.license,
    attribution: meta.attribution,
    lemmas,
  }
  writeFileSync(outFile, JSON.stringify(pack) + '\n')
  console.log(`${lang}/${cefr}: wrote ${lemmas.length} lemmas`)
}

type ShippedPack = {
  version: number
  lang: Lang
  cefr: string
  license: string
  attribution: string[]
  lemmas: Lemma[]
}

async function repairGlossLanguage(langs: Lang[]): Promise<void> {
  for (const lang of langs) {
    const cache = loadGlossCache(lang)
    const need = new Set<string>()
    const packs: { file: string; cefr: string; pack: ShippedPack }[] = []
    for (const cefr of [...EXISTING_CEFRS, ...NEW_CEFRS]) {
      const file = path.join(ROOT, 'public/packs', lang, `${cefr}.json`)
      if (!existsSync(file)) continue
      const pack = JSON.parse(readFileSync(file, 'utf8')) as ShippedPack
      packs.push({ file, cefr, pack })
      for (const L of pack.lemmas) {
        const w = nfcUpper(L.word)
        if (L.gloss && !cache[w]) cache[w] = L.gloss
        if (!hasRealGloss(lang, w, cache)) need.add(w)
      }
    }
    await generateGlosses(lang, [...need], cache)
    saveGlossCache(lang, cache)
    for (const { file, cefr, pack } of packs) {
      let changed = 0
      for (const L of pack.lemmas) {
        const w = nfcUpper(L.word)
        const g = cache[w]
        if (g && g !== L.gloss && hasRealGloss(lang, w, cache)) {
          L.gloss = g
          changed++
        }
      }
      if (!changed) continue
      if (!isExistingCefr(cefr)) assertPackWriteAllowed(file, cefr)
      pack.version = nextPackVersion(`${lang}/${cefr}.json`, pack.version)
      writeFileSync(file, JSON.stringify(pack) + '\n')
      console.log(`${lang}/${cefr}: repaired ${changed} glosses`)
    }
  }
}

function packsPresent(lang: 'fr' | 'it'): boolean {
  for (const cefr of PACK_CEFR_LEVELS) {
    if (existsSync(path.join(ROOT, 'public/packs', lang, `${cefr}.json`))) return true
  }
  return false
}

function packFloor(_cefr: PackCefr): number {
  return FLOOR_C2
}

function loadWordhoardContent(lang: 'fr' | 'it'): {
  rows: { lemma: string; pos: string; rank: number }[]
  inflected: Set<string>
} {
  const db = new Database(ensureWordhoardDb(), { readonly: true })
  try {
    const rows = db
      .query(
        `SELECT lemma, pos, frequency_rank AS rank
         FROM word
         WHERE lang = ? AND pos IN ('NOUN', 'VERB', 'ADJ', 'ADV')
         ORDER BY frequency_rank ASC`,
      )
      .all(lang) as { lemma: string; pos: string; rank: number }[]
    if (lang !== 'fr') return { rows, inflected: new Set() }
    const inf = db
      .query(
        `SELECT w.lemma AS lemma
         FROM word w
         JOIN word_form wf ON wf.form = w.lemma
         JOIN word other ON other.id = wf.word_id
         WHERE w.lang = ? AND w.pos = 'VERB'
           AND other.lang = ? AND other.pos = 'VERB'
           AND other.lemma != w.lemma`,
      )
      .all(lang, lang) as { lemma: string }[]
    return { rows, inflected: new Set(inf.map((r) => nfcUpper(r.lemma))) }
  } finally {
    db.close()
  }
}

/** One-time FR/IT A1–C2 write. A1–B1 only when that language has no pack yet. */
async function runFrequencyLang(
  lang: 'fr' | 'it',
  opts: {
    dryRun: boolean
    forceGloss: boolean
    levels: PackCefr[]
    levelsExplicit: boolean
  },
): Promise<void> {
  const bootstrap = !packsPresent(lang)
  let levels = [...opts.levels]
  if (bootstrap && !opts.levelsExplicit) levels = [...PACK_CEFR_LEVELS]
  if (!bootstrap) {
    for (const cefr of levels) {
      if (isExistingCefr(cefr)) {
        throw new Error(`${lang}/${cefr} already exists; expand will not overwrite A1–B1`)
      }
    }
  }
  console.log(`${lang}: loading wordhoard (bootstrap=${bootstrap})…`)
  const { rows, inflected } = loadWordhoardContent(lang)
  console.log(`${lang}: ${rows.length} content rows, ${inflected.size} inflected verb lemmas`)
  const plan = selectFrBands(rows, {
    lang,
    inflectedVerbs: inflected,
    accept: (word) =>
      !EXTRA_STOP.has(word) &&
      isWordOfLang(lang, word) &&
      !listedNameRejected(lang, word, NAMES) &&
      // #426: reintroduce-deny words are not valid candidates (#423 re-appended them)
      !isReintroduceDenied(word, lang, REINTRODUCE),
    denylist: GROW_DENY,
    target: TARGET,
    surplus: 40,
  })
  console.log(`${lang}: filtered ${plan.filtered}`)
  for (const cefr of PACK_CEFR_LEVELS) {
    console.log(
      `${lang}/${cefr}: candidates ${plan.bands[cefr].length} ceiling ${plan.ceilings[cefr]}`,
    )
  }
  for (const cefr of levels) {
    const floor = packFloor(cefr)
    if (plan.bands[cefr].length < floor) {
      throw new Error(
        `${lang}/${cefr}: ${plan.bands[cefr].length} candidates below floor ${floor}`,
      )
    }
  }
  if (opts.dryRun) {
    console.log('dry-run: skip gloss/synonym generation and pack writes')
    return
  }

  const glossCache = loadGlossCache(lang)
  const synCache = loadSynonymCache(lang)
  const glossed: Record<FrCefr, string[]> = {
    a1: [],
    a2: [],
    b1: [],
    b2: [],
    c1: [],
    c2: [],
  }
  for (const cefr of levels) {
    const pool = plan.bands[cefr]
    if (opts.forceGloss) {
      for (const w of pool) delete glossCache[w]
    }
    await generateGlosses(lang, pool, glossCache)
    saveGlossCache(lang, glossCache)
    const kept: string[] = []
    for (const w of pool) {
      if (!hasRealGloss(lang, w, glossCache)) continue
      kept.push(w)
      if (kept.length >= TARGET) break
    }
    const floor = packFloor(cefr)
    if (kept.length < floor) {
      throw new Error(`${lang}/${cefr}: only ${kept.length} glossed lemmas (floor ${floor})`)
    }
    glossed[cefr] = kept
  }
  const needSyn = levels.flatMap((cefr) => glossed[cefr])
  await generateSynonyms(lang, needSyn, synCache, DENY, (cache) =>
    saveSynonymCache(lang, cache), dictsReady() ? isWordOfLang : undefined,
  )
  saveSynonymCache(lang, synCache)
  for (const cefr of levels) {
    const words = glossed[cefr]
    const withSyn = words.filter((w) => cleanSynonyms(lang, w, synCache[w]).length > 0).length
    const pct = words.length ? withSyn / words.length : 0
    console.log(`${lang}/${cefr}: synonym coverage ${(pct * 100).toFixed(0)}%`)
    const lemmas = buildLemmas(lang, cefr, words, glossCache, synCache)
    writePack(lang, cefr, lemmas, {
      bootstrapLang: bootstrap && isExistingCefr(cefr) ? lang : undefined,
    })
  }
}

/* ---------- --grow pipeline mode (ADR 0058, #328) ---------- */

/**
 * Test seam: HIATO_GROW_CANDIDATES points at a JSON file mapping
 * `lang/cefr` to candidate words, replacing the downloaded ADR 0029 sources
 * so a fixture-based `--grow --dry-run` runs without network.
 */
function loadGrowCandidatesOverride(): Record<string, string[]> | null {
  const file = process.env.HIATO_GROW_CANDIDATES
  if (!file) return null
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>
}

const growFreqListCache = new Map<string, string[]>()

function growFreqList(lang: 'pt' | 'de' | 'es'): string[] {
  const cached = growFreqListCache.get(lang)
  if (cached) return cached
  const all = lang === 'pt' ? parseFreqPt() : parseWordhoardRankList(lang)
  growFreqListCache.set(lang, all)
  return all
}

const growFrItCache = new Map<WordhoardBandLang, FrFiltered[]>()

function growFrItFiltered(lang: 'fr' | 'it'): FrFiltered[] {
  const cached = growFrItCache.get(lang)
  if (cached) return cached
  const { rows, inflected } = loadWordhoardContent(lang)
  const filtered = filterFrRows(
    rows,
    inflected,
    (word) =>
      !EXTRA_STOP.has(word) &&
      isWordOfLang(lang, word) &&
      !listedNameRejected(lang, word, NAMES) &&
      // #426: reintroduce-deny words are not valid grow candidates (#423 re-appended them)
      !isReintroduceDenied(word, lang, REINTRODUCE),
    GROW_DENY,
    lang,
  )
  growFrItCache.set(lang, filtered)
  return filtered
}

/** In-band --grow candidates from the ADR 0029 sources, widened windows (ADR 0058). */
function realGrowCandidates(lang: Lang, cefr: PackCefr): string[] {
  if (lang === 'en') {
    if (cefr === 'c1' || cefr === 'c2') return parseOctanove()[cefr]
    return parseCefrjLevel(cefr)
  }
  if (lang === 'fr' || lang === 'it') {
    return frItGrowBand(growFrItFiltered(lang), cefr)
  }
  const [lo, hi] = bandWindow(cefr)
  return growFreqList(lang).slice(lo, hi)
}

function loadShippedPack(lang: Lang, cefr: PackCefr): ShippedPack {
  const file = path.join(ROOT, 'public/packs', lang, `${cefr}.json`)
  if (!existsSync(file)) {
    throw new Error(`${lang}/${cefr}: missing shipped pack — --grow appends to existing packs only`)
  }
  return JSON.parse(readFileSync(file, 'utf8')) as ShippedPack
}

type GrownPack = {
  rel: string
  lang: Lang
  cefr: PackCefr
  before: ShippedPack
  after: ShippedPack
}

/** Project the on-disk byte budget after a grow run; pure check via checkPackBudget. */
function projectPackBudget(grown: readonly GrownPack[]): string[] {
  const byRel = new Map(
    grown.map((g) => [
      g.rel,
      canonicalPackBytes(g.after),
    ]),
  )
  const root = path.join(ROOT, 'public', 'packs')
  const snaps: PackByteSnapshot[] = []
  for (const lang of readdirSync(root)) {
    for (const name of readdirSync(path.join(root, lang))) {
      if (!name.endsWith('.json')) continue
      const rel = `${lang}/${name}`
      snaps.push({ rel, bytes: byRel.get(rel) ?? statSync(path.join(root, lang, name)).size })
    }
  }
  return checkPackBudget(snaps)
}

/**
 * `--grow [--lang=X] [--levels=…] [--dry-run]` (ADR 0058): load the shipped
 * pack, keep existing lemma slots, treat all six packs' fold-keys as taken,
 * append in-band candidates from the widened windows through the existing
 * gates, generate Mistral glosses/synonyms for appended lemmas only, gate
 * every appended lemma with the same checks packs:check runs later (#179/#193
 * stem/family spoiler, hint ceiling), and write with version+1. Hard-refuses
 * any rewrite of an existing slot and any budget overrun. The only mode
 * allowed to write a1–b1 for en/pt/de/es.
 */
async function runGrow(opts: { dryRun: boolean; levels: PackCefr[]; langs: Lang[] }): Promise<void> {
  const override = loadGrowCandidatesOverride()
  if (!override) await ensureSources()
  const stemCacheByLang = loadHintStemCache()

  const plans: {
    lang: Lang
    packs: Record<string, ShippedPack>
    bands: Record<string, GrowBandPlan>
  }[] = []
  for (const lang of opts.langs) {
    const packs: Record<string, ShippedPack> = {}
    for (const cefr of PACK_CEFR_LEVELS) packs[cefr] = loadShippedPack(lang, cefr)
    const taken = loadFoldKeysFromPackLemmas(lang, Object.values(packs))
    // ADR 0028 addendum: accent-only pairs fail packs:check across a language's
    // packs unless allowlisted, so --grow must never append an accent twin of
    // a shipped or already-appended lemma (BOITE into fr/a2 while fr/a1 ships
    // BOÎTE). foldKey keeps accents distinct, so `taken` alone misses these.
    const accentAllow = loadAccentAllowlist()
    const accentSeen = new Map<string, string>() // accentKey → representative word
    for (const c of PACK_CEFR_LEVELS) {
      for (const L of packs[c]!.lemmas) {
        const w = nfcUpper(L.word)
        const ak = accentKey(w)
        if (!accentSeen.has(ak)) accentSeen.set(ak, w)
      }
    }
    const accentOk = (raw: string): boolean => {
      const other = accentSeen.get(accentKey(raw))
      if (!other) return true
      if (foldKey(lang, other) === foldKey(lang, raw)) return true // exact fold dupe: `taken` handles it
      return accentPairAllowed(accentAllow, lang, other, raw)
    }
    // #410: the easiest-band map grows with every appended lemma, so a
    // candidate can resolve a lower pack's unresolved gloss/synonym token and
    // push it above that pack's hint ceiling (committed-lemma breakage). The
    // guard drops such candidates before planning, keeping capacity honest.
    const breakIndex = appendBreakIndex(
      lang,
      PACK_CEFR_LEVELS.map((c) => ({ cefr: c, lemmas: packs[c]!.lemmas })),
      stemCacheByLang[lang] ?? new Map<string, string[]>(),
    )
    const bands: Record<string, GrowBandPlan> = {}
    for (const cefr of opts.levels) {
      let candidates = override
        ? (override[`${lang}/${cefr}`] ?? [])
        : realGrowCandidates(lang, cefr)
      const before = candidates.length
      candidates = candidates.filter((w) => !appendBreaksCeiling(lang, w, cefr, breakIndex))
      // Accent-twin guard: drop candidates whose accent key is already shipped
      // (or appended earlier this run) unless the pair is allowlisted; also
      // keep only the first candidate per accent key within this band.
      const seenAccent = new Set<string>()
      candidates = candidates.filter((w) => {
        if (!accentOk(w)) return false
        const ak = accentKey(w)
        if (seenAccent.has(ak)) return false
        seenAccent.add(ak)
        return true
      })
      if (candidates.length !== before) {
        console.log(
          `${lang}/${cefr}: ceiling/accent guards dropped ${before - candidates.length} candidates that would break lower packs or form accent-only pairs`,
        )
      }
      const plan = planGrowBand(
        lang,
        cefr,
        packs[cefr]!.lemmas.map((l) => l.word),
        candidates,
        taken,
        GROW_DENY,
      )
      for (const w of plan.appended) {
        breakIndex.delete(foldKey(lang, w))
        const ak = accentKey(w)
        if (!accentSeen.has(ak)) accentSeen.set(ak, nfcUpper(w))
      }
      bands[cefr] = plan
      console.log(
        `${lang}/${cefr}: existing ${plan.existing}, capacity ${plan.capacity}, target ${plan.target} (cap ${PACK_TARGET_CAP}), bandTarget ${plan.bandTarget}, room ${plan.room}, append ${plan.appended.length}`,
      )
    }
    plans.push({ lang, packs, bands })
  }

  if (opts.dryRun) {
    console.log('')
    console.log('| pack | existing | capacity | target | bandTarget | append |')
    console.log('| --- | --- | --- | --- | --- | --- |')
    for (const { lang, bands } of plans) {
      for (const cefr of opts.levels) {
        const p = bands[cefr]!
        console.log(
          `| ${lang}/${cefr} | ${p.existing} | ${p.capacity} | ${p.target} | ${p.bandTarget} | ${p.appended.length} |`,
        )
      }
    }
    console.log('dry-run: skip gloss/synonym generation and pack writes')
    return
  }

  // Plan every write in memory first; the budget guard runs fail-closed
  // before any file is touched.
  const grown: GrownPack[] = []
  for (const { lang, packs, bands } of plans) {
    const appendedWords = opts.levels.flatMap((cefr) => bands[cefr]!.appended)
    if (appendedWords.length === 0) continue
    const glossCache = loadGlossCache(lang)
    const synCache = loadSynonymCache(lang)
    // #423: allowed vocabulary per band — pack lemmas whose easiest band is at
    // or below the target band, embedded in the gloss prompt so the model's
    // output passes the hint ceiling by construction.
    const easiestAll = buildLemmaEasiestBand(
      lang,
      PACK_CEFR_LEVELS.map((c) => ({ cefr: c, lemmas: packs[c]!.lemmas })),
    )
    const allowedByBand: Record<string, string[]> = {}
    for (const cefr of opts.levels) {
      const max = CEFR_RANK[cefr] ?? 99
      const seen = new Set<string>()
      const words: string[] = []
      for (const c of PACK_CEFR_LEVELS) {
        for (const L of packs[c]!.lemmas) {
          const band = easiestAll.get(foldKey(lang, L.word))
          if (band && (CEFR_RANK[band] ?? 99) <= max) {
            const w = L.word.toLowerCase()
            if (!seen.has(w)) {
              seen.add(w)
              words.push(w)
            }
          }
        }
      }
      allowedByBand[cefr] = words.slice(0, 900)
    }
    // #423: generate per band so each prompt can demand CEFR-band-safe words.
    for (const cefr of opts.levels) {
      const ws = bands[cefr]!.appended
      if (ws.length) await generateGlosses(lang, ws, glossCache, cefr, allowedByBand[cefr])
    }
    saveGlossCache(lang, glossCache)
    await generateSynonyms(lang, appendedWords, synCache, DENY, (cache) =>
      saveSynonymCache(lang, cache), dictsReady() ? isWordOfLang : undefined,
    )
    saveSynonymCache(lang, synCache)

    // #410: gate every appended lemma with the checks packs:check runs after
    // the write (stem/family spoiler #179/#193, hint ceiling, person/place-name
    // gloss #423) against the projected post-grow easiest-band map, so a grow
    // can never ship a pack that fails the checker. Dropping a low-band append
    // can raise another append's hint tokens, so iterate until the kept set is
    // stable.
    const enTags = lang === 'en' ? loadEnEasiestCefr() : null
    const keptByBand: Record<string, string[]> = {}
    for (const cefr of opts.levels) keptByBand[cefr] = [...bands[cefr]!.appended]
    let synDirty = false
    // Tokens the gate rejected per lemma (above ceiling / stem leak) — fed back
    // as explicit "(do NOT use: …)" annotations on the regeneration prompt, so a
    // retry does not deterministically repeat the same over-ceiling gloss.
    const forbiddenByWord: Record<string, string[]> = {}
    for (let pass = 0; pass < 8; pass++) {
      const projected = PACK_CEFR_LEVELS.map((c) => ({
        cefr: c,
        lemmas: [
          ...packs[c]!.lemmas.map((l) => ({ word: l.word })),
          ...(keptByBand[c] ?? []).map((w) => ({ word: w })),
        ],
      }))
      const gateCtx = {
        lemmaEasiestBand: buildLemmaEasiestBand(lang, projected),
        stemCache: stemCacheByLang[lang] ?? new Map<string, string[]>(),
        enEasiestTag: enTags,
        names: NAMES,
      }
      let dropped = 0
      const retryByBand: Record<string, string[]> = {}
      for (const cefr of opts.levels) {
        const kept: string[] = []
        for (const w of keptByBand[cefr]!) {
          if (glossRejected(lang, w, glossCache[w])) {
            console.warn(`${lang}/${cefr}: grow gate dropped ${w} — no clean gloss`)
            dropped++
            const g = glossCache[w] ?? ''
            forbiddenByWord[w] = [
              ...new Set([
                ...(forbiddenByWord[w] ?? []),
                ...stemSpoilerTokens(g, w),
                ...familyLeakTokens(g, w, lang),
              ]),
            ]
            ;(retryByBand[cefr] ??= []).push(w)
            continue
          }
          const chips = cleanSynonyms(lang, w, synCache[w])
          const gate = gateGrownLemma(
            lang,
            cefr,
            { word: w, gloss: glossCache[w], synonyms: chips },
            gateCtx,
          )
          if (gate.synonyms.length !== chips.length) {
            synCache[w] = gate.synonyms
            synDirty = true
          }
          if (!gate.ok) {
            console.warn(`${lang}/${cefr}: grow gate dropped ${w} — ${gate.reasons.join('; ')}`)
            dropped++
            forbiddenByWord[w] = [
              ...new Set([...(forbiddenByWord[w] ?? []), ...gate.leaks, ...gate.hits.map((h) => h.token)]),
            ]
            ;(retryByBand[cefr] ??= []).push(w)
            continue
          }
          if (gate.reasons.length) {
            console.warn(`${lang}/${cefr}: grow gate trimmed ${w} — ${gate.reasons.join('; ')}`)
          }
          kept.push(w)
        }
        keptByBand[cefr] = kept
      }
      if (!dropped) break
      // #423: always delete the dropped lemmas' gloss-cache entries — a cached
      // gloss that fails only the ceiling must never stick across runs (the
      // next run would not regenerate it and re-drop it forever). Regenerate
      // with the band-aware, stem-safe prompt and re-queue only when another
      // pass follows; on the last pass the dropped words stay out of keptByBand
      // and are never written.
      const retryWords = opts.levels.flatMap((c) => retryByBand[c] ?? [])
      for (const w of retryWords) delete glossCache[w]
      if (pass + 1 < 8) {
        for (const cefr of opts.levels) {
          const ws = retryByBand[cefr] ?? []
          if (ws.length) {
            await generateGlosses(lang, ws, glossCache, cefr, allowedByBand[cefr], forbiddenByWord)
            keptByBand[cefr] = [...keptByBand[cefr]!, ...ws]
          }
        }
      }
      // ADR 0067: save whenever a pass deleted gloss entries — also on the
      // literal last pass, where the old `pass + 1 < 8` guard left the stale
      // over-ceiling gloss on disk (the post-fixpoint save only fires when the
      // fixpoint itself dropped something).
      if (retryWords.length) saveGlossCache(lang, glossCache)
    }
    // Final parity fixpoint: re-gate the kept set against the easiest-band map
    // of exactly the kept appends until stable. A lemma can pass a gate pass
    // only because another lemma dropped in that same pass still resolved one
    // of its gloss tokens at a lower band (de/a1 UNIFORM shipped with
    // "Kleidung" while KLEIDUNG was dropped in the final pass) — without this
    // pass it is written and packs:check fails. Gate-only, no regeneration.
    const fixpoint = gateKeptFixpoint(
      lang,
      opts.levels,
      keptByBand,
      PACK_CEFR_LEVELS.map((c) => ({
        cefr: c,
        lemmas: packs[c]!.lemmas.map((l) => ({ word: l.word })),
      })),
      (w) => glossCache[w],
      (w) => cleanSynonyms(lang, w, synCache[w]),
      {
        stemCache: stemCacheByLang[lang] ?? new Map<string, string[]>(),
        enEasiestTag: enTags,
        names: NAMES,
      },
    )
    for (const d of fixpoint.dropped) {
      console.warn(`${lang}/${d.band}: final parity gate dropped ${d.word} — ${d.reasons.join('; ')}`)
      delete glossCache[d.word]
    }
    if (fixpoint.dropped.length) saveGlossCache(lang, glossCache)
    for (const [w, chips] of Object.entries(fixpoint.trimmed)) {
      if ((synCache[w] ?? []).length !== chips.length) {
        synCache[w] = chips
        synDirty = true
      }
    }
    for (const cefr of opts.levels) keptByBand[cefr] = fixpoint.keptByBand[cefr] ?? []
    if (synDirty) saveSynonymCache(lang, synCache)

    for (const cefr of opts.levels) {
      const appended = keptByBand[cefr]!
      if (appended.length === 0) continue
      const lemmas = buildLemmas(lang, cefr, appended, glossCache, synCache)
      const before = packs[cefr]!
      const after: ShippedPack = {
        ...before,
        version: nextPackVersion(`${lang}/${cefr}.json`, before.version),
        lemmas: [...before.lemmas, ...lemmas],
      }
      assertGrowAppendOnly(`${lang}/${cefr}.json`, before.lemmas, after.lemmas)
      grown.push({ rel: `${lang}/${cefr}.json`, lang, cefr, before, after })
    }
  }
  if (grown.length === 0) {
    console.log('grow: every selected pack is already at its bandTarget — nothing to write')
    return
  }

  const budgetErrors = projectPackBudget(grown)
  if (budgetErrors.length) {
    throw new Error(`--grow budget guard failed, no packs written:\n${budgetErrors.join('\n')}`)
  }

  const pin = loadPackPin()
  for (const g of grown) {
    const outFile = path.join(ROOT, 'public/packs', g.lang, `${g.cefr}.json`)
    assertPackWriteAllowed(outFile, g.cefr, { grow: true })
    writeFileSync(outFile, JSON.stringify(g.after) + '\n')
    pin[g.rel] = packPinEntry(g.after)
    console.log(
      `${g.rel}: wrote ${g.after.lemmas.length} lemmas (version ${g.after.version}, +${g.after.lemmas.length - g.before.lemmas.length} appended)`,
    )
  }
  writeFileSync(path.join(DATA, 'pack-pin.json'), JSON.stringify(pin, null, 2) + '\n')
  console.log('updated scripts/data/pack-pin.json — commit it together with the grown packs')
}

async function main() {
  const { dryRun, repairGloss, forceGloss, grow, levels, levelsExplicit, langs } = parseArgs(
    process.argv.slice(2),
  )
  await ensureDicts()

  if (grow) {
    await runGrow({ dryRun, levels, langs })
    return
  }

  await ensureSources()

  if (repairGloss) {
    if (dryRun) {
      console.log('dry-run: skip --repair-gloss writes')
      return
    }
    await repairGlossLanguage(langs)
    return
  }

  for (const lang of ['fr', 'it'] as const) {
    if (langs.includes(lang)) {
      await runFrequencyLang(lang, { dryRun, forceGloss, levels, levelsExplicit })
    }
  }
  const otherLangs = langs.filter((lang) => lang !== 'fr' && lang !== 'it')
  if (otherLangs.length === 0) return

  const newLevels: NewCefr[] = []
  for (const cefr of levels) {
    if (!isNewCefr(cefr)) {
      throw new Error(`--levels=${cefr} is only valid when expanding fr or it`)
    }
    newLevels.push(cefr)
  }

  const ptAll = otherLangs.includes('pt') ? parseFreqPt() : null
  const writeSet = new Set<string>(newLevels)

  const selections: Record<string, Record<NewCefr, string[]>> = {}
  for (const lang of otherLangs) {
    const frozen = loadFrozenFoldKeys(lang, writeSet)
    const candidates = sourceCandidates(lang, ptAll)
    const byBand: Record<NewCefr, string[]> = { b2: [], c1: [], c2: [] }
    for (const cefr of newLevels) byBand[cefr] = candidates[cefr]
    const assigned = assignExclusiveBands(lang, frozen, byBand, TARGET, GROW_DENY)
    selections[lang] = assigned

    for (const cefr of newLevels) {
      const sourceOk = candidates[cefr].length
      const n = assigned[cefr].length
      console.log(
        `${lang}/${cefr}: hangman-ok ${sourceOk} in-band → exclusive ${n} (frozen subtract ${frozen.size})`,
      )
      const floor = bandFloor(cefr)
      if (n < floor) {
        throw new Error(
          `${lang}/${cefr}: exclusive ${n} below floor ${floor} after frozen subtract (no other-band top-up)`,
        )
      }
    }
  }

  if (dryRun) {
    console.log('dry-run: skip gloss/synonym generation and pack writes')
    return
  }

  for (const lang of otherLangs) {
    const glossCache = loadGlossCache(lang)
    const synCache = loadSynonymCache(lang)
    const needGloss = new Set<string>()
    const needSyn = new Set<string>()
    for (const cefr of newLevels) {
      for (const w of selections[lang]![cefr]!) {
        if (lang !== 'en' && (forceGloss || glossRejected(lang, w, glossCache[w]))) {
          delete glossCache[w]
        }
        if (!hasRealGloss(lang, w, glossCache)) needGloss.add(w)
        if (cefr === 'c1' || cefr === 'c2') needSyn.add(w)
      }
    }
    await generateGlosses(lang, [...needGloss], glossCache)
    saveGlossCache(lang, glossCache)
    await generateSynonyms(lang, [...needSyn], synCache, DENY, (cache) =>
      saveSynonymCache(lang, cache), dictsReady() ? isWordOfLang : undefined,
    )
    saveSynonymCache(lang, synCache)

    for (const cefr of newLevels) {
      const selected = selections[lang]![cefr]!.filter((w) =>
        hasRealGloss(lang, w, glossCache),
      )
      const floor = bandFloor(cefr)
      if (selected.length < floor) {
        throw new Error(
          `${lang}/${cefr}: only ${selected.length} glossed lemmas after filters (floor ${floor}); no other-band top-up`,
        )
      }
      const sliced = selected.slice(0, TARGET)
      if (cefr === 'c1' || cefr === 'c2') {
        const withSyn = sliced.filter((w) => cleanSynonyms(lang, w, synCache[w]).length > 0).length
        const pct = sliced.length ? withSyn / sliced.length : 0
        if (pct < 0.8) {
          console.warn(
            `  ${lang}/${cefr}: synonym coverage ${(pct * 100).toFixed(0)}% < 80% (unique referents allowed; not failing the run)`,
          )
        }
      }
      const lemmas = buildLemmas(lang, cefr, sliced, glossCache, synCache)
      writePack(lang, cefr, lemmas)
    }
  }
}

await main()
