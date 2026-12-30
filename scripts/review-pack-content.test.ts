import { describe, expect, test } from 'bun:test'

async function lemmas(rel: string) {
  const pack = JSON.parse(await Bun.file(new URL(`../public/packs/${rel}.json`, import.meta.url)).text())
  return pack.lemmas as { word: string; pos?: string; synonyms?: string[]; example?: string }[]
}

describe('review shipped Pack regressions', () => {
  test('replaces violent and person-name lemmas in their existing slots', async () => {
    const expected = {
      'fr/a2': { 870: 'BOUSSOLE' },
      'de/b2': { 3: 'FLOCKE' },
      'es/c1': { 128: 'VASALLO', 661: 'TRAMA', 748: 'ABARROTAR' },
      'es/b2': { 76: 'QUICIO', 316: 'LADERA', 936: 'TRONO' },
      'es/c2': { 258: 'CENIT' },
      'pt/b1': { 123: 'HORIZONTE' },
      'pt/b2': { 304: 'VELOSO' },
      'fr/c2': { 18: 'MOSAÏQUE', 23: 'PARCHEMIN', 29: 'NÉBULEUSE', 988: 'VERGER', 996: 'AZIMUT' },
      'fr/c1': { 847: 'QUARTZ' },
    } as const
    for (const [rel, slots] of Object.entries(expected)) {
      const rows = await lemmas(rel)
      for (const [slot, word] of Object.entries(slots)) {
        expect(rows[Number(slot)]?.word).toBe(word)
      }
    }
  })

  test('aligns the reviewed French POS tags and synonym chips with their glosses', async () => {
    const rows = await lemmas('fr/c2')
    expect(rows[32]?.word).toBe('MÉDITE')
    expect(rows[32]?.pos).toBe('verb')
    expect(rows[42]?.word).toBe('WEED')
    expect(rows[42]?.pos).toBe('noun')
    expect(rows[42]?.synonyms).toEqual(['herbe', 'mauvaise herbe'])
    expect(rows[44]?.word).toBe('HAHA')
    expect(rows[44]?.pos).toBe('noun')
    expect(rows[44]?.synonyms).toBeUndefined()
    expect(rows[986]?.word).toBe('VACHER')
    expect(rows[986]?.pos).toBe('noun')
    expect(rows[998]?.word).toBe('PALAZZO')
    expect(rows[998]?.pos).toBe('noun')
  })

  test('removes the reviewed person-name examples', async () => {
    const expected = {
      'fr/c2': [16, 985, 995],
      'pt/c2': [19, 578],
      'fr/b2': [957],
    } as const
    for (const [rel, slots] of Object.entries(expected)) {
      const rows = await lemmas(rel)
      for (const slot of slots) expect(rows[slot]?.example).toBeUndefined()
    }
  })
})
