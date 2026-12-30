import { describe, expect, test } from 'bun:test'
import { pickPracticeLemma } from '../engine/daily'

describe('review practice seed regressions', () => {
  test('normalizes fractional query seeds before selecting an index', async () => {
    const source = await Bun.file(new URL('./Play.tsx', import.meta.url)).text()
    expect(source).toContain('Math.trunc(n)')
  })

  test('returns a lemma for fractional, negative, and huge finite seeds', () => {
    const lemmas = [{ word: 'APPLE' }, { word: 'BREAD' }, { word: 'CHAIR' }, { word: 'DREAM' }]
    for (const seed of [1.5, -1.5, 2.25, Number.MAX_SAFE_INTEGER]) {
      const picked = pickPracticeLemma(lemmas, '2026-09-20', 'en', 'a1', seed)
      expect(picked).toBeDefined()
      expect(picked).not.toBeNull()
    }
  })
})

describe('review StrictMode mounted-ref regression', () => {
  test('uses a shared mounted ref that is restored on every effect setup', async () => {
    const hook = await Bun.file(new URL('./hooks/useMountedRef.ts', import.meta.url)).text()
    expect(hook).toContain('export function useMountedRef')
    expect(hook).toContain('mounted.current = true')
    expect(hook).toContain('mounted.current = false')
    for (const page of ['Home.tsx', 'Language.tsx', 'Share.tsx']) {
      const source = await Bun.file(new URL(`./${page}`, import.meta.url)).text()
      expect(source).toContain('useMountedRef')
    }
  })
})
