import { useCallback, useEffect, useRef, useState } from 'react'
import { setDailyRecord } from '@/lib/daily-record'
import { historySlot, recordRoundFor } from '@/lib/history'
import { recordLearned } from '@/lib/learned'
import { playCue } from '@/lib/sound'
import {
  ensureStreakPersisted,
  getStreak,
  getStreakCount,
  recordDailyWin,
} from '@/lib/streaks'
import type { PackCefr, PackLang, PackLemma } from '@/packs/schema'

type PlayMode = 'daily' | 'practice' | 'pocket'

/**
 * Owns streak state, persistence, and sound cues for daily rounds.
 * Called BY PlayRound's endGame orchestrator — does not own endGame itself.
 */
export function useStreakCues({
  lang,
  cefr,
  dateKey,
  mode,
}: {
  lang: PackLang
  cefr: PackCefr
  dateKey: string
  mode: PlayMode
}) {
  const [streak, setStreak] = useState(0)
  const [freezes, setFreezes] = useState(0)
  const [streakPulse, setStreakPulse] = useState(false)
  const streakTimers = useRef<number[]>([])

  useEffect(() => {
    const next = ensureStreakPersisted(lang, cefr, dateKey)
    setStreak(getStreakCount(lang, cefr, dateKey))
    setFreezes(next.freezes)
  }, [lang, cefr, dateKey])

  useEffect(
    () => () => {
      for (const id of streakTimers.current) window.clearTimeout(id)
    },
    [],
  )

  const persistDaily = useCallback(
    (result: 'win' | 'lose', entry: PackLemma) => {
      if (!lang || !cefr) return
      if (result === 'win') {
        const prev = getStreak(lang, cefr, dateKey)
        const next = recordDailyWin(lang, cefr, dateKey)
        recordLearned(historySlot(lang, cefr), entry.word)
        setStreak(next.count)
        setFreezes(next.freezes)
        // Cues only when this win raised the count. The chip starts at 0, so a
        // mount effect would bling every visit. Streak waits out the 450ms win
        // arpeggio; a freeze earned on that same win waits out the streak bling,
        // because a new cue cuts the one that is playing.
        for (const id of streakTimers.current) window.clearTimeout(id)
        const timers: number[] = []
        if (next.count > prev.count) {
          setStreakPulse(true)
          timers.push(
            window.setTimeout(() => setStreakPulse(false), 440),
            window.setTimeout(() => playCue('streak'), 460),
          )
        }
        if (next.freezes > prev.freezes) {
          const afterStreak = next.count > prev.count ? 590 : 0
          timers.push(window.setTimeout(() => playCue('freeze'), afterStreak))
        }
        streakTimers.current = timers
      } else {
        setStreak(getStreakCount(lang, cefr, dateKey))
        setFreezes(getStreak(lang, cefr, dateKey).freezes)
      }
      setDailyRecord({
        dateKey,
        lang,
        cefr,
        word: entry.word,
        gloss: entry.gloss,
        synonyms: entry.synonyms,
        example: entry.example,
        pos: entry.pos,
        ipa: entry.ipa,
        family: entry.family,
        won: result === 'win',
        completed: true,
      })
    },
    [lang, cefr, dateKey],
  )

  const recordRound = useCallback(
    (result: 'win' | 'lose', livesLeft: number) => {
      recordRoundFor(historySlot(lang, cefr), mode, {
        dateKey,
        won: result === 'win',
        livesLeft,
      })
    },
    [mode, lang, cefr, dateKey],
  )

  return {
    streak,
    freezes,
    streakPulse,
    persistDaily,
    recordRound,
  }
}
