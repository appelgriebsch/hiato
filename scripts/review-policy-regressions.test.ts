import { describe, expect, test } from 'bun:test'
import type { PackLemma, WordPack } from '../src/packs/schema'
import { GATE_VERSION } from './example-gate'
import { reuseCachedPass, sentenceAllowed } from './example-sentences'
import { isDeniedLemma, loadDenylist } from './lemma-denylist'
import { onNameList } from './lemma-names'
import { checkExampleGate, validatePack } from './packs-check-lib'

function pack(lemma: PackLemma): WordPack {
  return {
    version: 2,
    lang: 'fr',
    cefr: 'c2',
    license: 'CC0-1.0 (curated)',
    attribution: ['Hiato test pack'],
    lemmas: [lemma],
  }
}

describe('review person-name policy regressions', () => {
  test('matches accented spellings against unaccented name-list entries', () => {
    expect(onNameList('BÉNÉDICT')).toBe(true)
    expect(onNameList('BENOÎT')).toBe(true)
    expect(onNameList('IVANHOÉ')).toBe(true)
    expect(onNameList('Moisés')).toBe(true)
  })

  test('rejects listed person names at the start and middle of examples', () => {
    expect(sentenceAllowed('The house is big.', 'en', 'HOUSE')).toBe(true)
    expect(sentenceAllowed('Luis XVI fue decapitado.', 'es', 'DECAPITADO')).toBe(false)
    expect(sentenceAllowed('As questões levavam a Moisés.', 'pt', 'LEVAVAM')).toBe(false)
  })

  test('does not reuse a cached pass that violates current sentence rules', () => {
    const entry = {
      verdict: 'pass',
      gate: GATE_VERSION,
      sentence: 'Luis XVI fue decapitado.',
    }
    expect(reuseCachedPass(entry, 'es', 'DECAPITADO')).toBe(false)
  })

  test('rejects a listed person name in synonym chips', () => {
    expect(() =>
      validatePack(pack({ word: 'ORDRE', gloss: 'ensemble des règles', synonyms: ['BENOÎT'] }), 'fr/c2.json'),
    ).toThrow(/person-name list/)
  })

  test('rejects a listed person name in family chips', () => {
    expect(() =>
      validatePack(pack({ word: 'ORDRE', gloss: 'ensemble des règles', family: ['Benoît'] }), 'fr/c2.json'),
    ).toThrow(/person-name list/)
  })

  test('rechecks the complete current rules for gated examples', () => {
    const p = pack({ word: 'DÉCAPITÉ', gloss: 'privé de sa tête' })
    p.lang = 'es'
    p.cefr = 'c1'
    p.lemmas[0]!.word = 'DECAPITADO'
    p.lemmas[0]!.example = 'Luis XVI fue decapitado.'
    const errors = checkExampleGate('es/c1.json', p, {
      'es/c1.json|DECAPITADO': {
        sentence: 'Luis XVI fue decapitado.',
        source: 'fixture',
        verdict: 'pass',
        level: 'C1',
        at: '2026-01-01T00:00:00.000Z',
        gate: GATE_VERSION,
      },
    })
    expect(errors.some((error) => error.includes('person name'))).toBe(true)
  })
})

describe('review violence policy regressions', () => {
  test('denies the reviewed violent lemmas in their pack languages', () => {
    const denied = loadDenylist()
    expect(isDeniedLemma('VIOL', denied, 'fr')).toBe(true)
    expect(isDeniedLemma('TORPEDO', denied, 'de')).toBe(true)
    expect(isDeniedLemma('DECAPITADO', denied, 'es')).toBe(true)
    expect(isDeniedLemma('SAMURAI', denied, 'fr')).toBe(true)
    expect(isDeniedLemma('RÉSERVISTE', denied, 'fr')).toBe(true)
    expect(isDeniedLemma('BOOMERANG', denied, 'fr')).toBe(true)
  })

  test('denies every violent lemma confirmed by the full pack audit', () => {
    const words = [
      ['SOLDAT', 'de'],
      ['ARMEE', 'de'],
      ['VERLETZEN', 'de'],
      ['ANGREIFEN', 'de'],
      ['SCHÜSSE', 'de'],
      ['STERBEN', 'de'],
      ['KÄMPFE', 'de'],
      ['WUNDE', 'de'],
      ['MILITÄR', 'de'],
      ['BEWAFFNET', 'de'],
      ['WUNDEN', 'de'],
      ['KRIEG', 'de'],
      ['KAMPF', 'de'],
      ['SCHIEßEN', 'de'],
      ['KÄMPFEN', 'de'],
      ['REVOLVER', 'de'],
      ['FIGHT', 'en'],
      ['WAR', 'en'],
      ['ARMED', 'en'],
      ['ATTACK', 'en'],
      ['FIGHTER', 'en'],
      ['INJURE', 'en'],
      ['MILITARY', 'en'],
      ['SHOOT', 'en'],
      ['SHOT', 'en'],
      ['ARMY', 'en'],
      ['BATTLE', 'en'],
      ['INJURY', 'en'],
      ['FIGHTING', 'en'],
      ['INJURED', 'en'],
      ['GUERRA', 'es'],
      ['ATAQUE', 'es'],
      ['SOLDADO', 'es'],
      ['DISPARAR', 'es'],
      ['LUCHAR', 'es'],
      ['ATACAR', 'es'],
      ['EJÉRCITO', 'es'],
      ['BATALLA', 'es'],
      ['DISPARO', 'es'],
      ['TIRO', 'es'],
      ['LUCHA', 'es'],
      ['HERIDO', 'es'],
      ['HERIDA', 'es'],
      ['ATACADO', 'es'],
      ['COMBATE', 'es'],
      ['ARMADO', 'es'],
      ['MILITAR', 'es'],
      ['ARMADA', 'es'],
      ['TUER', 'fr'],
      ['MORT', 'fr'],
      ['MOURIR', 'fr'],
      ['SANG', 'fr'],
      ['GUERRE', 'fr'],
      ['TIRER', 'fr'],
      ['ARME', 'fr'],
      ['ATTAQUE', 'fr'],
      ['SOLDAT', 'fr'],
      ['MILITAIRE', 'fr'],
      ['COMBAT', 'fr'],
      ['ATTAQUER', 'fr'],
      ['BLESSURE', 'fr'],
      ['LUTTER', 'fr'],
      ['BLESSÉ', 'fr'],
      ['TIR', 'fr'],
      ['BATAILLE', 'fr'],
      ['REVOLVER', 'fr'],
      ['MORIRE', 'it'],
      ['UCCIDERE', 'it'],
      ['SPARARE', 'it'],
      ['GUERRA', 'it'],
      ['FERITO', 'it'],
      ['SOLDATO', 'it'],
      ['ATTACCO', 'it'],
      ['ATTACCARE', 'it'],
      ['BATTAGLIA', 'it'],
      ['TIRO', 'it'],
      ['MILITARE', 'it'],
      ['LOTTARE', 'it'],
      ['LOTTA', 'it'],
      ['FERITA', 'it'],
      ['SPARO', 'it'],
      ['GUERRA', 'pt'],
      ['LUTAR', 'pt'],
      ['ATAQUE', 'pt'],
      ['EXÉRCITO', 'pt'],
      ['TIRO', 'pt'],
      ['COMBATE', 'pt'],
      ['ATACAR', 'pt'],
      ['MILITAR', 'pt'],
      ['FERIDO', 'pt'],
      ['SOLDADOS', 'pt'],
      ['BATALHA', 'pt'],
      ['SOLDADO', 'pt'],
      ['DISPARAR', 'pt'],
      ['TIROS', 'pt'],
      ['ARMADO', 'pt'],
      ['ATAQUES', 'pt'],
      ['MILITARES', 'pt'],
      ['ARMADOS', 'pt'],
      ['LUTAS', 'pt'],
      ['ATACADO', 'pt'],
      ['ARMADA', 'pt'],
      ['GUERRAS', 'pt'],
      ['ATIRE', 'pt'],
      ['BATALHAS', 'pt'],
      ['DISPARE', 'pt'],
      ['ARMES', 'pt'],
      ['MACHUCAR', 'pt'],
    ] as const
    const denied = loadDenylist()
    const missed = words.filter(([word, lang]) => !isDeniedLemma(word, denied, lang))
    expect(missed.map(([word, lang]) => `${lang} ${word}`)).toEqual([])
  })
})
