import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseExactDenylist } from './lemma-denylist'
import { encodeSemanticBin, formsFile, type SemanticHeader } from './semantic-bin'
import { checkSemanticLang } from './semantic-check'
import { encodeFront } from './semantic-forms'

const PIN = 'ab'.repeat(32)

function writePair(lang: 'de' | 'fr', words: string[], forms: Map<string, number[]>): string {
  const dir = mkdtempSync(path.join('/tmp', 'hiato-sem-'))
  const header: SemanticHeader = {
    version: 1,
    lang,
    dims: 1,
    scale: 0.1,
    model: 'intfloat/multilingual-e5-small',
    licence: 'MIT',
    note: 'computed at build time',
    pin: PIN,
    words,
  }
  writeFileSync(path.join(dir, `${lang}.bin`), encodeSemanticBin(header, Int8Array.from({ length: words.length }, () => 1)))
  const file = formsFile(lang, PIN, words.length, encodeFront(forms))
  writeFileSync(path.join(dir, `${lang}.forms.json`), JSON.stringify(file))
  return dir
}

describe('forms gate (#415)', () => {
  test('an unfolded STRAßE key fails against lemma STRASSE', () => {
    const dir = writePair('de', ['STRASSE'], new Map([['STRAßE', [0]]]))
    const errors = checkSemanticLang({
      lang: 'de',
      lemmas: [{ word: 'STRASSE' }],
      pin: PIN,
      binPath: path.join(dir, 'de.bin'),
      formsPath: path.join(dir, 'de.forms.json'),
    })
    rmSync(dir, { recursive: true })
    expect(errors.some((e) => e.includes('fold-equals a Pack lemma'))).toBe(true)
    expect(errors.some((e) => e.includes('not in fold form'))).toBe(true)
  })

  test('BLUT! and a folded FR exact entry are denylisted without echoing the stem', () => {
    const deDir = writePair('de', ['BLUTEN'], new Map([['BLUT!', [0]]]))
    const deErrors = checkSemanticLang({
      lang: 'de',
      lemmas: [{ word: 'BLUTEN' }],
      pin: PIN,
      binPath: path.join(deDir, 'de.bin'),
      formsPath: path.join(deDir, 'de.forms.json'),
      denylist: parseExactDenylist('# category: violence\nBLUT\n'),
    })
    rmSync(deDir, { recursive: true })
    expect(deErrors.some((e) => e.includes('denylisted'))).toBe(true)
    expect(deErrors.join('\n').includes('BLUT')).toBe(false)

    const frDir = writePair('fr', ['AUTRE'], new Map([['NÉGRE', [0]]]))
    const frErrors = checkSemanticLang({
      lang: 'fr',
      lemmas: [{ word: 'AUTRE' }],
      pin: PIN,
      binPath: path.join(frDir, 'fr.bin'),
      formsPath: path.join(frDir, 'fr.forms.json'),
      denylist: parseExactDenylist('# category: slur\nfr NÈGRE\n'),
    })
    rmSync(frDir, { recursive: true })
    expect(frErrors.some((e) => e.includes('denylisted'))).toBe(true)
    expect(frErrors.join('\n').includes('NÉGRE')).toBe(false)
    expect(frErrors.join('\n').includes('NÈGRE')).toBe(false)
  })
})
