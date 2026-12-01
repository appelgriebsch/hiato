import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import path from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { WordPack } from '../src/packs/schema'
import {
  C2_MIN,
  canonicalPackBytes,
  GATE_VERSION,
  PACK_LANG_MAX_BYTES,
  PACK_MIN,
  PACK_TOTAL_MAX_BYTES,
  checkCompleteness,
  checkExampleGate,
  checkHintCeiling,
  checkLemmaFloor,
  checkPackBudget,
  checkPackLicense,
  checkSynonymCoverage,
  failClosedOnHunspellMiss,
  exclusiveConflicts,
  expectedPackCount,
  requiresCc0Style,
  requiresCcBySa,
  validatePack,
  buildLemmaEasiestByLang,
  isHintCeilingEnforcedRel,
  checkExtrasGate,
  posGlossMismatchErrors,
  type ExampleGateLog,
} from './packs-check-lib'
import { EXTRAS_GATE_VERSION, extrasGateKey, type ExtrasGateLog } from './extras-gate'
import { installFixtureSpellersFromDir, resetDicts } from './lang-membership'

function pack(partial: Partial<WordPack> & Pick<WordPack, 'lang' | 'cefr'>): WordPack {
  return {
    version: 2,
    license: 'CC0-1.0 (curated)',
    attribution: ['Hiato test pack'],
    lemmas: [{ word: 'TEST', gloss: 'a sample' }],
    ...partial,
  }
}

describe('packs:check pos-vs-gloss heuristic (#357)', () => {
  test('verb tagged with a relative-clause noun gloss fails; adjective/noun pass', () => {
    const p = pack({
      lang: 'de',
      cefr: 'c1',
      lemmas: [
        { word: 'TRIBUN', gloss: 'jemand, der in der Öffentlichkeit spricht.', pos: 'verb' },
        { word: 'GIFTIG', gloss: 'etwas, das krank macht.', pos: 'adjective' },
        { word: 'ERKUNDEN', gloss: 'etwas genau untersuchen.', pos: 'verb' },
        { word: 'UMBRINGEN', gloss: 'jemanden töten.', pos: 'verb' },
      ],
    })
    const errors = posGlossMismatchErrors('de/c1.json', p)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('TRIBUN')
  })

  test('fr glosses without a verb-form marker are not scanned (#426)', () => {
    const p = pack({
      lang: 'fr',
      cefr: 'c1',
      lemmas: [{ word: 'X', gloss: 'quelqu’un, qui fait des choses.', pos: 'verb' }],
    })
    expect(posGlossMismatchErrors('fr/c1.json', p)).toEqual([])
  })
})

describe('packs:check pos-vs-gloss FR/IT verb-form Gloss (#426)', () => {
  test('SAURAI-shaped FR row (verb-form gloss, non-verb POS) fails; verb POS passes', () => {
    const p = pack({
      lang: 'fr',
      cefr: 'a2',
      lemmas: [
        { word: 'SAURAI', gloss: "forme du verbe savoir au futur pour 'je'", pos: 'adjective' },
        { word: 'ALLER', gloss: "forme du verbe aller au futur pour 'je'", pos: 'verb' },
      ],
    })
    const errors = posGlossMismatchErrors('fr/a2.json', p)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('SAURAI')
  })

  test('SCESE-shaped IT row (passato remoto + verbo, noun POS) fails', () => {
    const p = pack({
      lang: 'it',
      cefr: 'b2',
      lemmas: [
        {
          word: 'SCESE',
          gloss: 'forma del passato remoto del verbo che indica movimento verso il basso.',
          pos: 'noun',
        },
      ],
    })
    const errors = posGlossMismatchErrors('it/b2.json', p)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('SCESE')
  })

  test('a verb-form gloss without a tense word does not match; plain noun glosses pass', () => {
    const p = pack({
      lang: 'fr',
      cefr: 'b1',
      lemmas: [
        { word: 'LOS', gloss: 'forme du verbe loser', pos: 'noun' },
        { word: 'ROND', gloss: 'de forme circulaire.', pos: 'noun' },
      ],
    })
    expect(posGlossMismatchErrors('fr/b1.json', p)).toEqual([])
    const it = pack({
      lang: 'it',
      cefr: 'a2',
      lemmas: [{ word: 'POESIA', gloss: 'forma d’arte che usa parole.', pos: 'noun' }],
    })
    expect(posGlossMismatchErrors('it/a2.json', it)).toEqual([])
  })

  test('missing pos on a verb-form gloss fails too', () => {
    const p = pack({
      lang: 'fr',
      cefr: 'a2',
      lemmas: [{ word: 'SAURAI', gloss: "forme du verbe savoir au futur pour 'je'" }],
    })
    const errors = posGlossMismatchErrors('fr/a2.json', p)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('tagged none')
  })
})

describe('packs:check pos-vs-gloss heuristic EN (#358)', () => {
  test('"to …" gloss with a non-verb POS fails; verb passes', () => {
    const p = pack({
      lang: 'en',
      cefr: 'a1',
      lemmas: [
        { word: 'KICK', gloss: 'to move your leg hard at something.', pos: 'noun' },
        { word: 'HEAVILY', gloss: 'to a great degree.', pos: 'adverb' },
        { word: 'ADD', gloss: 'Put numbers together.', pos: 'verb' },
        { word: 'RUN', gloss: 'to move fast on your legs.', pos: 'verb' },
        { word: 'HOUSE', gloss: 'a building where people live.', pos: 'noun' },
      ],
    })
    const errors = posGlossMismatchErrors('en/a1.json', p)
    expect(errors.length).toBe(2)
    expect(errors[0]).toContain('KICK')
    expect(errors[1]).toContain('HEAVILY')
  })

  test('capitalised "To …" gloss also fails; de rule does not apply to en', () => {
    const p = pack({
      lang: 'en',
      cefr: 'a2',
      lemmas: [
        { word: 'FIX', gloss: 'To repair a broken thing.', pos: 'noun' },
        { word: 'TRIBUN', gloss: 'jemand, der in der Öffentlichkeit spricht.', pos: 'verb' },
      ],
    })
    const errors = posGlossMismatchErrors('en/a2.json', p)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('FIX')
  })

  test('missing pos on a "to …" gloss fails too', () => {
    const p = pack({
      lang: 'en',
      cefr: 'b1',
      lemmas: [{ word: 'WATCH', gloss: 'to look at something for a time.', pos: undefined }],
    })
    const errors = posGlossMismatchErrors('en/b1.json', p)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('WATCH')
  })
})

describe('packs:check floors', () => {
  test('C2_MIN is 350; every band uses floor 350 (ADR 0058 amends ADR 0028)', () => {
    expect(C2_MIN).toBe(350)
    expect(PACK_MIN).toBe(350)
    const lemmas = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ word: `W${i}`, gloss: 'x' }))
    const c1 = pack({ lang: 'en', cefr: 'c1', lemmas: lemmas(349) })
    expect(checkLemmaFloor('en/c1.json', c1)).toMatch(/below floor 350/)
    const c2lo = pack({ lang: 'en', cefr: 'c2', lemmas: lemmas(349) })
    expect(checkLemmaFloor('en/c2.json', c2lo)).toMatch(/below floor 350/)
    const c2ok = pack({ lang: 'en', cefr: 'c2', lemmas: lemmas(350) })
    expect(checkLemmaFloor('en/c2.json', c2ok)).toBeNull()
  })
})

describe('packs:check budget guard (ADR 0058)', () => {
  const CEFRS = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2']
  const filesOf = (langBytes: Record<string, number>) =>
    Object.entries(langBytes).flatMap(([lang, perPack]) =>
      CEFRS.map((cefr) => ({ rel: `${lang}/${cefr}.json`, bytes: perPack })),
    )

  test('limits are 2.5 MB per language and 12 MB total', () => {
    expect(PACK_LANG_MAX_BYTES).toBe(2.5 * 1024 * 1024)
    expect(PACK_TOTAL_MAX_BYTES).toBe(12 * 1024 * 1024)
  })

  test('under budget passes (current packs: ~73 KB/file, ~0.44 MB/lang, 2.36 MB total)', () => {
    const files = filesOf({ en: 74 * 1024, pt: 68 * 1024, de: 67 * 1024, es: 69 * 1024, fr: 70 * 1024, it: 67 * 1024 })
    expect(checkPackBudget(files)).toEqual([])
  })

  test('per-language over budget fails, total still under passes', () => {
    const files = filesOf({ en: 450 * 1024, pt: 300 * 1024, de: 300 * 1024, es: 300 * 1024, fr: 300 * 1024, it: 300 * 1024 })
    const errors = checkPackBudget(files)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('public/packs/en')
    expect(errors[0]).toContain('2.50 MB')
  })

  test('total over budget fails even when each language is fine', () => {
    const files = filesOf({ en: 350 * 1024, pt: 350 * 1024, de: 350 * 1024, es: 350 * 1024, fr: 350 * 1024, it: 350 * 1024 })
    const errors = checkPackBudget(files)
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('total')
    expect(errors[0]).toContain('12.00 MB')
  })

  test('exactly at the per-language limit passes', () => {
    const perPack = Math.floor(PACK_LANG_MAX_BYTES / 6)
    expect(checkPackBudget(filesOf({ en: perPack }))).toEqual([])
  })
})

describe('pack file format (#412/#424)', () => {
  const PACKS_DIR = path.join(import.meta.dir, '..', 'public', 'packs')

  test('canonicalPackBytes is the minified JSON byte length', () => {
    const p = pack({ lang: 'en', cefr: 'a1' })
    expect(canonicalPackBytes(p)).toBe(Buffer.byteLength(JSON.stringify(p), 'utf8'))
  })

  test('every shipped pack file is minified (canonical JSON + one newline)', () => {
    let count = 0
    for (const lang of readdirSync(PACKS_DIR)) {
      for (const name of readdirSync(path.join(PACKS_DIR, lang))) {
        if (!name.endsWith('.json')) continue
        const text = readFileSync(path.join(PACKS_DIR, lang, name), 'utf8')
        expect(text).toBe(`${JSON.stringify(JSON.parse(text))}\n`)
        count++
      }
    }
    expect(count).toBe(36)
  })

  test('shipped packs fit the ADR 0058 budget in canonical bytes', () => {
    const snaps: { rel: string; bytes: number }[] = []
    for (const lang of readdirSync(PACKS_DIR)) {
      for (const name of readdirSync(path.join(PACKS_DIR, lang))) {
        if (!name.endsWith('.json')) continue
        const raw = JSON.parse(readFileSync(path.join(PACKS_DIR, lang, name), 'utf8'))
        snaps.push({ rel: `${lang}/${name}`, bytes: canonicalPackBytes(raw) })
      }
    }
    expect(snaps.length).toBe(36)
    expect(checkPackBudget(snaps)).toEqual([])
  })
})

describe('packs:check exclusive bands', () => {
  test('fails with both paths when a lemma repeats in one language', () => {
    const errors = exclusiveConflicts([
      {
        rel: 'en/a1.json',
        pack: pack({ lang: 'en', cefr: 'a1', lemmas: [{ word: 'HOUSE' }] }),
      },
      {
        rel: 'en/b2.json',
        pack: pack({ lang: 'en', cefr: 'b2', lemmas: [{ word: 'HOUSE' }] }),
      },
    ])
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('en/a1.json')
    expect(errors[0]).toContain('en/b2.json')
    expect(errors[0]).toContain('HOUSE')
    expect(errors[0]).toContain('exact match')
  })

  test('FR È/É fold collides across packs', () => {
    const errors = exclusiveConflicts([
      {
        rel: 'fr/a1.json',
        pack: pack({ lang: 'fr', cefr: 'a1', lemmas: [{ word: 'ÉVÉNEMENT' }] }),
      },
      {
        rel: 'fr/a2.json',
        pack: pack({ lang: 'fr', cefr: 'a2', lemmas: [{ word: 'ÉVÈNEMENT' }] }),
      },
    ])
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('fr/a1.json')
    expect(errors[0]).toContain('fr/a2.json')
    expect(errors[0]).toContain('ÉVÈNEMENT')
    expect(errors[0]).toContain('FR È/É fold')
    expect(errors[0]).not.toContain('DE ß/SS fold')
  })

  test('DE ß/SS fold collides across packs', () => {
    const errors = exclusiveConflicts([
      {
        rel: 'de/a1.json',
        pack: pack({ lang: 'de', cefr: 'a1', lemmas: [{ word: 'STRASSE' }] }),
      },
      {
        rel: 'de/b2.json',
        pack: pack({ lang: 'de', cefr: 'b2', lemmas: [{ word: 'STRAßE' }] }),
      },
    ])
    expect(errors[0]).toContain('de/a1.json')
    expect(errors[0]).toContain('de/b2.json')
    expect(errors[0]).toContain('DE ß/SS fold')
  })

  test('same spelling in different languages is allowed', () => {
    const errors = exclusiveConflicts([
      {
        rel: 'en/a1.json',
        pack: pack({ lang: 'en', cefr: 'a1', lemmas: [{ word: 'ANIMAL' }] }),
      },
      {
        rel: 'es/a1.json',
        pack: pack({ lang: 'es', cefr: 'a1', lemmas: [{ word: 'ANIMAL' }] }),
      },
    ])
    expect(errors).toEqual([])
  })

  test('an A1↔A2 duplicate fails; there is no A1–B1 exemption', () => {
    const frozen = exclusiveConflicts([
      {
        rel: 'en/a1.json',
        pack: pack({ lang: 'en', cefr: 'a1', lemmas: [{ word: 'BOOK' }] }),
      },
      {
        rel: 'en/a2.json',
        pack: pack({ lang: 'en', cefr: 'a2', lemmas: [{ word: 'BOOK' }] }),
      },
    ])
    expect(frozen.length).toBe(1)
    expect(frozen[0]).toContain('en/a1.json')
    expect(frozen[0]).toContain('en/a2.json')
    expect(frozen[0]).toContain('BOOK')
    const vsNew = exclusiveConflicts([
      {
        rel: 'en/a1.json',
        pack: pack({ lang: 'en', cefr: 'a1', lemmas: [{ word: 'BOOK' }] }),
      },
      {
        rel: 'en/b2.json',
        pack: pack({ lang: 'en', cefr: 'b2', lemmas: [{ word: 'BOOK' }] }),
      },
    ])
    expect(vsNew[0]).toContain('en/b2.json')
  })
})

describe('packs:check license matrix (ADR 0029)', () => {
  test('EN A1–B2 requires a CEFR-J / Tono citation and rejects CC0 and SA', () => {
    expect(requiresCcBySa('en', 'b2')).toBe(false)
    expect(requiresCc0Style('en', 'a1')).toBe(false)
    const enB2 = pack({
      lang: 'en',
      cefr: 'b2',
      license: 'CEFR-J Wordlist terms: free use with citation (© Tono Laboratory, TUFS)',
      attribution: ['Compiled by Yukio Tono'],
    })
    expect(checkPackLicense('en/b2.json', enB2)).toBeNull()
    const sa = pack({
      lang: 'en',
      cefr: 'b2',
      license: 'CC-BY-SA-4.0',
      attribution: ['CEFR-J Tono'],
    })
    expect(checkPackLicense('en/b2.json', sa)).toMatch(/CC-BY-SA/)
    const cc0 = pack({
      lang: 'en',
      cefr: 'a1',
      license: 'CC0-1.0',
      attribution: ['CEFR-J Tono Laboratory'],
    })
    expect(checkPackLicense('en/a1.json', cc0)).toMatch(/must not be labelled CC0/)
    const noCite = pack({
      lang: 'en',
      cefr: 'b2',
      license: 'free use',
      attribution: ['curated learner lemmas'],
    })
    expect(checkPackLicense('en/b2.json', noCite)).toMatch(/CEFR-J/)
  })

  test('a Hunspell cache miss fails closed when CI is set', () => {
    expect(failClosedOnHunspellMiss({ CI: 'true' })).toBe(true)
    expect(failClosedOnHunspellMiss({ CI: '1' })).toBe(true)
    expect(failClosedOnHunspellMiss({})).toBe(false)
    expect(failClosedOnHunspellMiss({ CI: 'false' })).toBe(false)
  })

  test('EN C1/C2 labelled CC0 fails; must mention CC-BY-SA', () => {
    const cc0 = pack({
      lang: 'en',
      cefr: 'c1',
      license: 'CC0-1.0',
      attribution: ['Octanove'],
    })
    expect(checkPackLicense('en/c1.json', cc0)).toMatch(/must not be labelled CC0/)
    const sa = pack({
      lang: 'en',
      cefr: 'c2',
      license: 'CC-BY-SA-4.0 (Octanove)',
      attribution: ['Share-alike'],
    })
    expect(checkPackLicense('en/c2.json', sa)).toBeNull()
  })

  test('DE/ES B2–C2 labelled CC0 fails', () => {
    const de = pack({
      lang: 'de',
      cefr: 'b2',
      license: 'CC0-1.0',
      attribution: ['wordhoard'],
    })
    expect(checkPackLicense('de/b2.json', de)).toMatch(/must not be labelled CC0/)
    const es = pack({
      lang: 'es',
      cefr: 'c2',
      license: 'CC-BY-SA-4.0 (wordhoard-full)',
      attribution: ['frequency-rank bands, not Cervantes'],
    })
    expect(checkPackLicense('es/c2.json', es)).toBeNull()
  })

  test('DE/ES A1–B1 labelled CC0 fails (#169)', () => {
    for (const lang of ['de', 'es'] as const) {
      const low = pack({ lang, cefr: 'a1', license: 'CC0-1.0', attribution: ['wordhoard samples'] })
      expect(checkPackLicense(`${lang}/a1.json`, low)).toMatch(/must not be labelled CC0/)
    }
  })

  test('PT all levels require CC-BY-SA; EN A1–B1 reject CC0', () => {
    const pt = pack({
      lang: 'pt',
      cefr: 'a1',
      license: 'CC-BY-SA-4.0',
      attribution: ['FrequencyWords pt_50k'],
    })
    expect(checkPackLicense('pt/a1.json', pt)).toBeNull()
    const ptBad = pack({
      lang: 'pt',
      cefr: 'c2',
      license: 'CC0-1.0',
      attribution: ['oops'],
    })
    expect(checkPackLicense('pt/c2.json', ptBad)).toMatch(/must not be labelled CC0/)
    const enA1 = pack({
      lang: 'en',
      cefr: 'a1',
      license: 'CEFR-J Wordlist terms',
      attribution: ['Yukio Tono, Tokyo University of Foreign Studies'],
    })
    expect(checkPackLicense('en/a1.json', enA1)).toBeNull()
  })
})

describe('packs:check completeness', () => {
  test('expected count is 36 once six languages have six levels', () => {
    expect(expectedPackCount()).toBe(36)
  })

  test('fails on stray JSON and wrong file count', () => {
    const errors = checkCompleteness(['en/a1.json', 'notes.json'])
    expect(errors.some((e) => e.includes('stray'))).toBe(true)
    expect(errors.some((e) => e.includes('exactly 36'))).toBe(true)
    expect(errors.some((e) => e.includes('missing'))).toBe(true)
  })
})

describe('packs:check gloss denylist', () => {
  test('a slur in a gloss fails the pack', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'fr',
          cefr: 'a1',
          lemmas: [{ word: 'MAISON', gloss: 'un pédé' }],
        }),
        'fr/a1.json',
      ),
    ).toThrow(/denylist — gloss/)
  })
})

describe('packs:check text-field denylist (#363)', () => {
  test('a ß/SS spelling variant of a denylisted lemma fails the pack', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'de',
          cefr: 'a1',
          lemmas: [{ word: 'ERSCHIEßEN', gloss: 'mit einer Waffe töten.' }],
        }),
        'de/a1.json',
      ),
    ).toThrow(/denylist — lemma "ERSCHIEßEN"/)
    expect(() =>
      validatePack(
        pack({
          lang: 'de',
          cefr: 'c1',
          lemmas: [{ word: 'SCHEIßHAUS', gloss: 'Ort für sanitäre Bedürfnisse.' }],
        }),
        'de/c1.json',
      ),
    ).toThrow(/denylist — lemma "SCHEIßHAUS"/)
  })

  test('profanity in a synonym chip fails the pack', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'es',
          cefr: 'b2',
          lemmas: [{ word: 'CASA', gloss: 'una vivienda', synonyms: ['jodido'] }],
        }),
        'es/b2.json',
      ),
    ).toThrow(/denylist/)
  })

  test('profanity in an example sentence fails the pack', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'pt',
          cefr: 'a1',
          lemmas: [{ word: 'CASA', gloss: 'uma vivienda', example: 'Ele comeu merda na casa.' }],
        }),
        'pt/a1.json',
      ),
    ).toThrow(/denylist — example "CASA" token "merda"/)
  })

  test('a gloss-exempt homograph stays allowed in gloss, chip and example', () => {
    const ok = validatePack(
      pack({
        lang: 'de',
        cefr: 'a1',
        lemmas: [
          {
            word: 'TAG',
            gloss: 'heller Teil des Tages.',
            synonyms: ['hell'],
            example: 'Der Tag war hell.',
          },
        ],
      }),
      'de/a1.json',
    )
    expect(ok.lemmas[0]?.synonyms).toEqual(['hell'])
  })

  test('the same exempt word fails in another language', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [{ word: 'DAY', gloss: 'a hell time' }],
        }),
        'en/a1.json',
      ),
    ).toThrow(/denylist — gloss/)
  })
})

describe('packs:check reintroduce-deny (#426)', () => {
  test('a QA-replaced lemma fails the pack (de FLEHEN, fr BOUGE, it CESSO, fr SAURAI)', () => {
    for (const [lang, word, gloss] of [
      ['de', 'FLEHEN', 'inständig bitten.'],
      ['fr', 'BOUGE', 'change de place.'],
      ['it', 'CESSO', 'luogo per i bisogni.'],
      ['fr', 'SAURAI', "forme du verbe savoir au futur pour 'je'"],
    ] as const) {
      expect(() =>
        validatePack(
          pack({ lang, cefr: 'a1', lemmas: [{ word, gloss, pos: 'verb' as const }] }),
          `${lang}/a1.json`,
        ),
      ).toThrow(/reintroduce-deny/)
    }
  })

  test('the same word in another language is not blocked (scoping)', () => {
    const p = validatePack(
      pack({
        lang: 'es',
        cefr: 'a1',
        lemmas: [{ word: 'PONTE', gloss: 'un puente' }],
      }),
      'es/a1.json',
    )
    expect(p.lemmas[0]?.word).toBe('PONTE')
  })
})

describe('packs:check empty Synonym chips (#426)', () => {
  test('synonyms: [] fails — writers must omit the key for a unique referent', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'de',
          cefr: 'a1',
          lemmas: [{ word: 'WACHEN', gloss: 'nicht schlafen und aufmerksam sein.', synonyms: [] }],
        }),
        'de/a1.json',
      ),
    ).toThrow(/synonyms is an empty array/)
  })

  test('a blank chip string fails', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'de',
          cefr: 'a1',
          lemmas: [{ word: 'WACHEN', gloss: 'nicht schlafen und aufmerksam sein.', synonyms: ['  '] }],
        }),
        'de/a1.json',
      ),
    ).toThrow(/blank|empty/)
  })

  test('omitting the synonyms key still passes (unique referent allowed)', () => {
    const p = validatePack(
      pack({
        lang: 'de',
        cefr: 'a1',
        lemmas: [{ word: 'WACHEN', gloss: 'nicht schlafen und aufmerksam sein.' }],
      }),
      'de/a1.json',
    )
    expect(p.lemmas[0]?.synonyms).toBeUndefined()
  })
})

describe('packs:check person-name gloss (#24)', () => {
  test('rejects a name-list lemma with a person-name gloss', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'b2',
          lemmas: [{ word: 'MARIA', gloss: 'a given name used in English' }],
        }),
        'en/b2.json',
      ),
    ).toThrow(/person-name list/)
  })

  test('rejects a listed name whatever the gloss says (#366)', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'fr',
          cefr: 'b1',
          lemmas: [{ word: 'KEVIN', gloss: 'liquide utilisé comme solvant' }],
        }),
        'fr/b1.json',
      ),
    ).toThrow(/person-name list/)
  })

  test('rejects a French name-list lemma with a bare person gloss', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'fr',
          cefr: 'b1',
          lemmas: [{ word: 'KEVIN', gloss: 'un garçon' }],
        }),
        'fr/b1.json',
      ),
    ).toThrow(/person-name list/)
  })

  test('keeps a name-list lemma with a common-noun gloss', () => {
    const p = validatePack(
      pack({
        lang: 'de',
        cefr: 'a1',
        lemmas: [{ word: 'MARK', gloss: 'ein altes Geld in Deutschland' }],
      }),
      'de/a1.json',
    )
    expect(p.lemmas[0]?.word).toBe('MARK')
  })
})

describe('packs:check gloss language (ADR 0030)', () => {
  test('rejects English-shaped glosses in DE/ES/PT', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'de',
          cefr: 'b2',
          lemmas: [{ word: 'LACHEN', gloss: 'to make sounds showing amusement' }],
        }),
        'de/b2.json',
      ),
    ).toThrow(/pack language/)
  })

  test('keeps German learner glosses', () => {
    const p = validatePack(
      pack({
        lang: 'de',
        cefr: 'a1',
        lemmas: [{ word: 'BLEIBEN', gloss: 'An einem Ort verweilen.' }],
      }),
      'de/a1.json',
    )
    expect(p.lemmas[0]?.gloss).toContain('Ort')
  })
})

describe('packs:check example sentence (ADR 0049, #246)', () => {
  test('accepts an example that contains the lemma as a whole word', () => {
    const p = validatePack(
      pack({
        lang: 'en',
        cefr: 'a1',
        lemmas: [
          { word: 'HOUSE', gloss: 'a building to live in', example: 'We live in a small house.' },
        ],
      }),
      'en/a1.json',
    )
    expect(p.lemmas[0]?.example).toBe('We live in a small house.')
  })

  test('rejects an example that does not contain the lemma as a whole word', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [
            { word: 'HOUSE', gloss: 'a building to live in', example: 'We live in a small home.' },
          ],
        }),
        'en/a1.json',
      ),
    ).toThrow(/whole word/)
    // Substring of a longer word does not count either.
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [
            { word: 'ADD', gloss: 'put together', example: 'The address has one more letter.' },
          ],
        }),
        'en/a1.json',
      ),
    ).toThrow(/whole word/)
  })

  test('rejects an over-length or non-string example', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [
            {
              word: 'HOUSE',
              gloss: 'a building to live in',
              example: `The house is ${'very '.repeat(40)}big.`,
            },
          ],
        }),
        'en/a1.json',
      ),
    ).toThrow(/exceeds cap/)
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [
            { word: 'HOUSE', gloss: 'a building to live in', example: 42 as never },
          ],
        }),
        'en/a1.json',
      ),
    ).toThrow(/example/)
  })

  test('rejects an English-shaped example in a DE pack', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'de',
          cefr: 'a1',
          lemmas: [
            {
              word: 'HAUS',
              gloss: 'Ein Gebäude zum Wohnen.',
              example: 'The Haus is very old and big.',
            },
          ],
        }),
        'de/a1.json',
      ),
    ).toThrow(/pack language/)
  })

  test('lemmas without an example stay valid and carry no field', () => {
    const p = validatePack(
      pack({
        lang: 'en',
        cefr: 'a1',
        lemmas: [{ word: 'HOUSE', gloss: 'a building to live in' }],
      }),
      'en/a1.json',
    )
    expect(p.lemmas[0]?.example).toBeUndefined()
  })
})

describe('packs:check lemma extras pos/ipa/family (ADR 0055, #314)', () => {
  test('accepts well-formed pos / ipa / family', () => {
    const p = validatePack(
      pack({
        lang: 'en',
        cefr: 'b2',
        lemmas: [
          {
            word: 'ENVISAGE',
            gloss: 'to imagine in the future',
            pos: 'verb',
            ipa: '/ɪnˈvɪzɪdʒ/',
            family: ['envisaged', 'envisaging'],
          },
        ],
      }),
      'en/b2.json',
    )
    expect(p.lemmas[0]?.pos).toBe('verb')
    expect(p.lemmas[0]?.ipa).toBe('/ɪnˈvɪzɪdʒ/')
    expect(p.lemmas[0]?.family).toEqual(['envisaged', 'envisaging'])
  })

  test('accepts syllable break, secondary stress, and precomposed Latin vowels in ipa', () => {
    const p = validatePack(
      pack({
        lang: 'pt',
        cefr: 'a1',
        lemmas: [
          { word: 'ESTUDO', gloss: 'mat\u00e9ria escolar', ipa: '/e.\u02c8sEx.tu/' },
          { word: 'CAF\u00c9', gloss: 'bebida quente', ipa: '/kaf\u00e9/' },
          { word: 'A\u00c7\u00c3O', gloss: 'o ato em si', ipa: '/a.s\u00e3w\u02d2/' },
        ],
      }),
      'pt/a1.json',
    )
    expect(p.lemmas[0]?.ipa).toBe('/e.\u02c8sEx.tu/')
    expect(p.lemmas[1]?.ipa).toBe('/kaf\u00e9/')
    expect(p.lemmas[2]?.ipa).toBe('/a.s\u00e3w\u02d2/')
  })

  test('lemmas without the extras stay valid and carry no fields', () => {
    const p = validatePack(
      pack({
        lang: 'en',
        cefr: 'a1',
        lemmas: [{ word: 'HOUSE', gloss: 'a building to live in' }],
      }),
      'en/a1.json',
    )
    expect(p.lemmas[0]?.pos).toBeUndefined()
    expect(p.lemmas[0]?.ipa).toBeUndefined()
    expect(p.lemmas[0]?.family).toBeUndefined()
  })

  test('rejects an unknown pos code', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'b2',
          lemmas: [{ word: 'ENVISAGE', gloss: 'to imagine', pos: 'pronoun' as never }],
        }),
        'en/b2.json',
      ),
    ).toThrow(/\.pos must be noun\|verb\|adjective\|adverb/)
  })

  test('rejects ipa without slashes, outside the allowlist, or over the cap', () => {
    const lemma = { word: 'ACTION', gloss: 'something someone does' }
    expect(() =>
      validatePack(
        pack({ lang: 'en', cefr: 'a1', lemmas: [{ ...lemma, ipa: 'ˈækʃən' }] }),
        'en/a1.json',
      ),
    ).toThrow(/ipa must be one/)
    expect(() =>
      validatePack(
        pack({ lang: 'en', cefr: 'a1', lemmas: [{ ...lemma, ipa: '/ækʃən?/' }] }),
        'en/a1.json',
      ),
    ).toThrow(/ipa must be one/)
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [{ ...lemma, ipa: `/${'a'.repeat(45)}/` }],
        }),
        'en/a1.json',
      ),
    ).toThrow(/ipa length 47 exceeds cap/)
  })

  test('rejects family over the cap, equal to the lemma, or containing it', () => {
    const lemma = { word: 'HOUSE', gloss: 'a building to live in' }
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [{ ...lemma, family: ['homes', 'houseboat', 'housing', 'houseful'] }],
        }),
        'en/a1.json',
      ),
    ).toThrow(/family length 4 exceeds cap 3/)
    expect(() =>
      validatePack(
        pack({ lang: 'en', cefr: 'a1', lemmas: [{ ...lemma, family: ['house'] }] }),
        'en/a1.json',
      ),
    ).toThrow(/must differ from the lemma/)
    expect(() =>
      validatePack(
        pack({ lang: 'en', cefr: 'a1', lemmas: [{ ...lemma, family: ['the house'] }] }),
        'en/a1.json',
      ),
    ).toThrow(/spoiler — family/)
    // Derivational forms that merely share the stem stay valid.
    const ok = validatePack(
      pack({ lang: 'en', cefr: 'a1', lemmas: [{ ...lemma, family: ['houseboat'] }] }),
      'en/a1.json',
    )
    expect(ok.lemmas[0]?.family).toEqual(['houseboat'])
  })

  test('rejects a family entry equal to the lemma after ß/ss and case folding (#346)', () => {
    const lemma = { word: 'GEWIß', gloss: 'Ganz ohne Frage.' }
    expect(() =>
      validatePack(
        pack({ lang: 'de', cefr: 'a2', lemmas: [{ ...lemma, family: ['gewiss'] }] }),
        'de/a2.json',
      ),
    ).toThrow(/must differ from the lemma/)
    expect(() =>
      validatePack(
        pack({ lang: 'de', cefr: 'a2', lemmas: [{ ...lemma, family: ['GEWISS'] }] }),
        'de/a2.json',
      ),
    ).toThrow(/must differ from the lemma/)
    const ok = validatePack(
      pack({
        lang: 'de',
        cefr: 'a2',
        lemmas: [{ ...lemma, family: ['gewisslich', 'ungewiss'] }],
      }),
      'de/a2.json',
    )
    expect(ok.lemmas[0]?.family).toEqual(['gewisslich', 'ungewiss'])
  })

  test('rejects a denylisted family entry', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'fr',
          cefr: 'a1',
          lemmas: [{ word: 'MAISON', gloss: 'une habitation', family: ['pédé'] }],
        }),
        'fr/a1.json',
      ),
    ).toThrow(/denylist — family/)
  })

  test('rejects a denied token inside a hyphen-joined family entry (synonym-chip token pass)', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'fr',
          cefr: 'a1',
          lemmas: [{ word: 'MAISON', gloss: 'une habitation', family: ['foo-pédé'] }],
        }),
        'fr/a1.json',
      ),
    ).toThrow(/denylist — family\[0\] token/)
  })

  test('rejects duplicate family entries (case-insensitive)', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'de',
          cefr: 'a1',
          lemmas: [{ word: 'HAUS', gloss: 'Ein Gebäude zum Wohnen.', family: ['Häuser', 'HÄUSER'] }],
        }),
        'de/a1.json',
      ),
    ).toThrow(/family\[1\] duplicate/)
  })
})

describe('packs:check lemma-extras gate (ADR 0055, #316)', () => {
  const p = pack({
    lang: 'en',
    cefr: 'a1',
    lemmas: [{ word: 'ACTION', gloss: 'something someone does', ipa: '/ˈækʃən/', family: ['actions', 'actor'] }],
  })

  test('passes when both entries are current and match the pack', () => {
    const gate: ExtrasGateLog = {
      [extrasGateKey('en', 'ACTION', 'ipa')]: {
        value: '/ˈækʃən/',
        source: 'wiktextract',
        verdict: 'pass',
        gate: EXTRAS_GATE_VERSION,
        at: '2026-11-20',
      },
      [extrasGateKey('en', 'ACTION', 'family')]: {
        value: ['actions', 'actor'],
        source: 'wiktextract',
        verdict: 'pass',
        gate: EXTRAS_GATE_VERSION,
        at: '2026-11-20',
      },
    }
    expect(checkExtrasGate('en/a1.json', p, gate)).toEqual([])
  })

  test('fails on missing, stale, rejected, or mismatched entries', () => {
    const mk = (over: Partial<ExtrasGateLog[string]>): ExtrasGateLog => ({
      [extrasGateKey('en', 'ACTION', 'ipa')]: {
        value: '/ˈækʃən/',
        source: 'wiktextract',
        verdict: 'pass',
        gate: EXTRAS_GATE_VERSION,
        at: '2026-11-20',
        ...over,
      },
      [extrasGateKey('en', 'ACTION', 'family')]: {
        value: ['actions', 'actor'],
        source: 'wiktextract',
        verdict: 'pass',
        gate: EXTRAS_GATE_VERSION,
        at: '2026-11-20',
      },
    })
    expect(checkExtrasGate('en/a1.json', p, {}).length).toBe(2)
    expect(checkExtrasGate('en/a1.json', p, mk({ gate: 0 }))[0]).toMatch(/stale gate entry/)
    expect(checkExtrasGate('en/a1.json', p, mk({ verdict: 'reject' }))[0]).toMatch(/gated REJECT/)
    expect(checkExtrasGate('en/a1.json', p, mk({ value: '/ˈækʃn/' }))[0]).toMatch(/differs from the gated value/)
    const tampered = mk({})
    tampered[extrasGateKey('en', 'ACTION', 'family')]!.value = ['actions']
    expect(checkExtrasGate('en/a1.json', p, tampered)[0]).toMatch(/differs from the gated value/)
  })
})

describe('packs:check example gate — stock names and gate version (#247 reopen)', () => {
  const gate: ExampleGateLog = {
    'en/a1.json|HAPPY': {
      sentence: 'Tom is happy today.',
      source: 'tatoeba',
      verdict: 'pass',
      level: 'a1',
      at: '2026-11-12',
      gate: GATE_VERSION,
    },
    'en/a1.json|HOUSE': {
      sentence: 'We live in a small house.',
      source: 'fixture',
      verdict: 'pass',
      level: 'a1',
      at: '2026-11-12',
      gate: GATE_VERSION,
    },
  }

  test('fails a pack whose example contains a Tatoeba stock name', () => {
    const p = pack({
      lang: 'en',
      cefr: 'a1',
      lemmas: [{ word: 'HAPPY', gloss: 'feeling joy', example: 'Tom is happy today.' }],
    })
    const errors = checkExampleGate('en/a1.json', p, gate)
    expect(errors.length).toBe(1)
    expect(errors[0]).toMatch(/Tatoeba stock name "Tom"/)
  })

  test('fails a skip-listed lemma that still has an example (#279)', () => {
    const p = pack({
      lang: 'pt',
      cefr: 'a1',
      lemmas: [{ word: 'TOM', gloss: 'maneira de falar', example: 'Ele falou em tom baixo.' }],
    })
    const errors = checkExampleGate('pt/a1.json', p, {})
    expect(errors[0]).toMatch(/no-example list/)
  })

  test('fails a stock-name lemma written capitalised (#279)', () => {
    const p = pack({
      lang: 'en',
      cefr: 'a1',
      lemmas: [{ word: 'JACK', gloss: 'a tool', example: 'Jack is a nice jacket.' }],
    })
    const errors = checkExampleGate('en/a1.json', p, {})
    expect(errors[0]).toMatch(/Tatoeba stock name "Jack"/)
  })

  test('a German stock-name lemma may be capitalised (#279)', () => {
    const sentence = 'Die Mark war die alte Währung.'
    const p = pack({
      lang: 'de',
      cefr: 'a1',
      lemmas: [{ word: 'MARK', gloss: 'alte Währung', example: sentence }],
    })
    const deGate: ExampleGateLog = {
      'de/a1.json|MARK': {
        sentence,
        source: 'fixture',
        verdict: 'pass',
        level: 'a1',
        at: '2026-11-13',
        gate: GATE_VERSION,
      },
    }
    expect(checkExampleGate('de/a1.json', p, deGate)).toEqual([])
  })

  test('fails a shipped AUN example that uses unaccented aun', () => {
    for (const example of ['Aun así, sigo paranoico.', 'Su hermano es aun más alto.']) {
      const p = pack({
        lang: 'es',
        cefr: 'a2',
        lemmas: [{ word: 'AUN', gloss: 'todavía', example }],
      })
      const errors = checkExampleGate('es/a2.json', p, {})
      expect(errors[0]).toMatch(/unaccented "aun"/)
    }
  })

  test('passes a gate-2 pass entry and fails a version-1 entry as stale', () => {
    const p = pack({
      lang: 'en',
      cefr: 'a1',
      lemmas: [{ word: 'HOUSE', gloss: 'a building', example: 'We live in a small house.' }],
    })
    expect(checkExampleGate('en/a1.json', p, gate)).toEqual([])
    const stale: ExampleGateLog = {
      'en/a1.json|HOUSE': { ...gate['en/a1.json|HOUSE']!, gate: 1 },
    }
    const errors = checkExampleGate('en/a1.json', p, stale)
    expect(errors[0]).toMatch(/stale gate entry/)
  })
})

describe('packs:check A1–B1 synonym floor (#24)', () => {
  test('fails A1–B1 below 80% chip coverage', () => {
    const lemmas = Array.from({ length: 10 }, (_, i) => ({
      word: `WORD${i}`,
      gloss: 'a sample',
    }))
    const miss = checkSynonymCoverage(
      'en/a1.json',
      pack({ lang: 'en', cefr: 'a1', lemmas }),
    )
    expect(miss.error).toMatch(/below 80%/)
  })
})

describe('packs:check C1/C2 synonyms', () => {
  test('warns below 70% but fails only near 0', () => {
    const lemmas = Array.from({ length: 10 }, (_, i) => ({
      word: `W${i}`,
      gloss: 'x',
      ...(i === 0 ? { synonyms: ['alt'] } : {}),
    }))
    const warn = checkSynonymCoverage(
      'en/c1.json',
      pack({ lang: 'en', cefr: 'c1', lemmas }),
    )
    expect(warn.error).toBeNull()
    expect(warn.warn).toMatch(/< 70%/)

    const broken = checkSynonymCoverage(
      'en/c1.json',
      pack({
        lang: 'en',
        cefr: 'c1',
        lemmas: Array.from({ length: 20 }, (_, i) => ({ word: `W${i}`, gloss: 'x' })),
      }),
    )
    expect(broken.error).toMatch(/broken/)
    expect(broken.warn).toBeNull()
  })
})

describe('packs:check B2 synonym warn (#140)', () => {
  test('warns at 69%, does not error at 0%, and is quiet at 70%', () => {
    const at69 = Array.from({ length: 100 }, (_, i) => ({
      word: `W${i}`,
      gloss: 'x',
      ...(i < 69 ? { synonyms: ['alt'] } : {}),
    }))
    const warn = checkSynonymCoverage(
      'en/b2.json',
      pack({ lang: 'en', cefr: 'b2', lemmas: at69 }),
    )
    expect(warn.error).toBeNull()
    expect(warn.warn).toMatch(/69% < 70%/)

    const at0 = checkSynonymCoverage(
      'en/b2.json',
      pack({
        lang: 'en',
        cefr: 'b2',
        lemmas: Array.from({ length: 10 }, (_, i) => ({ word: `W${i}`, gloss: 'x' })),
      }),
    )
    expect(at0.error).toBeNull()
    expect(at0.warn).toMatch(/< 70%/)

    const at70 = Array.from({ length: 10 }, (_, i) => ({
      word: `W${i}`,
      gloss: 'x',
      ...(i < 7 ? { synonyms: ['alt'] } : {}),
    }))
    const ok = checkSynonymCoverage(
      'en/b2.json',
      pack({ lang: 'en', cefr: 'b2', lemmas: at70 }),
    )
    expect(ok.error).toBeNull()
    expect(ok.warn).toBeNull()
  })
})


describe('packs:check hint ceiling enforcement (#50/#52/#54/#53/#51/#146)', () => {
  test('enforces en/a1–c2; a harder token fails en/b2; a C2 token does not fail en/c2', () => {
    const snapshots = [
      {
        rel: 'en/a1.json',
        pack: pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [{ word: 'AFRAID', gloss: 'Feeling scared.', synonyms: ['scared'] }],
        }),
      },
      {
        rel: 'en/a2.json',
        pack: pack({
          lang: 'en',
          cefr: 'a2',
          lemmas: [{ word: 'SCARE', gloss: 'to frighten' }],
        }),
      },
      {
        rel: 'en/b1.json',
        pack: pack({
          lang: 'en',
          cefr: 'b1',
          lemmas: [{ word: 'ALARM', gloss: 'a sudden serious warning signal' }],
        }),
      },
      {
        rel: 'en/b2.json',
        pack: pack({
          lang: 'en',
          cefr: 'b2',
          lemmas: [{ word: 'FRIGHTEN', gloss: 'to terrify' }],
        }),
      },
      {
        rel: 'en/c2.json',
        pack: pack({
          lang: 'en',
          cefr: 'c2',
          lemmas: [{ word: 'TERRIFY', gloss: 'to terrify' }],
        }),
      },
    ]
    const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)
    const stemCache = {
      en: new Map([['SCARED', ['SCARE']]]),
      de: new Map(),
      es: new Map(),
      pt: new Map(),
    }
    const enTags = new Map<string, string>([
      ['FRIGHTEN', 'c1'],
      ['TERRIFY', 'c1'],
      ['SUDDEN', 'b2'],
      ['SERIOUS', 'b2'],
      ['WARNING', 'b2'],
      ['SIGNAL', 'b2'],
    ])
    const a1 = checkHintCeiling(
      'en/a1.json',
      snapshots[0]!.pack,
      lemmaEasiestByLang,
      stemCache,
      enTags,
    )
    expect(a1.length).toBeGreaterThan(0)
    expect(a1[0]).toMatch(/hint ceiling/)
    const a2 = checkHintCeiling(
      'en/a2.json',
      snapshots[1]!.pack,
      lemmaEasiestByLang,
      stemCache,
      enTags,
    )
    expect(a2.length).toBeGreaterThan(0)
    expect(a2[0]).toMatch(/hint ceiling/)
    const b1 = checkHintCeiling(
      'en/b1.json',
      snapshots[2]!.pack,
      lemmaEasiestByLang,
      stemCache,
      enTags,
    )
    expect(b1.length).toBeGreaterThan(0)
    expect(b1[0]).toMatch(/hint ceiling/)
    const b2 = checkHintCeiling(
      'en/b2.json',
      snapshots[3]!.pack,
      lemmaEasiestByLang,
      stemCache,
      enTags,
    )
    expect(b2.length).toBeGreaterThan(0)
    expect(b2[0]).toMatch(/hint ceiling/)
    const c2 = checkHintCeiling(
      'en/c2.json',
      snapshots[4]!.pack,
      lemmaEasiestByLang,
      stemCache,
      enTags,
    )
    expect(c2).toEqual([])
    expect(isHintCeilingEnforcedRel('en/b2.json')).toBe(true)
    expect(isHintCeilingEnforcedRel('en/c2.json')).toBe(true)
    expect(isHintCeilingEnforcedRel('en/a1.json')).toBe(true)
  })

  test('enforces de/a1–c2; a harder token fails de/b2; a C2 token does not fail de/c2', () => {
    const snapshots = [
      {
        rel: 'de/a1.json',
        pack: pack({
          lang: 'de',
          cefr: 'a1',
          lemmas: [{ word: 'TISCH', gloss: 'Ein Möbel zum Essen.', synonyms: ['Möbel'] }],
        }),
      },
      {
        rel: 'de/a2.json',
        pack: pack({
          lang: 'de',
          cefr: 'a2',
          lemmas: [{ word: 'SACHE', gloss: 'Ein Gegenstand oder eine Angelegenheit.' }],
        }),
      },
      {
        rel: 'de/b1.json',
        pack: pack({
          lang: 'de',
          cefr: 'b1',
          lemmas: [{ word: 'ERFOLG', gloss: 'Ein Triumph nach Anstrengung.' }],
        }),
      },
      {
        rel: 'de/b2.json',
        pack: pack({
          lang: 'de',
          cefr: 'b2',
          lemmas: [
            { word: 'MÖBEL', gloss: 'Eine Nuance' },
            { word: 'GEGENSTAND', gloss: 'x' },
            { word: 'ANGELEGENHEIT', gloss: 'x' },
            { word: 'TRIUMPH', gloss: 'x' },
            { word: 'ANSTRENGUNG', gloss: 'x' },
          ],
        }),
      },
      {
        rel: 'de/c1.json',
        pack: pack({
          lang: 'de',
          cefr: 'c1',
          lemmas: [{ word: 'NUANCE', gloss: 'x' }],
        }),
      },
      {
        rel: 'de/c2.json',
        pack: pack({
          lang: 'de',
          cefr: 'c2',
          lemmas: [{ word: 'HÖHEPUNKT', gloss: 'ein Höhepunkt' }],
        }),
      },
    ]
    const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)
    const stemCache = {
      en: new Map(),
      de: new Map(),
      es: new Map(),
      pt: new Map(),
    }
    const a1 = checkHintCeiling(
      'de/a1.json',
      snapshots[0]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(a1.length).toBeGreaterThan(0)
    expect(a1[0]).toMatch(/hint ceiling/)
    const a2 = checkHintCeiling(
      'de/a2.json',
      snapshots[1]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(a2.length).toBeGreaterThan(0)
    expect(a2[0]).toMatch(/hint ceiling/)
    const b1 = checkHintCeiling(
      'de/b1.json',
      snapshots[2]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(b1.length).toBeGreaterThan(0)
    expect(b1[0]).toMatch(/hint ceiling/)
    const b2 = checkHintCeiling(
      'de/b2.json',
      snapshots[3]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(b2.length).toBeGreaterThan(0)
    expect(b2[0]).toMatch(/hint ceiling/)
    const c2 = checkHintCeiling(
      'de/c2.json',
      snapshots[5]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(c2).toEqual([])
  })

  test('enforces pt/a1–c2; a harder token fails pt/b2; a C2 token does not fail pt/c2', () => {
    const snapshots = [
      {
        rel: 'pt/a1.json',
        pack: pack({
          lang: 'pt',
          cefr: 'a1',
          lemmas: [{ word: 'CASA', gloss: 'Um conjunto de paredes.', synonyms: ['conjunto'] }],
        }),
      },
      {
        rel: 'pt/a2.json',
        pack: pack({
          lang: 'pt',
          cefr: 'a2',
          lemmas: [{ word: 'IGUAL', gloss: 'Com a mesma qualidade.' }],
        }),
      },
      {
        rel: 'pt/b1.json',
        pack: pack({
          lang: 'pt',
          cefr: 'b1',
          lemmas: [{ word: 'TAREFA', gloss: 'Uma atividade relativa ao trabalho.' }],
        }),
      },
      {
        rel: 'pt/b2.json',
        pack: pack({
          lang: 'pt',
          cefr: 'b2',
          lemmas: [
            { word: 'CONJUNTO', gloss: 'Uma nuance' },
            { word: 'QUALIDADE', gloss: 'x' },
            { word: 'ATIVIDADE', gloss: 'x' },
            { word: 'RELATIVO', gloss: 'x' },
            { word: 'PAREDES', gloss: 'x' },
          ],
        }),
      },
      {
        rel: 'pt/c1.json',
        pack: pack({
          lang: 'pt',
          cefr: 'c1',
          lemmas: [{ word: 'NUANCE', gloss: 'x' }],
        }),
      },
      {
        rel: 'pt/c2.json',
        pack: pack({
          lang: 'pt',
          cefr: 'c2',
          lemmas: [{ word: 'APOGEU', gloss: 'um apogeu' }],
        }),
      },
    ]
    const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)
    const stemCache = {
      en: new Map(),
      de: new Map(),
      es: new Map(),
      pt: new Map(),
    }
    const a1 = checkHintCeiling(
      'pt/a1.json',
      snapshots[0]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(a1.length).toBeGreaterThan(0)
    expect(a1[0]).toMatch(/hint ceiling/)
    const a2 = checkHintCeiling(
      'pt/a2.json',
      snapshots[1]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(a2.length).toBeGreaterThan(0)
    expect(a2[0]).toMatch(/hint ceiling/)
    const b1 = checkHintCeiling(
      'pt/b1.json',
      snapshots[2]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(b1.length).toBeGreaterThan(0)
    expect(b1[0]).toMatch(/hint ceiling/)
    const b2 = checkHintCeiling(
      'pt/b2.json',
      snapshots[3]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(b2.length).toBeGreaterThan(0)
    expect(b2[0]).toMatch(/hint ceiling/)
    const c2 = checkHintCeiling(
      'pt/c2.json',
      snapshots[5]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(c2).toEqual([])
  })


  test('enforces es/a1–c2; a harder token fails es/b2; a C2 token does not fail es/c2', () => {
    const snapshots = [
      {
        rel: 'es/a1.json',
        pack: pack({
          lang: 'es',
          cefr: 'a1',
          lemmas: [{ word: 'CASA', gloss: 'Un edificio donde vive la gente.', synonyms: ['hogar'] }],
        }),
      },
      {
        rel: 'es/a2.json',
        pack: pack({
          lang: 'es',
          cefr: 'a2',
          lemmas: [{ word: 'HOGAR', gloss: 'Un vehículo de la familia.' }],
        }),
      },
      {
        rel: 'es/b1.json',
        pack: pack({
          lang: 'es',
          cefr: 'b1',
          lemmas: [{ word: 'VEHÍCULO', gloss: 'Una prenda para viajar.' }],
        }),
      },
      {
        rel: 'es/b2.json',
        pack: pack({
          lang: 'es',
          cefr: 'b2',
          lemmas: [
            { word: 'EDIFICIO', gloss: 'Una sutileza' },
            { word: 'VEHÍCULO', gloss: 'x' },
            { word: 'PRENDA', gloss: 'x' },
            { word: 'FAMILIA', gloss: 'x' },
          ],
        }),
      },
      {
        rel: 'es/c1.json',
        pack: pack({
          lang: 'es',
          cefr: 'c1',
          lemmas: [{ word: 'SUTILEZA', gloss: 'x' }],
        }),
      },
      {
        rel: 'es/c2.json',
        pack: pack({
          lang: 'es',
          cefr: 'c2',
          lemmas: [{ word: 'MATIZ', gloss: 'un matiz' }],
        }),
      },
    ]
    const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)
    const stemCache = {
      en: new Map(),
      de: new Map(),
      es: new Map(),
      pt: new Map(),
    }
    const a1 = checkHintCeiling(
      'es/a1.json',
      snapshots[0]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(a1.length).toBeGreaterThan(0)
    expect(a1[0]).toMatch(/hint ceiling/)
    const a2 = checkHintCeiling(
      'es/a2.json',
      snapshots[1]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(a2.length).toBeGreaterThan(0)
    expect(a2[0]).toMatch(/hint ceiling/)
    const b1 = checkHintCeiling(
      'es/b1.json',
      snapshots[2]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(b1.length).toBeGreaterThan(0)
    expect(b1[0]).toMatch(/hint ceiling/)
    const b2 = checkHintCeiling(
      'es/b2.json',
      snapshots[3]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(b2.length).toBeGreaterThan(0)
    expect(b2[0]).toMatch(/hint ceiling/)
    const c2 = checkHintCeiling(
      'es/c2.json',
      snapshots[5]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(c2).toEqual([])
  })

  test('de/b2 gloss with a de/c1 lemma fails; a C2 token does not fail de/c2; same gloss fails on a2 (#146)', () => {
    const hardGloss = 'Ein Triumph nach Anstrengung.'
    const snapshots = [
      {
        rel: 'de/a2.json',
        pack: pack({
          lang: 'de',
          cefr: 'a2',
          lemmas: [{ word: 'SACHE', gloss: hardGloss }],
        }),
      },
      {
        rel: 'de/b2.json',
        pack: pack({
          lang: 'de',
          cefr: 'b2',
          lemmas: [{ word: 'ERFOLG', gloss: hardGloss }],
        }),
      },
      {
        rel: 'de/c1.json',
        pack: pack({
          lang: 'de',
          cefr: 'c1',
          lemmas: [
            { word: 'TRIUMPH', gloss: 'x' },
            { word: 'ANSTRENGUNG', gloss: 'x' },
          ],
        }),
      },
      {
        rel: 'de/c2.json',
        pack: pack({
          lang: 'de',
          cefr: 'c2',
          lemmas: [{ word: 'HÖHEPUNKT', gloss: 'ein Höhepunkt' }],
        }),
      },
    ]
    const lemmaEasiestByLang = buildLemmaEasiestByLang(snapshots)
    const stemCache = {
      en: new Map(),
      de: new Map(),
      es: new Map(),
      pt: new Map(),
    }
    const b2 = checkHintCeiling(
      'de/b2.json',
      snapshots[1]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(b2.length).toBeGreaterThan(0)
    expect(b2[0]).toMatch(/hint ceiling/)
    const c2 = checkHintCeiling(
      'de/c2.json',
      snapshots[3]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(c2).toEqual([])
    const a2 = checkHintCeiling(
      'de/a2.json',
      snapshots[0]!.pack,
      lemmaEasiestByLang,
      stemCache,
      null,
    )
    expect(a2.length).toBeGreaterThan(0)
    expect(a2[0]).toMatch(/hint ceiling/)
  })

  test('missing cache path is fail-closed at loader', async () => {
    const { loadEnEasiestCefr } = await import('./hint-ceiling-data')
    const missingPath = path.join(
      tmpdir(),
      `missing-en-easiest-${process.pid}-${Date.now()}.json`,
    )
    expect(() => loadEnEasiestCefr(missingPath)).toThrow(/missing/)
  })
})

describe('packs:check #362 chip language gate', () => {
  beforeAll(() => {
    installFixtureSpellersFromDir()
  })
  afterAll(() => {
    resetDicts()
  })

  test('rejects a pt chip that is not a word of pt (both pt dicts consulted)', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'pt',
          cefr: 'a1',
          lemmas: [{ word: 'HOTEL', gloss: 'um lugar para dormir', synonyms: ['casa', 'drink'] }],
        }),
        'pt/a1.json',
      ),
    ).toThrow(/synonyms\[1\] not a word of pt/)
  })

  test('accepts pt chips whose letter tokens are all pt words (phrase chips included)', () => {
    const p = validatePack(
      pack({
        lang: 'pt',
        cefr: 'a1',
        lemmas: [{ word: 'HOTEL', gloss: 'um lugar para dormir', synonyms: ['casa', 'for casa'] }],
      }),
      'pt/a1.json',
    )
    expect(p.lemmas[0]!.synonyms).toEqual(['casa', 'for casa'])
  })

  test('rejects letter-less "[]" chips in any language', () => {
    expect(() =>
      validatePack(
        pack({
          lang: 'en',
          cefr: 'a1',
          lemmas: [{ word: 'HELLO', gloss: 'a greeting', synonyms: ['[]'] }],
        }),
        'en/a1.json',
      ),
    ).toThrow(/not a word/)
  })
})
