import { describe, expect, test } from 'bun:test'
import * as shareUrl from './share-url'

const isColdShareLink = (shareUrl as typeof shareUrl & {
  isColdShareLink?: (hasToken: boolean, state: unknown) => boolean
}).isColdShareLink

describe('review share navigation regressions', () => {
  test('classifies a token URL without navigation state as a cold link', () => {
    expect(isColdShareLink?.(true, null)).toBe(true)
  })

  test('classifies an in-app token navigation with state as internal', () => {
    expect(isColdShareLink?.(true, { from: 'play' })).toBe(false)
    expect(isColdShareLink?.(false, null)).toBe(false)
  })
})
