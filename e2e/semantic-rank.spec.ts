import { expect, test, type Page } from '@playwright/test'

/**
 * Mid-range phone proxy for one Semantic rank (#415): 6k × 128 int8 dots
 * plus a sort, under 4× CPU throttle. The matrix is synthetic and the same
 * shape as a shipped language file. No answer text is rendered.
 *
 * ponytail: Desktop Chromium at 4× is not a handset. Replace this when Semantic ranking is real UI.
 */
async function timeRank(page: Page): Promise<{ ms: number; top: number }> {
  return page.evaluate(() => {
    const rows = 6000
    const dims = 128
    const data = new Int8Array(rows * dims)
    let state = 415
    for (let i = 0; i < data.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      data[i] = (state & 255) - 128
    }
    const started = performance.now()
    const scores = new Float64Array(rows)
    const query = 0
    for (let row = 0; row < rows; row++) {
      let dot = 0
      const a = query * dims
      const b = row * dims
      for (let col = 0; col < dims; col++) dot += data[a + col]! * data[b + col]!
      scores[row] = dot
    }
    const order = Array.from({ length: rows }, (_, i) => i)
    order.sort((a, b) => scores[b]! - scores[a]! || a - b)
    return { ms: performance.now() - started, top: order[0]! }
  })
}

test('one int8 rank stays within 50ms at 4× CPU', async ({ page }) => {
  // Throttle after navigation. A 4× rate on the document load can burn the
  // test timeout before the rank loop starts.
  await page.goto('/')
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await timeRank(page)
  const open = await timeRank(page)
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  const slow = await timeRank(page)
  console.log(`semantic rank ${slow.ms.toFixed(2)} ms at 4× CPU, ${open.ms.toFixed(2)} ms at 1×`)
  expect(slow.ms).toBeLessThanOrEqual(50)
  expect(slow.ms).toBeGreaterThan(open.ms * 1.5)
  expect(slow.top).toBeGreaterThanOrEqual(0)
})
