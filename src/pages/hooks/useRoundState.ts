import { useMemo, useRef, useState, useEffect, type RefObject } from 'react'
import {
  TOTAL_LIVES,
  buildInitialCells,
  correctKeysFromCells,
  isPracticeAvailable,
  isWon,
  lemmaIdentity,
  pickDailyLemma,
  pickPracticeLemma,
  isDiacriticHintReady,
  type AccentTeachLine,
  type CellState,
} from '@/engine'
import { getDailyRecord } from '@/lib/daily-record'
import {
  hasPrefillRecorded,
  historySlot,
  markPrefillRecorded,
} from '@/lib/history'
import { recordLearned } from '@/lib/learned'
import {
  isDue,
  listPocketStored,
  removeFromPocket,
  repairPocket,
  type PocketStage,
} from '@/lib/pocket'
import {
  canPlayPocketEntry,
  dailyGateFor,
  findPocketEntryById,
  playableDueEntries,
  pocketEntryLemma,
  pocketOutcomeOnFinish,
} from '@/lib/pocket-play'
import type { TFn } from '@/i18n/use-ui-locale'
import { loadPack } from '@/packs/load'
import type { PackCefr, PackLang, PackLemma } from '@/packs/schema'
import { type PlayMode } from '../types'


type RoundRefSnapshot = {
  cells: CellState[]
  lives: number
  misses: number
  usedWrong: Set<string>
  usedCorrect: Set<string>
  hintUsed: boolean
  finished: 'win' | 'lose' | null
  wordEntry: PackLemma | null
  loading: boolean
  alreadyPlayed: boolean
}

/**
 * Owns all core game state, the roundRef pattern, and the pack load effect.
 * Does NOT own endGame orchestration or pocket/streak side effects — those
 * stay in PlayRound as the composition root (per domain-expert review).
 */
export function useRoundState({
  mode,
  practiceSeed,
  pocketParamId,
  lang,
  cefr,
  dateKey,
  tRef,
  persistDaily,
  recordRound,
}: {
  mode: PlayMode
  practiceSeed: number
  pocketParamId: string | null
  lang: PackLang
  cefr: PackCefr
  dateKey: string
  tRef: RefObject<TFn>
  persistDaily: (result: 'win' | 'lose', entry: PackLemma) => void
  recordRound: (result: 'win' | 'lose', livesLeft: number) => void
}) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [wordEntry, setWordEntry] = useState<PackLemma | null>(null)
  const [cells, setCells] = useState<CellState[]>([])
  const [lives, setLives] = useState(TOTAL_LIVES)
  const [misses, setMisses] = useState(0)
  const [usedWrong, setUsedWrong] = useState<Set<string>>(() => new Set())
  const [usedCorrect, setUsedCorrect] = useState<Set<string>>(() => new Set())
  const [hintUsed, setHintUsed] = useState(false)
  /** ADR 0053 / #295: accent micro-lesson on an accent miss; cleared on the next key/hint. */
  const [teachLine, setTeachLine] = useState<AccentTeachLine | null>(null)
  const [finished, setFinished] = useState<'win' | 'lose' | null>(null)
  /** Practice Reveal lose — EndCard says "Word revealed", not "Out of lives". */
  const [revealedWord, setRevealedWord] = useState(false)
  const [alreadyPlayed, setAlreadyPlayed] = useState(false)
  const [practiceOk, setPracticeOk] = useState(true)
  const [shakeKey, setShakeKey] = useState<string | null>(null)
  const [activePocketId, setActivePocketId] = useState<string | null>(null)
  const [pocketWasDue, setPocketWasDue] = useState(false)
  const [pocketStage, setPocketStage] = useState<PocketStage>(0)
  const [dueReview, setDueReview] = useState<{ id: string; count: number } | null>(
    null,
  )

  const roundRef = useRef<RoundRefSnapshot>({
    cells,
    lives,
    misses,
    usedWrong,
    usedCorrect,
    hintUsed,
    finished,
    wordEntry,
    loading,
    alreadyPlayed,
  })
  // oxlint-disable-next-line react/refs -- latest round snapshot so handlers do not close over a stale render
  roundRef.current = {
    cells,
    lives,
    misses,
    usedWrong,
    usedCorrect,
    hintUsed,
    finished,
    wordEntry,
    loading,
    alreadyPlayed,
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setFinished(null)
    setAlreadyPlayed(false)
    setActivePocketId(null)

    void loadPack(lang, cefr)
      .then((pack) => {
        if (cancelled) return

        setPracticeOk(isPracticeAvailable(pack.lemmas, dateKey, lang, cefr))

        if (mode === 'daily') {
          const rec = getDailyRecord(lang, cefr)
          if (rec && rec.dateKey === dateKey && rec.completed) {
            setAlreadyPlayed(true)
            setWordEntry({
              word: rec.word,
              gloss: rec.gloss,
              synonyms: rec.synonyms,
              example: rec.example,
              pos: rec.pos,
              ipa: rec.ipa,
              family: rec.family,
            })
            setFinished(rec.won ? 'win' : 'lose')
            setLoading(false)
            return
          }
          const entry = pickDailyLemma(pack.lemmas, dateKey, lang, cefr)
          const initial = buildInitialCells(entry.word, cefr)
          setWordEntry(entry)
          setCells(initial)
          setUsedCorrect(correctKeysFromCells(initial))
          setUsedWrong(new Set())
          setLives(TOTAL_LIVES)
          setMisses(0)
          setHintUsed(false)
          // A1/A2 vowel-prefill can already reveal the whole word (W3).
          if (isWon(initial)) {
            setFinished('win')
            persistDaily('win', entry)
            recordRound('win', TOTAL_LIVES)
          } else {
            setFinished(null)
          }
          setLoading(false)
          return
        }

        if (mode === 'pocket') {
          repairPocket()
          if (!pocketParamId) {
            setWordEntry(null)
            setError(tRef.current('play.pocketLinkInvalid'))
            setLoading(false)
            return
          }
          const slot = listPocketStored(lang, cefr)
          const pocketEntry = findPocketEntryById(slot, pocketParamId)
          if (!pocketEntry) {
            setWordEntry(null)
            setError(tRef.current('play.pocketWordGone'))
            setLoading(false)
            return
          }
          const daily = pickDailyLemma(pack.lemmas, dateKey, lang, cefr)
          const rec = getDailyRecord(lang, cefr)
          const dailyCompleted =
            rec && rec.dateKey === dateKey && rec.completed
              ? { won: rec.won, word: rec.word }
              : null
          if (
            !canPlayPocketEntry(pocketEntry.word, {
              dateKey,
              dailyWord: daily.word,
              dailyCompleted,
            })
          ) {
            setWordEntry(null)
            const wonTodayDaily =
              Boolean(dailyCompleted?.won) &&
              lemmaIdentity(pocketEntry.word) === lemmaIdentity(daily.word)
            setError(
              wonTodayDaily
                ? tRef.current('play.pocketDailyWon')
                : tRef.current('play.pocketDailyNotReady'),
            )
            setLoading(false)
            return
          }
          // ADR 0055 / #318: pocket storage stays word+gloss — join the loaded
          // pack by lemmaIdentity so the retry EndCard shows the pack extras.
          const entry = pocketEntryLemma(pocketEntry, pack.lemmas)
          const initial = buildInitialCells(entry.word, cefr)
          setActivePocketId(pocketEntry.id)
          setPocketWasDue(isDue(pocketEntry, dateKey))
          setPocketStage(pocketEntry.stage)
          setWordEntry(entry)
          setCells(initial)
          setUsedCorrect(correctKeysFromCells(initial))
          setUsedWrong(new Set())
          setLives(TOTAL_LIVES)
          setMisses(0)
          setHintUsed(false)
          // Prefill win still clears pocket — never recordDailyWin.
          if (isWon(initial)) {
            setFinished('win')
            recordLearned(historySlot(lang, cefr), pocketEntry.word)
            if (
              pocketOutcomeOnFinish(
                true,
                isDue(pocketEntry, dateKey),
                pocketEntry.stage,
                Date.now(),
              ).type === 'remove'
            ) {
              if (removeFromPocket(pocketEntry.id) === null) {
                setError(tRef.current('play.couldNotUpdatePocket'))
              }
            }
          } else {
            setFinished(null)
          }
          setLoading(false)
          return
        }

        const entry = pickPracticeLemma(
          pack.lemmas,
          dateKey,
          lang,
          cefr,
          practiceSeed,
        )
        if (!entry) {
          setWordEntry(null)
          setError(null)
          setLoading(false)
          return
        }
        const daily = pickDailyLemma(pack.lemmas, dateKey, lang, cefr)
        const due = playableDueEntries(
          listPocketStored(lang, cefr),
          dateKey,
          dailyGateFor(dateKey, daily.word, getDailyRecord(lang, cefr)),
        )
        setDueReview(due.length > 0 ? { id: due[0]!.id, count: due.length } : null)
        const initial = buildInitialCells(entry.word, cefr)
        setWordEntry(entry)
        setCells(initial)
        setUsedCorrect(correctKeysFromCells(initial))
        setUsedWrong(new Set())
        setLives(TOTAL_LIVES)
        setMisses(0)
        setHintUsed(false)
        const prefillWon = isWon(initial)
        setFinished(prefillWon ? 'win' : null)
        if (prefillWon) {
          const slot = historySlot(lang, cefr)
          if (!hasPrefillRecorded(slot, practiceSeed, dateKey)) {
            recordRound('win', TOTAL_LIVES)
            markPrefillRecorded(slot, practiceSeed, dateKey)
          }
        }
        setLoading(false)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : tRef.current('play.loadFailed'))
        setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [dateKey, lang, cefr, mode, practiceSeed, pocketParamId, persistDaily, recordRound, tRef])

  const showHint = useMemo(() => {
    if (!wordEntry) return false
    return isDiacriticHintReady(cells, wordEntry.word, misses, {
      hintUsed,
      finished: Boolean(finished),
    })
  }, [misses, cells, wordEntry, hintUsed, finished])

  return {
    loading,
    setLoading,
    error,
    setError,
    wordEntry,
    setWordEntry,
    cells,
    setCells,
    lives,
    setLives,
    misses,
    setMisses,
    usedWrong,
    setUsedWrong,
    usedCorrect,
    setUsedCorrect,
    hintUsed,
    setHintUsed,
    teachLine,
    setTeachLine,
    finished,
    setFinished,
    revealedWord,
    setRevealedWord,
    alreadyPlayed,
    setAlreadyPlayed,
    practiceOk,
    setPracticeOk,
    shakeKey,
    setShakeKey,
    activePocketId,
    setActivePocketId,
    pocketWasDue,
    setPocketWasDue,
    pocketStage,
    setPocketStage,
    dueReview,
    setDueReview,
    roundRef,
    showHint,
  }
}
