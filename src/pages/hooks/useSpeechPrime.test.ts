import { describe, expect, test } from 'bun:test'

async function hookSrc(name: string): Promise<string> {
  return Bun.file(new URL(`./${name}`, import.meta.url)).text()
}

async function playSrc(): Promise<string> {
  return Bun.file(new URL('../Play.tsx', import.meta.url)).text()
}

describe('useSpeechPrime hook (#443)', () => {
  test('hook file exists and exports useSpeechPrime', async () => {
    const src = await hookSrc('useSpeechPrime.ts')
    expect(src).toContain('export function useSpeechPrime')
  })

  test('primes speech voices on mount for non-pocket modes', async () => {
    const src = await hookSrc('useSpeechPrime.ts')
    expect(src).toContain('primeSpeechVoices()')
    expect(src).toContain("from '@/lib/speech'")
    expect(src).toContain("mode === 'pocket'")
  })

  test('registers pointerdown listener with capture for unlock gesture', async () => {
    const src = await hookSrc('useSpeechPrime.ts')
    expect(src).toContain("addEventListener('pointerdown'")
    expect(src).toContain('unlockSpeechGesture()')
    expect(src).toContain("closest('[data-endcard-speak]')")
  })

  test('latches speechGestureRef only after unlock succeeds', async () => {
    const src = await hookSrc('useSpeechPrime.ts')
    expect(src).toContain('speechGestureRef')
    expect(src).toContain('if (unlockSpeechGesture())')
    const latchAt = src.indexOf('speechGestureRef.current = true')
    const unlockAt = src.indexOf('if (unlockSpeechGesture())')
    expect(latchAt).toBeGreaterThan(unlockAt)
  })

  test('cleans up pointerdown listener on unmount', async () => {
    const src = await hookSrc('useSpeechPrime.ts')
    expect(src).toContain("removeEventListener('pointerdown'")
  })

  test('Play.tsx imports and uses useSpeechPrime', async () => {
    const src = await playSrc()
    expect(src).toContain("from './hooks/useSpeechPrime'")
    expect(src).toContain('useSpeechPrime(')
  })

  test('Play.tsx no longer contains inline speech prime effect', async () => {
    const src = await playSrc()
    // The inline useEffect with primeSpeechVoices + pointerdown should be gone from PlayRound
    const roundAt = src.indexOf('function PlayRound(')
    const endAt = src.indexOf('function DoneDaily(')
    const round = src.slice(roundAt, endAt)
    expect(round).not.toContain("document.addEventListener('pointerdown'")
    expect(round).not.toContain('speechGestureRef = useRef')
  })
})
