#!/usr/bin/env bun
/**
 * Print Semantic spike stats from the shipped files (#415). Not used by CI.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PACK_CEFR_LEVELS, PACK_LANGS, type PackLang, type WordPack } from '../src/packs/schema'
import { foldKey } from './pack-select'
import { decodeSemanticBin } from './semantic-bin'
import { decodeFront } from './semantic-forms'
import { argsortDesc, int8Dot } from './semantic-quant'

const ROOT = path.join(import.meta.dir, '..')
const ANTONYMS: Record<PackLang, [string, string][]> = {
  en: [
    ['HOT', 'COLD'],
    ['BIG', 'SMALL'],
    ['GOOD', 'BAD'],
    ['OPEN', 'CLOSE'],
    ['HAPPY', 'SAD'],
    ['BEGIN', 'END'],
  ],
  de: [
    ['LIEBE', 'HASS'],
    ['ANFANG', 'ENDE'],
    ['HEISS', 'KALT'],
    ['GROSS', 'KLEIN'],
    ['GUT', 'BÖSE'],
    ['TAG', 'NACHT'],
  ],
  es: [
    ['AMOR', 'ODIO'],
    ['CALIENTE', 'FRÍO'],
    ['GRANDE', 'PEQUEÑO'],
    ['BUENO', 'MALO'],
    ['DÍA', 'NOCHE'],
  ],
  fr: [
    ['AMOUR', 'HAINE'],
    ['CHAUD', 'FROID'],
    ['GRAND', 'PETIT'],
    ['BON', 'MAUVAIS'],
    ['JOUR', 'NUIT'],
  ],
  it: [
    ['AMORE', 'ODIO'],
    ['CALDO', 'FREDDO'],
    ['GRANDE', 'PICCOLO'],
    ['BUONO', 'CATTIVO'],
    ['GIORNO', 'NOTTE'],
  ],
  pt: [
    ['AMOR', 'ÓDIO'],
    ['QUENTE', 'FRIO'],
    ['GRANDE', 'PEQUENO'],
    ['BOM', 'MAU'],
    ['DIA', 'NOITE'],
  ],
}

for (const lang of PACK_LANGS) {
  const lemmas: { word: string; synonyms: string[]; cefr: string; pos?: string }[] = []
  for (const cefr of PACK_CEFR_LEVELS) {
    const pack = JSON.parse(
      readFileSync(path.join(ROOT, 'public', 'packs', lang, `${cefr}.json`), 'utf8'),
    ) as WordPack
    for (const lemma of pack.lemmas) {
      lemmas.push({ word: lemma.word, synonyms: lemma.synonyms ?? [], cefr, pos: lemma.pos })
    }
  }
  const bin = decodeSemanticBin(readFileSync(path.join(ROOT, 'public', 'semantic', `${lang}.bin`)))
  const forms = JSON.parse(
    readFileSync(path.join(ROOT, 'public', 'semantic', `${lang}.forms.json`), 'utf8'),
  ) as { fc: string }
  const map = decodeFront(forms.fc)
  const foldIndex = new Map(lemmas.map((lemma, i) => [foldKey(lang, lemma.word), i]))
  let chips = 0
  let chipLemmas = 0
  let chipHot = 0
  let chipWarm = 0
  let resolved = 0
  for (let i = 0; i < lemmas.length; i++) {
    const scores = new Float64Array(lemmas.length)
    for (let row = 0; row < lemmas.length; row++) scores[row] = int8Dot(bin.data, bin.header.dims, i, row)
    const order = argsortDesc(scores)
    const rankOf = new Map(order.map((idx, place) => [idx, place + 1]))
    for (const chip of lemmas[i]!.synonyms) {
      chips += 1
      const key = foldKey(lang, chip)
      const idx = foldIndex.get(key)
      if (idx !== undefined) {
        chipLemmas += 1
        const rank = rankOf.get(idx) ?? lemmas.length
        if (rank <= 10) chipHot += 1
        else if (rank <= 100) chipWarm += 1
      }
      if (idx !== undefined || map.has(key)) resolved += 1
    }
  }
  const antonyms = ANTONYMS[lang].map(([a, b]) => {
    const ia = foldIndex.get(foldKey(lang, a))
    const ib = foldIndex.get(foldKey(lang, b))
    if (ia === undefined || ib === undefined) return `${a}/${b} absent`
    const scores = new Float64Array(lemmas.length)
    for (let row = 0; row < lemmas.length; row++) scores[row] = int8Dot(bin.data, bin.header.dims, ia, row)
    const order = argsortDesc(scores)
    const rank = order.indexOf(ib) + 1
    return `${a}→${b} #${rank}`
  })
  console.log(
    `${lang}: chips=${chips} packChip=${chipLemmas} hot=${chipHot} (${((100 * chipHot) / Math.max(chipLemmas, 1)).toFixed(1)}%) warmOrHot=${(((chipHot + chipWarm) / Math.max(chipLemmas, 1)) * 100).toFixed(1)}% chipOrForm=${((100 * resolved) / Math.max(chips, 1)).toFixed(1)}% | ${antonyms.join(', ')}`,
  )
}
