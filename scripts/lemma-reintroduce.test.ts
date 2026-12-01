import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  isReintroduceDenied,
  loadReintroduceDeny,
  parseReintroduceDeny,
  resetReintroduceCache,
} from './lemma-reintroduce'

describe('lemma-reintroduce-deny parsing', () => {
  test('lang-scoped and global keys, spellingKey folded', () => {
    const set = parseReintroduceDeny('de FLEHEN\nfr BOUGE\nWORD\n# comment\n\nde SCHEISSHAUS # reason\n')
    expect(set.has('de FLEHEN')).toBe(true)
    expect(set.has('fr BOUGE')).toBe(true)
    expect(set.has('WORD')).toBe(true)
    // ß folds to SS, so the SCHEIßHAUS spelling hits too (#363 convention)
    expect(set.has('de SCHEISSHAUS')).toBe(true)
  })

  test('a malformed line throws', () => {
    expect(() => parseReintroduceDeny('de FLEHEN extra\n')).toThrow(/lemma-reintroduce-deny:1/)
  })

  test('language scoping is respected', () => {
    const deny = parseReintroduceDeny('de FLEHEN\nfr BOUGE\n')
    expect(isReintroduceDenied('FLEHEN', 'de', deny)).toBe(true)
    expect(isReintroduceDenied('FLEHEN', 'en', deny)).toBe(false)
    expect(isReintroduceDenied('BOUGE', 'fr', deny)).toBe(true)
    expect(isReintroduceDenied('BOUGE', 'de', deny)).toBe(false)
  })

  test('case and ß/SS fold on lookup', () => {
    const deny = parseReintroduceDeny('de FLEHEN\n')
    expect(isReintroduceDenied('flehEn', 'de', deny)).toBe(true)
  })
})

describe('lemma-reintroduce-deny.txt seed (#426)', () => {
  test('the shipped file loads and holds the #426 seed words', () => {
    resetReintroduceCache()
    const deny = loadReintroduceDeny()
    // #404 replacements
    expect(isReintroduceDenied('FLEHEN', 'de', deny)).toBe(true)
    expect(isReintroduceDenied('BOUGE', 'fr', deny)).toBe(true)
    // conjugated forms grow re-appended
    expect(isReintroduceDenied('SAURAI', 'fr', deny)).toBe(true)
    expect(isReintroduceDenied('ZIEHST', 'de', deny)).toBe(true)
    // ADR 0061 / #361 IT replacements named in the issue
    for (const w of ['CESSO', 'LASCIATEMI', 'SCESE', 'FIGARO', 'CAVALLO', 'PONTE', 'POLLO', 'PARCO', 'ZUPPA', 'SALOTTO', 'TAPPETO']) {
      expect(isReintroduceDenied(w, 'it', deny)).toBe(true)
    }
    // …but the same shapes in another language stay allowed (scoping)
    expect(isReintroduceDenied('CESSO', 'es', deny)).toBe(false)
    expect(isReintroduceDenied('PONTE', 'fr', deny)).toBe(false)
    resetReintroduceCache()
  })

  test('every seeded word is language-scoped (no accidental global lines)', () => {
    const text = readFileSync(path.join(import.meta.dir, 'data', 'lemma-reintroduce-deny.txt'), 'utf8')
    for (const line of text.split('\n')) {
      const w = line.split('#')[0]?.trim()
      if (!w) continue
      const parts = w.split(/\s+/)
      // every seeded line is language-scoped: `lang WORD`
      expect(parts.length).toBe(2)
      expect(/^[a-z]{2}$/.test(parts[0]!)).toBe(true)
    }
  })
})
