import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'

/**
 * ADR 0053 / #75 AT-3: accent-miss teaching e2e.
 * The clock is pinned per test so the seeded daily word is deterministic:
 * - 2027-02-17 es/a1 = VERSIÓN → press O (base of hidden Ó): forgiven, life kept
 * - 2026-10-03 es/b1 = CAMPAÑA  → press N (base of hidden Ñ): counted, life lost
 * - 2026-11-27 en/a1 = NICE     → press Q: plain miss, no teach line (EN unchanged)
 * (ADR 0058: growing es packs shifts the hash%n daily pick per date — #331;
 *  re-pinned to 2026-10-03 after the #410 es/b1 grow made 2026-11-20 pick
 *  CHAQUETA, which has no hidden accent; re-pinned to 2027-02-17 after the
 *  #423 gap-closing es/a1 grow (992→999) made 2026-11-27 pick RESPETAR,
 *  which has no hidden accent.)
 */

type Lang = 'en' | 'es'
type Cefr = 'a1' | 'b1'

/** Same FNV-1a as src/engine/daily.ts — keep the e2e off the app alias graph. */
function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function dailyWord(lang: Lang, cefr: Cefr, iso: string): string {
  const date = new Date(iso)
  const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const pack = JSON.parse(
    readFileSync(new URL(`../public/packs/${lang}/${cefr}.json`, import.meta.url), 'utf8'),
  ) as { lemmas: { word: string }[] }
  return pack.lemmas[hashString(`${dateKey}|${lang}|${cefr}`) % pack.lemmas.length]!.word
}

async function seed(page: Page, lang: Lang, cefr: Cefr, iso: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.setFixedTime(new Date(iso))
  await page.addInitScript(
    (prefs) => {
      localStorage.setItem('hiato.prefs', JSON.stringify(prefs))
    },
    { lang, cefr },
  )
  await page.goto('/play?mode=daily')
  await expect(page.locator('[data-letter-pad]:visible').first()).toBeVisible()
}

async function pressKey(page: Page, letter: string) {
  const key = page
    .locator('[data-letter-pad]:visible button')
    .filter({ hasText: new RegExp(`^${letter}$`) })
    .first()
  await expect(key).toBeEnabled()
  await key.click()
}

const teachLine = (page: Page) => page.locator('p[role="status"]')
const lives = (page: Page) =>
  page.locator('[role="status"][aria-label$="lives remaining"]')

test('ES A1: accent miss explains the accent and keeps the life', async ({ page }) => {
  const iso = '2027-02-17T12:00:00'
  await seed(page, 'es', 'a1', iso)
  expect(dailyWord('es', 'a1', iso)).toBe('VERSIÓN')

  await pressKey(page, 'O') // base of the hidden Ó

  // #295: forgiven at A1 — the line carries the explicit life-kept cue
  await expect(teachLine(page)).toHaveText(
    'Ó: O with an acute accent, the stress is on this vowel — life kept',
  )
  await expect(lives(page)).toHaveAttribute('aria-label', '6 lives remaining')
})

test('ES B1: accent miss explains the accent and costs a life', async ({ page }) => {
  const iso = '2026-10-03T12:00:00'
  await seed(page, 'es', 'b1', iso)
  expect(dailyWord('es', 'b1', iso)).toBe('CAMPAÑA')

  await pressKey(page, 'N') // base of the hidden Ñ

  await expect(teachLine(page)).toHaveText('Ñ: N with a tilde, sounds like "ny"')
  await expect(lives(page)).toHaveAttribute('aria-label', '5 lives remaining')
})

test('EN A1: plain miss shows no teach line and costs a life (English packs unchanged)', async ({ page }) => {
  const iso = '2026-11-27T12:00:00'
  await seed(page, 'en', 'a1', iso)
  expect(dailyWord('en', 'a1', iso)).toBe('NICE')

  await pressKey(page, 'Q') // not in NICE

  await expect(teachLine(page)).toHaveCount(0)
  await expect(lives(page)).toHaveAttribute('aria-label', '5 lives remaining')
})

test('ES B1 short-landscape: a final losing accent miss keeps the teach line perceivable in the EndCard (#295)', async ({ page }) => {
  // short-land = landscape with max-height 500px; 844x390 qualifies (#209)
  await page.setViewportSize({ width: 844, height: 390 })
  const iso = '2026-10-03T12:00:00'
  await seed(page, 'es', 'b1', iso)
  expect(dailyWord('es', 'b1', iso)).toBe('CAMPAÑA')

  for (const letter of ['Q', 'W', 'S', 'F', 'G']) await pressKey(page, letter) // 5 plain misses: 6→1 lives
  await pressKey(page, 'N') // accent miss at B1: counted, 1→0, round lost

  // the grid wrapper is short-land:hidden on finish — the line must survive inside the EndCard
  await expect(teachLine(page)).toHaveText('Ñ: N with a tilde, sounds like "ny"')
  await expect(teachLine(page)).toBeVisible()
  await expect(lives(page)).toHaveAttribute('aria-label', '0 lives remaining')
})
