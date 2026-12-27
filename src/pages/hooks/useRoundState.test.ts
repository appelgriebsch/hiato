import { describe, expect, test } from 'bun:test'

async function hookSrc(name: string): Promise<string> {
  return Bun.file(new URL(`./${name}`, import.meta.url)).text()
}

async function playSrc(): Promise<string> {
  return Bun.file(new URL('../Play.tsx', import.meta.url)).text()
}

describe('useRoundState hook (#445)', () => {
  test('hook file exists and exports useRoundState', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('export function useRoundState')
  })

  test('owns core game state (cells, lives, misses, usedWrong, usedCorrect)', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('cells')
    expect(src).toContain('lives')
    expect(src).toContain('misses')
    expect(src).toContain('usedWrong')
    expect(src).toContain('usedCorrect')
  })

  test('owns round state (hintUsed, finished, wordEntry, loading, error)', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('hintUsed')
    expect(src).toContain('finished')
    expect(src).toContain('wordEntry')
    expect(src).toContain('loading')
    expect(src).toContain('error')
  })

  test('owns roundRef pattern with oxlint-disable comment', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('roundRef')
    expect(src).toContain('oxlint-disable-next-line react/refs')
  })

  test('owns load effect with pack loading and mode routing', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('loadPack')
    expect(src).toContain("mode === 'daily'")
    expect(src).toContain("mode === 'pocket'")
    expect(src).toContain('pickDailyLemma')
    expect(src).toContain('pickPracticeLemma')
  })

  test('owns showHint memo', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('showHint')
    expect(src).toContain('isDiacriticHintReady')
    expect(src).toContain('useMemo')
  })

  test('accepts dateKey as parameter (created in PlayRound to avoid circular deps)', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('dateKey')
    expect(src).toContain('dateKey: string')
  })

  test('owns pocket round state (activePocketId, pocketWasDue, pocketStage, dueReview)', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('activePocketId')
    expect(src).toContain('pocketWasDue')
    expect(src).toContain('pocketStage')
    expect(src).toContain('dueReview')
  })

  test('owns practice state (practiceOk, revealedWord, alreadyPlayed)', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('practiceOk')
    expect(src).toContain('revealedWord')
    expect(src).toContain('alreadyPlayed')
  })

  test('owns teachLine and shakeKey state', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('teachLine')
    expect(src).toContain('shakeKey')
  })

  test('accepts persistDaily and recordRound as parameters', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('persistDaily')
    expect(src).toContain('recordRound')
  })

  test('returns state setters needed by endGame orchestrator', async () => {
    const src = await hookSrc('useRoundState.ts')
    expect(src).toContain('setFinished')
    expect(src).toContain('setActivePocketId')
    expect(src).toContain('return')
  })

  test('Play.tsx imports and uses useRoundState', async () => {
    const src = await playSrc()
    expect(src).toContain("from './hooks/useRoundState'")
    expect(src).toContain('useRoundState(')
  })

  test('PlayRound no longer contains inline game state declarations', async () => {
    const src = await playSrc()
    const roundAt = src.indexOf('function PlayRound(')
    const endAt = src.indexOf('function DoneDaily(')
    const round = src.slice(roundAt, endAt)
    expect(round).not.toContain('const [cells, setCells] = useState')
    expect(round).not.toContain('const [lives, setLives] = useState')
    expect(round).not.toContain('const roundRef = useRef')
    // dateKey stays in PlayRound to avoid circular deps between hooks
  })
})
