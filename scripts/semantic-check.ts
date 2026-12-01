/**
 * packs:check gate for Semantic artefacts (#415).
 * The word list and the forms map must follow the Pack lemmas in slot order.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { foldKey } from './pack-select'
import { decodeSemanticBin, type FormsFile } from './semantic-bin'
import { decodeFront, foldedExactDeny, formsKeyDenied } from './semantic-forms'
import { PACK_LANGS, type PackLang } from '../src/packs/schema'

export const SEMANTIC_VECTOR_MAX_BYTES = 1024 * 1024
export const SEMANTIC_FORMS_MAX_BYTES = 512 * 1024

export type SemanticLemma = { word: string }

export function checkSemanticLang(opts: {
  lang: PackLang
  lemmas: readonly SemanticLemma[]
  pin: string
  binPath: string
  formsPath: string
  denylist?: Set<string>
}): string[] {
  const errors: string[] = []
  const { lang, lemmas, pin, binPath, formsPath } = opts
  if (!existsSync(binPath)) {
    errors.push(`${lang}: missing ${binPath}`)
    return errors
  }
  if (!existsSync(formsPath)) {
    errors.push(`${lang}: missing ${formsPath}`)
    return errors
  }
  let decoded: ReturnType<typeof decodeSemanticBin>
  try {
    decoded = decodeSemanticBin(new Uint8Array(readFileSync(binPath)))
  } catch (e) {
    errors.push(`${lang}: ${binPath}: ${e instanceof Error ? e.message : e}`)
    return errors
  }
  const { header, data } = decoded
  if (header.version !== 1) errors.push(`${lang}: bin version ${header.version}`)
  if (header.lang !== lang) errors.push(`${lang}: bin lang ${header.lang}`)
  if (header.pin !== pin) errors.push(`${lang}: bin pin does not match pack-pin.json`)
  if (header.note !== 'computed at build time') errors.push(`${lang}: bin note must say computed at build time`)
  if (!header.licence.includes('MIT')) errors.push(`${lang}: bin licence must name MIT`)
  if (header.words.length !== lemmas.length) {
    errors.push(`${lang}: bin has ${header.words.length} words, packs have ${lemmas.length}`)
  }
  const folds = new Set<string>()
  const limit = Math.min(header.words.length, lemmas.length)
  for (let i = 0; i < limit; i++) {
    if (header.words[i] !== lemmas[i]!.word) {
      errors.push(`${lang}: bin word ${i} is ${header.words[i]}, pack lemma is ${lemmas[i]!.word}`)
      break
    }
    const fold = foldKey(lang, lemmas[i]!.word)
    if (folds.has(fold)) errors.push(`${lang}: fold key ${fold} is not unique`)
    folds.add(fold)
  }
  if (data.length !== header.words.length * header.dims) {
    errors.push(`${lang}: matrix length does not match count * dims`)
  }

  let forms: FormsFile
  try {
    forms = JSON.parse(readFileSync(formsPath, 'utf8')) as FormsFile
  } catch (e) {
    errors.push(`${lang}: ${formsPath}: ${e instanceof Error ? e.message : e}`)
    return errors
  }
  if (forms.v !== 1) errors.push(`${lang}: forms version ${forms.v}`)
  if (forms.lang !== lang) errors.push(`${lang}: forms lang ${forms.lang}`)
  if (forms.pin !== pin) errors.push(`${lang}: forms pin does not match pack-pin.json`)
  if (forms.lemmas !== lemmas.length) {
    errors.push(`${lang}: forms lemma count ${forms.lemmas} != ${lemmas.length}`)
  }
  if (forms.licence !== 'CC-BY-SA-4.0') errors.push(`${lang}: forms licence must be CC-BY-SA-4.0`)
  let map: Map<string, number[]>
  try {
    map = decodeFront(forms.fc)
  } catch (e) {
    errors.push(`${lang}: forms body: ${e instanceof Error ? e.message : e}`)
    return errors
  }
  const deniedFolds = foldedExactDeny(lang, opts.denylist)
  for (const [key, idxs] of map) {
    let surface = key
    while (surface.endsWith('!')) surface = surface.slice(0, -1)
    const folded = foldKey(lang, surface)
    if (folded !== key) errors.push(`${lang}: forms key is not in fold form`)
    if (folds.has(folded)) errors.push(`${lang}: forms key ${folded} fold-equals a Pack lemma`)
    if (formsKeyDenied(lang, folded, opts.denylist, deniedFolds)) {
      errors.push(`${lang}: forms key is denylisted`)
    }
    for (const idx of idxs) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= lemmas.length) {
        errors.push(`${lang}: forms index ${idx} out of range`)
        break
      }
    }
  }
  return errors
}

export function semanticPaths(root: string, lang: PackLang): { binPath: string; formsPath: string } {
  return {
    binPath: path.join(root, `${lang}.bin`),
    formsPath: path.join(root, `${lang}.forms.json`),
  }
}

export function semanticSizeReport(root: string): string[] {
  const lines: string[] = []
  for (const lang of PACK_LANGS) {
    const { binPath, formsPath } = semanticPaths(root, lang)
    if (!existsSync(binPath) || !existsSync(formsPath)) continue
    const bin = statSync(binPath).size
    const forms = statSync(formsPath).size
    const binFlag = bin > SEMANTIC_VECTOR_MAX_BYTES ? ' OVER' : ''
    const formsFlag = forms > SEMANTIC_FORMS_MAX_BYTES ? ' OVER' : ''
    lines.push(
      `${lang}: vectors ${(bin / 1024).toFixed(1)} KB${binFlag}, forms ${(forms / 1024).toFixed(1)} KB raw${formsFlag}`,
    )
  }
  return lines
}

export function checkSemanticDir(opts: {
  root: string
  lemmasByLang: ReadonlyMap<PackLang, readonly SemanticLemma[]>
  pinByLang: ReadonlyMap<PackLang, string>
  denylist?: Set<string>
}): string[] {
  const errors: string[] = []
  for (const lang of PACK_LANGS) {
    const lemmas = opts.lemmasByLang.get(lang) ?? []
    const pin = opts.pinByLang.get(lang)
    if (!pin) {
      errors.push(`${lang}: missing semantic pin`)
      continue
    }
    const paths = semanticPaths(opts.root, lang)
    errors.push(
      ...checkSemanticLang({
        lang,
        lemmas,
        pin,
        denylist: opts.denylist,
        ...paths,
      }),
    )
  }
  return errors
}
