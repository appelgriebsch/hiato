#!/usr/bin/env bun
/**
 * Build scripts/data/lemma-pos.json + pos-exempt.txt from the licensed pack
 * sources (ADR 0055 / #315). Sources are downloaded on demand into scripts/data
 * (gitignored); the generated map is committed so packs:check stays offline.
 *
 *   bun run scripts/build-lemma-pos.ts
 *   bun run scripts/build-lemma-pos.ts --lang=de --levels=a1   # scoped merge (#410):
 *     only the selected packs are re-read; entries for all other packs are kept
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { nfcUpper } from './lemma-denylist'
import {
  PACK_LANGS,
  PACK_CEFR_LEVELS,
  isPackCefr,
  isPackLang,
  type PackCefr,
  type PackLang,
  type PackPos,
} from '../src/packs/schema'
import {
  CEFRJ_CSV_PATH,
  DATA_DIR,
  LEMMA_POS_PATH,
  OCTANOVE_CSV_PATH,
  POS_EXEMPT_PATH,
  WORDHOARD_DB_PATH,
  isCurrentPosPass,
  loadPosGateLog,
  posGateKey,
  posSourceInfo,
  type LemmaPosMap,
} from './lemma-pos'

const ROOT = path.join(import.meta.dir, '..')
const PACKS = path.join(ROOT, 'public', 'packs')

const CEFRJ_CSV_URL =
  'https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/cefrj-vocabulary-profile-1.5.csv'
const OCTANOVE_CSV_URL =
  'https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/master/octanove-vocabulary-profile-c1c2-1.0.csv'
const WORDHOARD_GZ_URL =
  'https://github.com/natema/wordhoard/releases/download/v0.1.0/wordhoard.db.gz'
const WORDHOARD_GZ_PATH = path.join(DATA_DIR, 'wordhoard-v0.1.0.db.gz')

async function download(url: string, dest: string, binary = false): Promise<void> {
  if (existsSync(dest)) return
  console.log(`Downloading ${url} …`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to download ${url}: ${res.status}`)
  mkdirSync(path.dirname(dest), { recursive: true })
  if (binary) await Bun.write(dest, await res.arrayBuffer())
  else await Bun.write(dest, await res.text())
}

async function ensureSources(): Promise<void> {
  mkdirSync(DATA_DIR, { recursive: true })
  await download(CEFRJ_CSV_URL, CEFRJ_CSV_PATH)
  await download(OCTANOVE_CSV_URL, OCTANOVE_CSV_PATH)
  await download(WORDHOARD_GZ_URL, WORDHOARD_GZ_PATH, true)
  if (!existsSync(WORDHOARD_DB_PATH)) {
    console.log('Decompressing wordhoard v0.1.0 db…')
    writeFileSync(WORDHOARD_DB_PATH, gunzipSync(readFileSync(WORDHOARD_GZ_PATH)))
  }
}

/**
 * Optional --lang=de --levels=a1 scope (#410): only the selected packs are
 * re-read. A scoped run MERGES into the committed map/exempt files (entries for
 * unscoped languages and words are preserved); an unscoped run rebuilds both
 * files from scratch exactly as before.
 */
export function parseScope(
  argv: readonly string[] = process.argv.slice(2),
): { langs: PackLang[]; levels: PackCefr[]; scoped: boolean } {
  const langs: PackLang[] = []
  const levels: PackCefr[] = []
  for (const a of argv) {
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
    scoped: langs.length > 0 || levels.length > 0,
  }
}

export const EXEMPT_HEADER =
  '# lang|WORD\treason — shipped lemmas with no licensed pos source (ADR 0055 / #315).'

/**
 * Pure scoped merge for pos-exempt.txt (#410): the freshly computed lines plus
 * the committed lines of every word this run did NOT recompute (`scopedWords`
 * maps lang → words seen in the scoped packs). The header survives exactly
 * once and the result is deduped and sorted. An unscoped run passes
 * `prevLines = []` and rebuilds the file from scratch.
 */
export function mergeExemptLines(
  prevLines: readonly string[],
  freshLines: readonly string[],
  scopedWords: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const kept = prevLines.filter((line) => {
    const t = line.trim()
    if (!t) return false
    if (t.startsWith('#')) return true
    const key = t.split('\t')[0]!.trim()
    const [lang, word] = key.split('|')
    return !(scopedWords.has(lang ?? '') && scopedWords.get(lang!)!.has(word ?? ''))
  })
  const all = [...freshLines, ...kept]
  if (!all.some((l) => l.startsWith('#'))) all.unshift(EXEMPT_HEADER)
  // Dedupe: a scoped merge appends the committed lines (header included) to the
  // freshly computed ones; the header must survive exactly once, first ('#' < 'p').
  const uniq = [...new Set(all.filter((l) => l.trim()))]
  uniq.sort((a, b) => a.localeCompare(b))
  return uniq
}

function main() {
  const { langs, levels, scoped } = parseScope()
  const prevMap: LemmaPosMap =
    scoped && existsSync(LEMMA_POS_PATH)
      ? (JSON.parse(readFileSync(LEMMA_POS_PATH, 'utf8')) as LemmaPosMap)
      : {}
  const prevExemptLines =
    scoped && existsSync(POS_EXEMPT_PATH) ? readFileSync(POS_EXEMPT_PATH, 'utf8').split('\n') : []
  // Scoped runs merge into the committed map; unscoped runs rebuild it fully.
  const map: LemmaPosMap = scoped ? { ...prevMap } : {}
  const exemptLines: string[] = [EXEMPT_HEADER]
  const perLang: Record<string, { pos: number; exempt: number; total: number }> = {}
  // #339/#362: a lemma filled by the gated Mistral fallback has a current
  // passing pos gate entry — it is not exempt, so filled lemmas leave this list.
  const posGate = loadPosGateLog()
  // lang -> words seen in the scoped packs, so a scoped run only replaces the
  // exempt lines of the words it actually recomputed.
  const scopedWords = new Map<string, Set<string>>()

  for (const lang of langs) {
    map[lang] = scoped ? { ...(prevMap[lang] ?? {}) } : {}
    scopedWords.set(lang, new Set())
    perLang[lang] = { pos: 0, exempt: 0, total: 0 }
    for (const cefr of levels) {
      const file = path.join(PACKS, lang, `${cefr}.json`)
      if (!existsSync(file)) continue
      const pack = JSON.parse(readFileSync(file, 'utf8')) as { lemmas: { word: string }[] }
      for (const L of pack.lemmas) {
        const word = nfcUpper(L.word)
        scopedWords.get(lang)!.add(word)
        perLang[lang]!.total += 1
        const info = posSourceInfo(lang as PackLang, cefr, L.word)
        if (info.pos) {
          map[lang]![word] = info.pos as PackPos
          perLang[lang]!.pos += 1
        } else if (isCurrentPosPass(posGate[posGateKey(lang, word)])) {
          perLang[lang]!.pos += 1
          if (scoped) delete map[lang]![word]
        } else {
          exemptLines.push(`${lang}|${word}\t${info.reason}`)
          perLang[lang]!.exempt += 1
          if (scoped) delete map[lang]![word]
        }
      }
    }
    // Stable key order keeps the committed diff small.
    map[lang] = Object.fromEntries(Object.entries(map[lang]!).sort(([a], [b]) => a.localeCompare(b)))
  }

  writeFileSync(LEMMA_POS_PATH, JSON.stringify(map, null, 2) + '\n')
  // Scoped runs keep the committed exempt lines of everything they did not
  // recompute; unscoped runs pass no previous lines and rebuild from scratch.
  const mergedExempt = mergeExemptLines(scoped ? prevExemptLines : [], exemptLines, scopedWords)
  writeFileSync(POS_EXEMPT_PATH, mergedExempt.join('\n') + '\n')

  for (const lang of langs) {
    const s = perLang[lang]!
    console.log(
      `${lang}: ${s.pos}/${s.total} lemmas with pos (${((100 * s.pos) / Math.max(1, s.total)).toFixed(1)}%), ${s.exempt} exempt`,
    )
  }
  console.log(`wrote ${LEMMA_POS_PATH} and ${POS_EXEMPT_PATH}${scoped ? ' (scoped merge)' : ''}`)
}

if (import.meta.main) {
  await ensureSources()
  main()
}
