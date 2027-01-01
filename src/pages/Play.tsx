import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { BrandMark } from '@/components/brand/BrandMark'
import { Layout, TopBar } from '@/components/Layout'
import { OfflineChip } from '@/components/OfflineChip'
import { StreakChip } from '@/components/StreakChip'
import { Keyboard } from '@/components/play/Keyboard'
import { LearnerHint } from '@/components/play/LearnerHint'
import { LetterGrid } from '@/components/play/LetterGrid'
import { Lives } from '@/components/play/Lives'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  TOTAL_LIVES,
  ACCENT_TEACH_FORGIVEN_CUE,
  accentMissTarget,
  accentTeachParts,
  applyGuess,
  correctKeysFromCells,
  graphemeKey,
  hasUnrevealedDiacritic,
  isDiacriticHintMiss,
  isDiacriticHintReady,
  isForgivenAccentMiss,
  isWon,
  localDateKey,
  revealOneDiacritic,
  revealAllCells,
} from '@/engine'
import { getDailyRecord } from '@/lib/daily-record'
import { historySlot } from '@/lib/history'
import { recordLearned } from '@/lib/learned'
import {
  removeFromPocket,
  reschedulePocketEntry,
} from '@/lib/pocket'
import {
  parsePocketEntryId,
  pocketOutcomeOnFinish,
} from '@/lib/pocket-play'
import { getPrefs } from '@/lib/prefs'
import { useT, type TFn } from '@/i18n/use-ui-locale'
import { playCue } from '@/lib/sound'
import { CEFR_CODES, LANG_CODES } from '@/packs/labels'
import { useRoundState } from './hooks/useRoundState'
import { useSpeechPrime } from './hooks/useSpeechPrime'
import { useStreakCues } from './hooks/useStreakCues'
import { DoneDaily } from './DoneDaily'
import { EndCard } from './endcard/EndCard'
import type { PackCefr, PackLang, PackLemma } from '@/packs/schema'
import { type PlayMode } from './types'


function parseMode(raw: string | null): PlayMode {
  if (raw === 'practice') return 'practice'
  if (raw === 'pocket') return 'pocket'
  return 'daily'
}

function parseSeed(raw: string | null): number {
  if (raw == null || raw === '') return 0
  const n = Number(raw)
  return Number.isFinite(n) ? Math.trunc(n) : 0
}

function modeBadgeLabel(mode: PlayMode, t: TFn): string {
  if (mode === 'daily') return t('play.badgeDaily')
  if (mode === 'pocket') return t('play.badgePocket')
  return t('play.badgePractice')
}

export function Play() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  const mode = parseMode(params.get('mode'))
  const practiceSeed = parseSeed(params.get('seed'))
  const pocketParamId = parsePocketEntryId(params.get('id'))
  const prefs = getPrefs()
  const lang = prefs?.lang
  const cefr = prefs?.cefr

  useEffect(() => {
    if (!lang || !cefr) {
      nav('/language', { replace: true })
    }
  }, [lang, cefr, nav])

  if (!lang || !cefr) return null

  // Remount the round subtree on identity change — StrictMode-safe, no
  // setState-during-render, no stale EndCard flash (#103 / Avery).
  const roundId = `${mode}|${practiceSeed}|${pocketParamId ?? ''}|${lang}|${cefr}`
  return (
    <PlayRound
      key={roundId}
      mode={mode}
      practiceSeed={practiceSeed}
      pocketParamId={pocketParamId}
      lang={lang}
      cefr={cefr}
    />
  )
}

function PlayRound({
  mode,
  practiceSeed,
  pocketParamId,
  lang,
  cefr,
}: {
  mode: PlayMode
  practiceSeed: number
  pocketParamId: string | null
  lang: PackLang
  cefr: PackCefr
}) {
  const nav = useNavigate()
  const t = useT()
  // Latest translator for the load effect (locale change must not reset the round).
  const tRef = useRef(t)
  // oxlint-disable-next-line react/refs -- latest t for the effect, not a render read
  tRef.current = t
  // Freeze local date for this remounted round (midnight cannot reseed).
  const [dateKey] = useState(() => localDateKey())
  const shakeTimer = useRef(0)
  const [pocketWriteError, setPocketWriteError] = useState<string | null>(null)
  useSpeechPrime(mode)
  const { streak, freezes, streakPulse, persistDaily, recordRound } = useStreakCues({
    lang,
    cefr,
    dateKey,
    mode,
  })
  const {
    loading,
    error,
    wordEntry,
    cells,
    lives,
    usedWrong,
    usedCorrect,
    teachLine,
    finished,
    revealedWord,
    alreadyPlayed,
    practiceOk,
    shakeKey,
    activePocketId,
    pocketWasDue,
    pocketStage,
    dueReview,
    roundRef,
    showHint,
    setCells,
    setLives,
    setMisses,
    setUsedWrong,
    setUsedCorrect,
    setHintUsed,
    setTeachLine,
    setFinished,
    setRevealedWord,
    setActivePocketId,
    setShakeKey,
  } = useRoundState({
    mode,
    practiceSeed,
    pocketParamId,
    lang,
    cefr,
    dateKey,
    tRef,
    persistDaily,
    recordRound,
  })

  const endGame = useCallback(
    (result: 'win' | 'lose', entry: PackLemma) => {
      setFinished(result)
      playCue(result === 'win' ? 'win' : 'loss')
      recordRound(result, roundRef.current.lives)
      if (mode === 'daily') persistDaily(result, entry)
      if (mode === 'pocket' && result === 'win') recordLearned(historySlot(lang, cefr), entry.word)
      // Pocket: win removes; a due loss advances the ladder; an early loss
      // keeps stage and dueAt. Never streaks / Clerk / D1 / recordDailyWin.
      if (mode === 'pocket' && activePocketId) {
        const outcome = pocketOutcomeOnFinish(
          result === 'win',
          pocketWasDue,
          pocketStage,
          Date.now(),
        )
        if (outcome.type === 'remove') {
          const remaining = removeFromPocket(activePocketId)
          if (remaining === null) {
            setPocketWriteError(t('play.couldNotUpdatePocket'))
          } else {
            setPocketWriteError(null)
            setActivePocketId(null)
          }
        } else if (outcome.type === 'advance') {
          const scheduled = reschedulePocketEntry(activePocketId, outcome.stage, outcome.dueAt)
          setPocketWriteError(scheduled === null ? t('play.couldNotUpdatePocket') : null)
        }
      }
    },
    [mode, persistDaily, recordRound, activePocketId, pocketWasDue, pocketStage, lang, cefr, setFinished, setActivePocketId, roundRef, t],
  )

  function onKey(letter: string) {
    const r = roundRef.current
    if (!r.wordEntry || r.finished || r.loading || r.alreadyPlayed) return
    const k = graphemeKey(letter)
    if (r.usedWrong.has(k) || r.usedCorrect.has(k)) return

    setTeachLine(null)
    const { cells: next, hit } = applyGuess(r.cells, r.wordEntry.word, letter)
    if (hit) {
      playCue('key-correct')
      const usedCorrect = new Set(r.usedCorrect).add(k)
      const won = isWon(next)
      // oxlint-disable-next-line react/immutability -- roundRef snapshot update so handlers do not close over a stale render (Q2 decision, EPIC #442)
      roundRef.current = {
        ...r,
        cells: next,
        usedCorrect,
        finished: won ? 'win' : r.finished,
      }
      setCells(next)
      setUsedCorrect(usedCorrect)
      if (won) endGame('win', r.wordEntry)
    } else {
      const usedWrong = new Set(r.usedWrong).add(k)
      // ADR 0053: an accent miss always teaches; A1–A2 keeps the life, B1+ loses it.
      const accentMiss = isDiacriticHintMiss(r.cells, r.wordEntry.word, letter)
      const misses = r.misses + (accentMiss ? 1 : 0)
      const lives =
        accentMiss && isForgivenAccentMiss(lang, cefr) ? r.lives : r.lives - 1
      const lost = lives <= 0
      // oxlint-disable-next-line react/immutability -- roundRef snapshot update so handlers do not close over a stale render (Q2 decision, EPIC #442)
      roundRef.current = {
        ...r,
        usedWrong,
        misses,
        lives,
        finished: lost ? 'lose' : r.finished,
      }
      setUsedWrong(usedWrong)
      if (misses !== r.misses) setMisses(misses)
      setLives(lives)
      if (accentMiss && lang !== 'en') {
        const target = accentMissTarget(r.cells, r.wordEntry.word, letter)
        setTeachLine(
          target
            ? {
                ...accentTeachParts(target),
                forgiven: isForgivenAccentMiss(lang, cefr),
              }
            : null,
        )
      }
      playCue('key-miss')
      if (lives === 1) playCue('life-lost')
      window.clearTimeout(shakeTimer.current)
      setShakeKey(k)
      shakeTimer.current = window.setTimeout(() => setShakeKey(null), 240)
      if (lost) endGame('lose', r.wordEntry)
    }
  }

  function onHint() {
    const r = roundRef.current
    if (!r.wordEntry || r.hintUsed || r.finished) return
    if (
      !isDiacriticHintReady(r.cells, r.wordEntry.word, r.misses, {
        hintUsed: r.hintUsed,
        finished: Boolean(r.finished),
      })
    ) {
      return
    }
    setTeachLine(null)
    const next = revealOneDiacritic(r.cells, r.wordEntry.word)
    playCue('hint')
    const usedCorrect = correctKeysFromCells(next)
    const won = isWon(next)
    // oxlint-disable-next-line react/immutability -- roundRef snapshot update so handlers do not close over a stale render (Q2 decision, EPIC #442)
    roundRef.current = {
      ...r,
      cells: next,
      hintUsed: true,
      usedCorrect,
      finished: won ? 'win' : r.finished,
    }
    setCells(next)
    setHintUsed(true)
    setUsedCorrect(usedCorrect)
    if (won) endGame('win', r.wordEntry)
  }

  /** Practice give-up: shame-free tertiary Reveal (#103). */
  function onReveal() {
    const r = roundRef.current
    if (!r.wordEntry || r.finished || r.loading || mode !== 'practice') return
    setTeachLine(null)
    const next = revealAllCells(r.wordEntry.word, r.cells)
    const usedCorrect = correctKeysFromCells(next)
    // oxlint-disable-next-line react/immutability -- roundRef snapshot update so handlers do not close over a stale render (Q2 decision, EPIC #442)
    roundRef.current = {
      ...r,
      cells: next,
      usedCorrect,
      finished: 'lose',
    }
    setCells(next)
    setUsedCorrect(usedCorrect)
    setRevealedWord(true)
    endGame('lose', r.wordEntry)
  }

  function goPractice() {
    if (!practiceOk) return
    nav(`/play?mode=practice&seed=${Date.now()}`)
  }

  const vowelHelp = cefr === 'a1' || cefr === 'a2'

  if (!loading && !error && mode === 'practice' && !wordEntry) {
    return (
      <Layout>
        <TopBar
          left={
            <div className="flex items-center gap-2">
              <BrandMark size="sm" className="opacity-90" />
              <OfflineChip />
            </div>
          }
          center={<Badge>{t('play.badgePractice')}</Badge>}
          right={<StreakChip count={streak} freezes={freezes} pulse={streakPulse} />}
        />
        <div className="motion-result-enter flex flex-1 flex-col items-center justify-center gap-4 text-center">
          <h1 className="text-pixel-display text-ink">{t('play.practiceUnavailableTitle')}</h1>
          <p className="max-w-xs text-sm text-ink-muted">
            {t('play.practiceUnavailableBody')}
          </p>
          <div className="mt-2 flex w-full flex-col gap-2">
            <Button fullWidth onClick={() => nav('/play?mode=daily')}>
              {t('play.backToDaily')}
            </Button>
            <Button fullWidth variant="ghost" onClick={() => nav('/')}>
              {t('common.backHome')}
            </Button>
          </div>
        </div>
      </Layout>
    )
  }

  if (alreadyPlayed && !loading && mode === 'daily') {
    return (
      <DoneDaily
        lang={lang}
        cefr={cefr}
        dateKey={dateKey}
        streak={streak}
        freezes={freezes}
        streakPulse={streakPulse}
        practiceOk={practiceOk}
        onPractice={goPractice}
        rec={getDailyRecord(lang, cefr)}
      />
    )
  }

  // #138: in-round, the letter pad is pinned full-bleed in the Layout footer
  // (bottom safe-area thumb zone). Reveal + nav stay in the content above it.
  const inRound = !loading && !error && !!wordEntry && !finished
  const letterPad = inRound ? (
    <Keyboard
      lang={lang}
      usedWrong={usedWrong}
      usedCorrect={usedCorrect}
      disabled={false}
      onKey={onKey}
      shakeKey={shakeKey}
    />
  ) : undefined
  // Second mount: short-land right column. The footer copy is display:none
  // there, so only one pad is in the accessibility tree (#138 portrait, #209).
  const letterPadLand = inRound ? (
    <div className="px-frame w-full min-w-0 bg-raised/40">
      <Keyboard
        lang={lang}
        usedWrong={usedWrong}
        usedCorrect={usedCorrect}
        disabled={false}
        onKey={onKey}
        shakeKey={shakeKey}
      />
    </div>
  ) : undefined

  return (
    <Layout footer={letterPad} footerBleed aside={letterPadLand} columns="minmax(0, 1fr) minmax(0, 1.25fr)">
      <TopBar
        left={
          <div className="flex items-center gap-2">
            <BrandMark size="sm" className="opacity-90" />
            <OfflineChip />
          </div>
        }
        center={
          mode === 'daily' ? (
            <Badge tone="accent">{t('play.badgeDaily')}</Badge>
          ) : (
            <Badge>{modeBadgeLabel(mode, t)}</Badge>
          )
        }
        right={<StreakChip count={streak} freezes={freezes} pulse={streakPulse} />}
      />

      <div className="flex flex-col short-land:col-start-1 short-land:row-start-2 short-land:min-h-0 short-land:min-w-0 short-land:flex-1">
      {mode === 'pocket' ? (
        <p className="mb-3 text-center text-sm text-ink-muted short-land:mb-2">
          {t('play.practiceNote')}
        </p>
      ) : null}
      <div
        className={[
          'mb-3 flex items-center justify-between short-land:mb-2',
          finished ? 'short-land:hidden' : '',
        ].join(' ')}
      >
        <Lives remaining={lives} total={TOTAL_LIVES} />
        <span className="text-pixel-label tracking-[0.08em] text-ink">
          {LANG_CODES[lang]} · {CEFR_CODES[cefr]}
        </span>
      </div>

      {loading && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16">
          <div className="h-8 w-8 animate-spin motion-reduce:animate-none border-2 border-line border-t-accent" />
          <p className="text-sm text-ink-muted">
            {mode === 'daily'
              ? t('play.loadingDaily')
              : mode === 'pocket'
                ? t('play.loadingPocket')
                : t('play.loadingPractice')}
          </p>
        </div>
      )}

      {error && !loading && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
          <p className="text-sm text-danger">{error}</p>
          <Button
            fullWidth
            variant={mode === 'pocket' ? undefined : 'secondary'}
            onClick={() => nav('/')}
          >
            {t('common.backHome')}
          </Button>
          {mode !== 'pocket' ? (
            <Button variant="ghost" onClick={() => window.location.reload()}>
              {t('common.retry')}
            </Button>
          ) : null}
        </div>
      )}

      {!loading && !error && wordEntry && (
        <>
          <div
            className={[
              finished ? 'my-3' : 'my-5',
              'short-land:my-0',
              finished ? 'short-land:hidden' : '',
            ].join(' ')}
          >
            <LetterGrid cells={cells} lang={lang} />
            {!finished && vowelHelp && cells.some((c) => c.helped && c.revealed) && (
              <p className="mt-3 text-center text-[11px] text-ink-muted short-land:mt-1">
                {t('play.vowelHelp')}
              </p>
            )}
            {lang !== 'en' && !finished && hasUnrevealedDiacritic(cells, wordEntry.word) ? (
              <p
                lang="en"
                role="status"
                className="mt-3 text-center text-[11px] text-ink-muted short-land:mt-1"
              >
                {teachLine ? (
                  <span
                    key={`${teachLine.grapheme}${teachLine.text}${teachLine.forgiven}`}
                    className="motion-teach-enter"
                  >
                    <span lang={lang} className="text-pixel-label text-accent-fg">
                      {teachLine.grapheme}
                    </span>
                    {`: ${teachLine.text}`}
                    {teachLine.forgiven ? ACCENT_TEACH_FORGIVEN_CUE : null}
                  </span>
                ) : (
                  '\u00a0'
                )}
              </p>
            ) : null}
            {!finished && (
              <LearnerHint entry={wordEntry} lang={lang} />
            )}
          </div>

          {showHint && (
            <div className="motion-onboarding-enter mb-4">
              <Button fullWidth variant="secondary" onClick={onHint}>
                {t('play.hint')}
              </Button>
              <p className="text-caption mt-1.5 text-center">
                {t('play.hintHelp')}
              </p>
            </div>
          )}

          {finished ? (
            <EndCard
              won={finished === 'win'}
              revealed={revealedWord}
              teachLine={teachLine}
              mode={mode}
              word={wordEntry.word}
              gloss={wordEntry.gloss}
              synonyms={wordEntry.synonyms}
              example={wordEntry.example}
              pos={wordEntry.pos}
              ipa={wordEntry.ipa}
              family={wordEntry.family}
              lang={lang}
              cefr={cefr}
              dateKey={dateKey}
              streak={streak}
              freezes={freezes}
              streakPulse={streakPulse}
              practiceOk={practiceOk}
              onPractice={goPractice}
              pocketId={activePocketId}
              pocketWasDue={pocketWasDue}
              dueReview={dueReview}
              writeError={pocketWriteError}
              onPocketCleared={() => setActivePocketId(null)}
            />
          ) : mode === 'practice' ? (
            // Reveal sits under the grid, in the scroll content — never
            // adjacent to pad row 1 (pad is pinned in the footer, #138).
            <div className="mb-3 flex justify-center">
              <button
                type="button"
                data-reveal-word
                aria-label={t('play.revealAria')}
                onClick={onReveal}
                className="motion-press min-h-11 px-3 text-sm font-medium text-ink-muted underline decoration-2 underline-offset-4 hover:text-ink"
              >
                {t('play.reveal')}
              </button>
            </div>
          ) : null}

          {!finished && mode === 'daily' && (
            <div className="flex flex-wrap items-center justify-center gap-4 pt-6 text-sm" data-round-nav>
              <Link
                to="/"
                className="inline-flex min-h-11 items-center px-3 font-medium text-ink-muted hover:text-ink"
              >
                {t('common.home')}
              </Link>
              {practiceOk ? (
                <button
                  type="button"
                  onClick={goPractice}
                  className="inline-flex min-h-11 items-center px-3 font-medium text-accent-fg underline decoration-2 underline-offset-4"
                >
                  {t('common.practice')}
                </button>
              ) : (
                <p className="text-xs text-ink-faint">
                  {t('play.practiceNoPack')}
                </p>
              )}
            </div>
          )}
          {!finished && mode === 'practice' && (
            <div className="flex flex-wrap items-center justify-center gap-4 pt-6 text-sm" data-round-nav>
              <Link
                to="/play?mode=daily"
                className="inline-flex min-h-11 items-center px-3 font-medium text-ink-muted hover:text-ink"
              >
                {t('common.dailyLink')}
              </Link>
              {practiceOk ? (
                <button
                  type="button"
                  onClick={goPractice}
                  className="inline-flex min-h-11 items-center px-3 font-medium text-accent-fg underline decoration-2 underline-offset-4"
                >
                  {t('play.nextWord')}
                </button>
              ) : null}
            </div>
          )}
          {!finished && mode === 'pocket' && (
            <div className="pt-6 text-center" data-round-nav>
              <Link
                to="/"
                className="inline-flex min-h-11 items-center px-3 text-sm font-medium text-ink-muted hover:text-ink"
              >
                {t('common.home')}
              </Link>
            </div>
          )}
        </>
      )}
      </div>
    </Layout>
  )
}
