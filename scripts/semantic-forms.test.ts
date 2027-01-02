import { describe, expect, test } from 'bun:test'
import { nfcUpper, parseExactDenylist } from './lemma-denylist'
import {
  buildFormsMap,
  decodeFront,
  encodeFront,
  foldSurface,
  formTagsRejected,
  formsDropLine,
  readTopLevelWord,
  stripElision,
  surfacesToIndex,
} from './semantic-forms'

describe('wiktextract top-level word (#415)', () => {
  test('reads the top-level word when nested word keys come first', () => {
    const entry = {
      senses: [{ form_of: [{ word: 'NESTED' }] }],
      synonyms: [{ word: 'OTHER' }],
      word: 'TOP',
    }
    expect(readTopLevelWord(entry)).toBe('TOP')
    expect(readTopLevelWord({ senses: [{ word: 'ONLY' }] })).toBeNull()
  })
})

describe('form tags (#415)', () => {
  test('drops excluded tags and keeps informal, slang, and bare alternative', () => {
    expect(formTagsRejected(['archaic'])).toBe(true)
    expect(formTagsRejected(['misspelling'])).toBe(true)
    expect(formTagsRejected(['rare', 'informal'])).toBe(true)
    expect(formTagsRejected(['informal'])).toBe(false)
    expect(formTagsRejected(['slang'])).toBe(false)
    expect(formTagsRejected(['alternative'])).toBe(false)
    expect(formTagsRejected(['alternative', 'historical'])).toBe(true)
    expect(formTagsRejected(['alternative', 'misspelling'])).toBe(true)
    expect(formTagsRejected(undefined)).toBe(false)
  })
})

describe('exact-lemma win and auxiliaries (#415)', () => {
  test('LEFT is never stored as a form of LEAVE', () => {
    const built = buildFormsMap('en', [{ word: 'LEFT' }, { word: 'LEAVE' }], [
      { word: 'LEAVE', forms: [{ form: 'left' }, { form: 'leaves' }] },
    ])
    expect(built.map.has('LEFT')).toBe(false)
    expect(built.map.get('LEAVES')).toEqual([1])
  })

  test('HABEN is not mapped from another verb, even when HABEN is not a lemma', () => {
    const built = buildFormsMap('de', [{ word: 'GEHEN' }, { word: 'SEHEN' }], [
      { word: 'GEHEN', forms: [{ form: 'haben' }, { form: 'geht' }] },
      { word: 'HABEN', forms: [{ form: 'habe' }] },
    ])
    expect(built.map.has('HABEN')).toBe(false)
    expect(built.map.get('GEHT')).toEqual([0])
    expect(built.map.has('HABE')).toBe(false)
  })

  test('DESCOBRE is never stored as a form of DESCOBRIR', () => {
    const built = buildFormsMap('pt', [{ word: 'DESCOBRE' }, { word: 'DESCOBRIR' }], [
      { word: 'DESCOBRIR', forms: [{ form: 'descobre' }, { form: 'descobriu' }] },
    ])
    expect(built.map.has('DESCOBRE')).toBe(false)
    expect(built.map.get('DESCOBRIU')).toEqual([1])
  })
})

describe('ambiguous forms (#415)', () => {
  test('BASES keeps BASE and BASIS', () => {
    const built = buildFormsMap('en', [{ word: 'BASE' }, { word: 'BASIS' }], [
      { word: 'BASE', forms: [{ form: 'bases' }] },
      { word: 'BASIS', forms: [{ form: 'bases' }] },
    ])
    expect(built.map.get('BASES')).toEqual([0, 1])
  })

  test('SUIS maps to ÊTRE and SUIVRE after the FR pronoun split', () => {
    const built = buildFormsMap('fr', [{ word: 'ÊTRE' }, { word: 'SUIVRE' }], [
      { word: 'ÊTRE', forms: [{ form: 'je suis' }, { form: "j'ai aimé" }] },
      { word: 'SUIVRE', forms: [{ form: 'tu suis' }] },
    ])
    expect(built.map.get('SUIS')).toEqual([0, 1])
    expect([...built.map.keys()].some((k) => k.includes('AIM'))).toBe(false)
  })
})

describe('DE separable first token (#415)', () => {
  test('fängt an indexes FÄNGT on ANFANGEN and FANGEN', () => {
    const built = buildFormsMap('de', [{ word: 'ANFANGEN' }, { word: 'FANGEN' }], [
      { word: 'ANFANGEN', forms: [{ form: 'fängt an' }] },
      { word: 'FANGEN', forms: [{ form: 'fängt' }] },
    ])
    expect(built.map.get('FÄNGT')).toEqual([0, 1])
    expect(built.map.has('FÄNGT AN')).toBe(false)
  })
})

describe('denylist drop without echo (#415)', () => {
  test('BREASTS and aß → ASS are absent from the map and the log line', () => {
    const deny = parseExactDenylist('# category: profanity\nBREASTS\nde ASS\n')
    const built = buildFormsMap(
      'en',
      [{ word: 'CHEST' }],
      [{ word: 'CHEST', forms: [{ form: 'breasts' }, { form: 'chests' }] }],
      deny,
    )
    const de = buildFormsMap(
      'de',
      [{ word: 'ESSEN' }],
      [{ word: 'ESSEN', forms: [{ form: 'aß' }, { form: 'isst' }] }],
      deny,
    )
    expect(built.map.has('BREASTS')).toBe(false)
    expect(built.map.get('CHESTS')).toEqual([0])
    expect(de.map.has('ASS')).toBe(false)
    expect(de.map.get('ISST')).toEqual([0])
    const line = `${formsDropLine(built)} ${formsDropLine(de)} ${JSON.stringify([...built.map.keys()])}`
    expect(line.includes('BREASTS')).toBe(false)
    expect(line.includes('ASS')).toBe(false)
    expect(built.droppedDenied).toBe(1)
    expect(de.droppedDenied).toBe(1)
  })

  test('a trailing ! does not keep a denylisted stem', () => {
    const deny = parseExactDenylist('# category: violence\nBLUT\nKILL\n')
    expect(surfacesToIndex('de', 'blut!')).toEqual(['blut'])
    expect(surfacesToIndex('de', 'kill!')).toEqual(['kill'])
    expect(surfacesToIndex('de', 'dril!!')).toEqual(['dril'])
    const built = buildFormsMap(
      'de',
      [{ word: 'BLUTEN' }, { word: 'KILLEN' }],
      [
        { word: 'BLUTEN', forms: [{ form: 'blut!' }] },
        { word: 'KILLEN', forms: [{ form: 'kill!' }] },
      ],
      deny,
    )
    expect(built.map.has('BLUT')).toBe(false)
    expect(built.map.has('BLUT!')).toBe(false)
    expect(built.map.has('KILL')).toBe(false)
    expect(built.map.has('KILL!')).toBe(false)
    expect(built.droppedDenied).toBe(2)
    const line = `${formsDropLine(built)} ${JSON.stringify([...built.map.keys()])}`
    expect(line.includes('BLUT')).toBe(false)
    expect(line.includes('KILL')).toBe(false)
  })

  test('FR È in an exact entry denies the folded É key', () => {
    const deny = parseExactDenylist('# category: slur\nfr NÈGRE\n')
    const built = buildFormsMap(
      'fr',
      [{ word: 'AUTRE' }],
      [{ word: 'AUTRE', forms: [{ form: 'nègre' }] }],
      deny,
    )
    expect(built.map.has('NÉGRE')).toBe(false)
    expect(built.map.has('NÈGRE')).toBe(false)
    expect(built.droppedDenied).toBe(1)
    const line = `${formsDropLine(built)} ${JSON.stringify([...built.map.keys()])}`
    expect(line.includes('NÉGRE')).toBe(false)
    expect(line.includes('NÈGRE')).toBe(false)
  })
})

describe('folds (#415)', () => {
  test('nfcUpper keeps ß and the DE fold then maps STRAßE and ißt onto SS', () => {
    expect(nfcUpper('ißt')).toBe('IßT')
    expect(nfcUpper('STRAßE')).toBe('STRAßE')
    expect(foldSurface('de', 'STRAßE')).toBe('STRASSE')
    expect(foldSurface('de', 'straße')).toBe('STRASSE')
    expect(foldSurface('de', 'ißt')).toBe('ISST')
    expect(foldSurface('de', 'isst')).toBe('ISST')
    const built = buildFormsMap('de', [{ word: 'WEG' }], [
      { word: 'WEG', forms: [{ form: 'Straße' }, { form: 'strasse' }, { form: 'ißt' }, { form: 'isst' }] },
    ])
    expect(built.map.get('STRASSE')).toEqual([0])
    expect(built.map.get('ISST')).toEqual([0])
    expect(built.map.has('STRAßE')).toBe(false)
  })

  test('FR È folds to É for évènement', () => {
    expect(foldSurface('fr', 'évènement')).toBe('ÉVÉNEMENT')
    expect(foldSurface('fr', 'événement')).toBe('ÉVÉNEMENT')
  })

  test('elision is stripped before the fold', () => {
    expect(stripElision('fr', "j'aime")).toBe('aime')
    expect(stripElision('fr', 'l’homme')).toBe('homme')
    expect(stripElision('it', "dell'amico")).toBe('amico')
    expect(surfacesToIndex('fr', "j'aime")).toEqual(['aime'])
    expect(surfacesToIndex('fr', 'l’homme')).toEqual(['homme'])
    const built = buildFormsMap('fr', [{ word: 'AIMER' }, { word: 'HOMME' }], [
      { word: 'AIMER', forms: [{ form: "j'aime" }] },
      { word: 'HOMME', forms: [{ form: "l'homme" }] },
    ])
    expect(built.map.get('AIME')).toEqual([0])
    expect(built.map.has('HOMME')).toBe(false)
  })
})

describe('front-coded round trip (#415)', () => {
  test('encode and decode restore the source map for all six languages', () => {
    const samples: Record<string, [string, number[]][]> = {
      en: [
        ['LEAVES', [1]],
        ['LEAVING', [1, 4]],
        ['OVENS', [2]],
      ],
      de: [
        ['FÄNGT', [0, 3]],
        ['STRASSE', [8]],
        ['ISST', [2]],
      ],
      es: [
        ['HABLAN', [1]],
        ['HABLÓ', [1]],
      ],
      pt: [
        ['FALOU', [4]],
        ['FALAM', [4, 5]],
      ],
      fr: [
        ['AIME', [0]],
        ['ÉVÉNEMENT', [6]],
        ['SUIS', [1, 2]],
      ],
      it: [
        ['AMICO', [3]],
        ['PARLÒ', [7]],
      ],
    }
    for (const pairs of Object.values(samples)) {
      const map = new Map(pairs)
      const back = decodeFront(encodeFront(map))
      expect([...back.keys()]).toEqual([...map.keys()].sort())
      for (const [key, idxs] of map) expect(back.get(key)).toEqual(idxs)
    }
    const long = new Map<string, number[]>([
      ['A'.repeat(40), [1]],
      [`${'A'.repeat(40)}B`, [2, 15]],
    ])
    const longBack = decodeFront(encodeFront(long))
    expect(longBack.get('A'.repeat(40))).toEqual([1])
    expect(longBack.get(`${'A'.repeat(40)}B`)).toEqual([2, 15])
  })
})
