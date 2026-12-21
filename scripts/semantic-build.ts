#!/usr/bin/env bun
/**
 * Build Semantic artefacts (#415). Not a runtime dependency.
 *
 *   bun run scripts/semantic-build.ts --forms-only
 *   bun run scripts/semantic-build.ts --assemble --float-dir=/tmp/hiato-semantic-cache/e5 --model=intfloat/multilingual-e5-small --dims=128
 *
 * Forms come from the pinned wiktextract dumps (CC BY-SA 4.0).
 * Vectors are assembled from a float32 matrix written by scripts/semantic-embed.py.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createGunzip } from 'node:zlib'
import path from 'node:path'
import readline from 'node:readline'
import { PACK_CEFR_LEVELS, PACK_LANGS, type PackLang, type WordPack } from '../src/packs/schema'
import { loadDenylist, nfcUpper } from './lemma-denylist'
import { loadPackPin, packOrderHash, type PackPinFile } from './pack-pin'
import { SEMANTIC_NOTE, encodeSemanticBin, formsFile, semanticPin } from './semantic-bin'
import { buildFormsMap, encodeFront, formsDropLine, readTopLevelWord, type FormRow } from './semantic-forms'
import { l2NormalizeRows, meanTopKOverlap, pcaProject, quantizeGlobal } from './semantic-quant'

const ROOT = path.join(import.meta.dir, '..')
const PACKS = path.join(ROOT, 'public', 'packs')
const OUT = path.join(ROOT, 'public', 'semantic')
const WX = path.join(ROOT, 'scripts', 'data', 'wiktextract')

const WX_FILE: Record<PackLang, { file: string; langCode: string }> = {
  en: { file: 'en.jsonl.gz', langCode: 'en' },
  pt: { file: 'pt.jsonl.gz', langCode: 'pt' },
  de: { file: 'de.jsonl.gz', langCode: 'de' },
  es: { file: 'es.jsonl.gz', langCode: 'es' },
  fr: { file: 'fr.jsonl.gz', langCode: 'fr' },
  it: { file: 'it.jsonl.gz', langCode: 'it' },
}

type Lemma = { word: string; gloss: string; pos?: string; synonyms: string[] }

function loadLemmas(lang: PackLang): Lemma[] {
  const out: Lemma[] = []
  for (const cefr of PACK_CEFR_LEVELS) {
    const pack = JSON.parse(readFileSync(path.join(PACKS, lang, `${cefr}.json`), 'utf8')) as WordPack
    for (const lemma of pack.lemmas) {
      out.push({
        word: lemma.word,
        gloss: lemma.gloss ?? '',
        pos: lemma.pos,
        synonyms: lemma.synonyms ?? [],
      })
    }
  }
  return out
}

async function assertSha(lang: PackLang): Promise<void> {
  const meta = JSON.parse(readFileSync(path.join(WX, 'sha256.json'), 'utf8')) as Record<
    string,
    { sha256: string }
  >
  const file = path.join(WX, WX_FILE[lang].file)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Uint8Array)
  const got = hash.digest('hex')
  if (got !== meta[lang]?.sha256) {
    throw new Error(`${lang}: wiktextract sha256 ${got} != pinned ${meta[lang]?.sha256}`)
  }
}

async function extractForms(lang: PackLang, lemmas: readonly Lemma[]): Promise<Map<string, FormRow[]>> {
  const wanted = new Set(lemmas.map((l) => nfcUpper(l.word)))
  const wordRe = new RegExp(
    `"word":\\s*"(${lemmas.map((l) => l.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})"`,
    'i',
  )
  const { file, langCode } = WX_FILE[lang]
  const acc = new Map<string, FormRow[]>()
  const rl = readline.createInterface({
    input: createReadStream(path.join(WX, file)).pipe(createGunzip()),
    crlfDelay: Infinity,
  })
  let lines = 0
  let hits = 0
  for await (const line of rl) {
    lines += 1
    if (lines % 1_000_000 === 0) console.log(`  ${lang}: ${lines.toLocaleString()} lines`)
    if (!line.includes(`"lang_code": "${langCode}"`) && !line.includes(`"lang_code":"${langCode}"`)) continue
    if (!line.includes('"forms"')) continue
    if (!wordRe.test(line)) continue
    hits += 1
    let entry: object
    try {
      entry = JSON.parse(line) as object
    } catch {
      continue
    }
    const word = readTopLevelWord(entry)
    if (!word) continue
    const key = nfcUpper(word)
    if (!wanted.has(key)) continue
    const forms = (entry as { forms?: { form?: unknown; tags?: unknown }[] }).forms ?? []
    const rows = acc.get(key) ?? []
    for (const form of forms) {
      if (typeof form.form !== 'string') continue
      const tags = Array.isArray(form.tags) ? form.tags.filter((t): t is string => typeof t === 'string') : undefined
      rows.push({ form: form.form, tags })
    }
    acc.set(key, rows)
  }
  console.log(`  ${lang}: scanned ${lines.toLocaleString()} lines, ${hits} hits, ${acc.size} lemmas with a dump entry`)
  return acc
}

async function writeForms(lang: PackLang, pin: PackPinFile): Promise<void> {
  const lemmas = loadLemmas(lang)
  console.log(`${lang}: ${lemmas.length} pack lemmas`)
  const acc = await extractForms(lang, lemmas)
  const entries = [...acc.entries()].map(([word, forms]) => ({ word, forms }))
  const built = buildFormsMap(lang, lemmas, entries, loadDenylist())
  const fc = encodeFront(built.map)
  const pinHex = semanticPin(pin, lang)
  const file = formsFile(lang, pinHex, lemmas.length, fc)
  mkdirSync(OUT, { recursive: true })
  const json = JSON.stringify(file)
  writeFileSync(path.join(OUT, `${lang}.forms.json`), json)
  const covered = built.lemmasWithForm / lemmas.length
  console.log(
    `${lang}: ${formsDropLine(built)} coverage=${(covered * 100).toFixed(1)}% bytes=${json.length} ${(json.length / 1024).toFixed(1)}KB`,
  )
}

/** Fail the assemble when the int8 rank drifts or the scale is empty. */
export function assertAssembleGate(lang: string, overlap: number, scale: number): void {
  if (!(overlap >= 0.8) || !(scale > 0)) {
    throw new Error(`${lang}: assemble gate overlap ${overlap} scale ${scale}`)
  }
}

/** The CLI model string has to be the model that wrote lang.json. */
export function assertAssembleModel(lang: string, fromFile: string | undefined, cli: string): void {
  if (fromFile !== cli) {
    throw new Error(`${lang}: lang.json model ${fromFile ?? ''} != --model ${cli}`)
  }
}

async function assemble(floatDir: string, model: string, dims: number, licence: string): Promise<void> {
  const pin = loadPackPin()
  mkdirSync(OUT, { recursive: true })
  for (const lang of selectedLangs()) {
    const lemmas = loadLemmas(lang)
    const meta = JSON.parse(readFileSync(path.join(floatDir, `${lang}.json`), 'utf8')) as {
      dim: number
      model?: string
    }
    assertAssembleModel(lang, meta.model, model)
    const raw = readFileSync(path.join(floatDir, `${lang}.f32`))
    const srcDim = meta.dim
    if (raw.byteLength !== lemmas.length * srcDim * 4) {
      throw new Error(`${lang}: float bytes ${raw.byteLength} != ${lemmas.length} * ${srcDim} * 4`)
    }
    const src = new Float64Array(lemmas.length * srcDim)
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    for (let i = 0; i < src.length; i++) src[i] = view.getFloat32(i * 4, true)
    const projected = srcDim > dims ? pcaProject(src, lemmas.length, srcDim, dims) : src
    const d = srcDim > dims ? dims : srcDim
    l2NormalizeRows(projected, lemmas.length, d)
    const quant = quantizeGlobal(projected, lemmas.length, d)
    const queries = sampleIndexes(lemmas.length, 200, 415)
    const overlap = meanTopKOverlap(projected, quant, queries, 10)
    assertAssembleGate(lang, overlap, quant.scale)
    const header = {
      version: 1 as const,
      lang,
      dims: d,
      scale: quant.scale,
      model,
      licence,
      note: SEMANTIC_NOTE,
      pin: semanticPin(pin, lang),
      words: lemmas.map((l) => l.word),
    }
    const bin = encodeSemanticBin(header, quant.data)
    writeFileSync(path.join(OUT, `${lang}.bin`), bin)
    console.log(
      `${lang}: dims=${d} scale=${quant.scale.toFixed(5)} top10=${(overlap * 100).toFixed(1)}% bytes=${bin.length} order=${packOrderHash(header.words).slice(0, 12)}`,
    )
  }
}

function sampleIndexes(n: number, k: number, seed: number): number[] {
  const idx = Array.from({ length: n }, (_, i) => i)
  let s = seed >>> 0
  for (let i = idx.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    const j = s % (i + 1)
    const tmp = idx[i]!
    idx[i] = idx[j]!
    idx[j] = tmp
  }
  return idx.slice(0, Math.min(k, n))
}

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : undefined
}

function selectedLangs(): PackLang[] {
  const raw = arg('lang')
  if (!raw) return [...PACK_LANGS]
  const langs = raw.split(',').map((s) => s.trim()) as PackLang[]
  for (const lang of langs) {
    if (!PACK_LANGS.includes(lang)) throw new Error(`bad --lang=${lang}`)
  }
  return langs
}

if (import.meta.main) {
  const formsOnly = process.argv.includes('--forms-only')
  const doAssemble = process.argv.includes('--assemble')
  const skipSha = process.argv.includes('--skip-sha')

  if (!formsOnly && !doAssemble) {
    console.error('pass --forms-only and/or --assemble --float-dir=... --model=... [--dims=128]')
    process.exit(1)
  }

  if (formsOnly) {
    const pin = loadPackPin()
    for (const lang of selectedLangs()) {
      if (!skipSha) {
        console.log(`${lang}: verifying wiktextract sha256`)
        await assertSha(lang)
      }
      await writeForms(lang, pin)
    }
  }

  if (doAssemble) {
    const floatDir = arg('float-dir')
    const model = arg('model')
    if (!floatDir || !model) throw new Error('--assemble needs --float-dir and --model')
    if (!existsSync(floatDir)) throw new Error(`missing ${floatDir}`)
    const dims = Number(arg('dims') ?? '128')
    const licence = arg('licence') ?? 'MIT'
    await assemble(floatDir, model, dims, licence)
  }
}
