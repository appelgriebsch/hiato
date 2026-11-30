import { describe, expect, test } from 'bun:test'
import {
  agreeingPos,
  applyPosToPack,
  filterExemptByLang,
  parseExemptLine,
  parseJsonObject,
  parseScope,
  toPackPos,
} from './apply-lemma-pos'
import { POS_GATE_VERSION, posGateKey, type PosGateLog } from './lemma-pos'
import { PACK_CEFR_LEVELS, PACK_LANGS, type PackPos } from '../src/packs/schema'

describe('apply-lemma-pos --fill-exempt helpers (ADR 0055 amended, #339)', () => {
  test('toPackPos accepts PackPos codes and UPOS tags, rejects the rest', () => {
    expect(toPackPos('noun')).toBe('noun')
    expect(toPackPos(' VERB ')).toBe('verb')
    expect(toPackPos('ADJ')).toBe('adjective')
    expect(toPackPos('Adv')).toBe('adverb')
    expect(toPackPos('PRON')).toBeNull()
    expect(toPackPos('pronoun')).toBeNull()
    expect(toPackPos(42)).toBeNull()
    expect(toPackPos('')).toBeNull()
  })

  test('parseJsonObject extracts one JSON object from prose, null otherwise', () => {
    expect(parseJsonObject('{"CASA": "noun"}')).toEqual({ CASA: 'noun' })
    expect(parseJsonObject('Sure! {"CASA": "NOUN", "PATO": "NOUN"} — done')).toEqual({
      CASA: 'NOUN',
      PATO: 'NOUN',
    })
    expect(parseJsonObject('no json here')).toBeNull()
    expect(parseJsonObject('[1,2]')).toBeNull()
    expect(parseJsonObject('{broken')).toBeNull()
  })

  test('agreeingPos keeps only tag+verify agreements, keyed by nfcUpper word', () => {
    const proposed = new Map([
      ['CASA', 'noun' as const],
      ['PATO', 'noun' as const],
      ['VOAR', 'verb' as const],
    ])
    const verified = { CASA: 'NOUN', PATO: 'verb', OTHER: 'noun' }
    expect([...agreeingPos(proposed, verified).entries()]).toEqual([['CASA', 'noun']])
    expect(agreeingPos(proposed, null).size).toBe(0)
  })
})

describe('apply-lemma-pos --lang/--levels scope (#410)', () => {
  test('parseScope with no args covers all languages and bands', () => {
    expect(parseScope([])).toEqual({ langs: [...PACK_LANGS], levels: [...PACK_CEFR_LEVELS] })
  })

  test('parseScope selects the requested languages and levels', () => {
    expect(parseScope(['--lang=de', '--levels=a1'])).toEqual({ langs: ['de'], levels: ['a1'] })
    expect(parseScope(['--lang=fr,it', '--levels=a1,c2'])).toEqual({
      langs: ['fr', 'it'],
      levels: ['a1', 'c2'],
    })
    expect(() => parseScope(['--lang=xx'])).toThrow('invalid --lang=xx')
    expect(() => parseScope(['--levels=z9'])).toThrow('invalid --levels=z9')
  })

  test('parseExemptLine parses lang|WORD lines and skips comments, blanks, garbage', () => {
    expect(parseExemptLine('de|ALT\tno source')).toEqual({ lang: 'de', word: 'ALT' })
    expect(parseExemptLine('# header')).toBeNull()
    expect(parseExemptLine('   ')).toBeNull()
    expect(parseExemptLine('noPipeHere')).toBeNull()
    expect(parseExemptLine('xx|ALT\treason')).toBeNull()
  })

  test('filterExemptByLang keeps only exempt lines of the scoped languages', () => {
    const exempt = [
      { lang: 'de' as const, word: 'ALT' },
      { lang: 'fr' as const, word: 'VIEUX' },
      { lang: 'it' as const, word: 'ROSSO' },
    ]
    expect(filterExemptByLang(exempt, ['fr'])).toEqual([{ lang: 'fr', word: 'VIEUX' }])
    expect(filterExemptByLang(exempt, ['de', 'it'])).toEqual([
      { lang: 'de', word: 'ALT' },
      { lang: 'it', word: 'ROSSO' },
    ])
    expect(filterExemptByLang(exempt, [...PACK_LANGS])).toEqual(exempt)
  })

  test('applyPosToPack applies source pos, overrides win, gate-filled tags stay only while current', () => {
    const pack = {
      version: 7,
      lang: 'fr',
      cefr: 'a1',
      license: '',
      attribution: [],
      lemmas: [
        { word: 'MAISON', pos: 'adjective' }, // source says noun -> fixed
        { word: 'CHIEN' }, // source says noun -> set
        { word: 'BON', pos: 'noun' }, // override wins over the source map
        { word: 'VIEUX', pos: 'adjective' }, // no source; current passing gate entry -> kept
        { word: 'GRIS', pos: 'noun' }, // no source; rejected gate entry -> pos dropped
      ],
    }
    const words: Record<string, PackPos> = { MAISON: 'noun', CHIEN: 'noun', BON: 'adjective' }
    const overrides = new Map([['fr|BON', 'adverb' as PackPos]])
    const posGate: PosGateLog = {
      [posGateKey('fr', 'VIEUX')]: {
        value: 'adjective',
        source: 'mistral',
        verdict: 'pass',
        gate: POS_GATE_VERSION,
        at: '2026-01-01',
      },
      [posGateKey('fr', 'GRIS')]: {
        value: 'noun',
        source: 'mistral',
        verdict: 'reject',
        gate: POS_GATE_VERSION,
        at: '2026-01-01',
      },
    }
    const { pack: out, changed } = applyPosToPack(pack, words, overrides, posGate)
    expect(changed).toBe(4)
    expect(out.lemmas.map((l) => [l.word, l.pos])).toEqual([
      ['MAISON', 'noun'],
      ['CHIEN', 'noun'],
      ['BON', 'adverb'],
      ['VIEUX', 'adjective'],
      ['GRIS', undefined],
    ])
    // version untouched, input pack not mutated (pure)
    expect(out.version).toBe(7)
    expect(pack.lemmas[0]!.pos).toBe('adjective')
  })

  test('applyPosToPack reports zero changes when the pack already matches', () => {
    const pack = {
      version: 3,
      lang: 'de',
      cefr: 'b1',
      license: '',
      attribution: [],
      lemmas: [{ word: 'HAUS', pos: 'noun' }],
    }
    const { changed } = applyPosToPack(pack, { HAUS: 'noun' }, new Map(), {})
    expect(changed).toBe(0)
  })
})
