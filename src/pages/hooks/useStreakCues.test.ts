import { describe, expect, test } from 'bun:test'

async function hookSrc(name: string): Promise<string> {
  return Bun.file(new URL(`./${name}`, import.meta.url)).text()
}

async function playSrc(): Promise<string> {
  return Bun.file(new URL('../Play.tsx', import.meta.url)).text()
}

describe('useStreakCues hook (#444)', () => {
  test('hook file exists and exports useStreakCues', async () => {
    const src = await hookSrc('useStreakCues.ts')
    expect(src).toContain('export function useStreakCues')
  })

  test('owns streak, freezes, streakPulse state', async () => {
    const src = await hookSrc('useStreakCues.ts')
    expect(src).toContain('streak')
    expect(src).toContain('freezes')
    expect(src).toContain('streakPulse')
    expect(src).toContain('useState')
  })

  test('owns streakTimers ref and cleanup effect', async () => {
    const src = await hookSrc('useStreakCues.ts')
    expect(src).toContain('streakTimers')
    expect(src).toContain('clearTimeout')
    expect(src).toContain('useEffect')
  })

  test('exports persistDaily callback with streak recording and sound cues', async () => {
    const src = await hookSrc('useStreakCues.ts')
    expect(src).toContain('persistDaily')
    expect(src).toContain('recordDailyWin')
    expect(src).toContain("playCue('streak')")
    expect(src).toContain("playCue('freeze')")
    expect(src).toContain('setDailyRecord')
  })

  test('exports recordRound callback for history recording', async () => {
    const src = await hookSrc('useStreakCues.ts')
    expect(src).toContain('recordRound')
    expect(src).toContain('recordRoundFor')
    expect(src).toContain('historySlot')
  })

  test('includes streak persistence effect on mount', async () => {
    const src = await hookSrc('useStreakCues.ts')
    expect(src).toContain('ensureStreakPersisted')
    expect(src).toContain('getStreakCount')
  })

  test('Play.tsx imports and uses useStreakCues', async () => {
    const src = await playSrc()
    expect(src).toContain("from './hooks/useStreakCues'")
    expect(src).toContain('useStreakCues(')
  })

  test('PlayRound no longer contains inline persistDaily or recordRound', async () => {
    const src = await playSrc()
    const roundAt = src.indexOf('function PlayRound(')
    const endAt = src.indexOf('function DoneDaily(')
    const round = src.slice(roundAt, endAt)
    expect(round).not.toContain('const persistDaily = useCallback')
    expect(round).not.toContain('const recordRound = useCallback')
    expect(round).not.toContain('streakTimers = useRef')
  })
})
