import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useT } from '@/i18n/use-ui-locale'
import { findPocketEntryById } from '@/lib/pocket-play'
import { listPocketStored, nextReviewWhen } from '@/lib/pocket'
import { shouldShowPractice } from '@/lib/pocket-save'
import { primeSpeechVoices, subscribeSpeechAvailability } from '@/lib/speech'
import { useLocalDateKey } from '@/lib/use-local-date-key'
import { FAMILY_MAX, type PackCefr, type PackLang, type PackPos } from '@/packs/schema'
import type { AccentTeachLine } from '@/engine'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { usePocketActions } from '../hooks/usePocketActions'
import { EndCardActions } from './EndCardActions'
import { EndCardConfirm } from './EndCardConfirm'
import { EndCardStreak } from './EndCardStreak'
import { EndCardTeach } from './EndCardTeach'
import { type PlayMode } from '../types'


/**
 * EndCard composition root. Owns shared state, hooks, refs, and scroll logic.
 * Assembles the presentational sub-components.
 */
export function EndCard({
  won,
  revealed = false,
  teachLine,
  mode,
  word,
  gloss,
  synonyms,
  example,
  pos,
  ipa,
  family,
  lang,
  cefr,
  dateKey,
  streak,
  freezes,
  streakPulse,
  practiceOk,
  onPractice,
  pocketId,
  pocketWasDue,
  dueReview,
  writeError,
  onPocketCleared,
}: {
  won: boolean
  /** Practice Reveal — badge "Word revealed" instead of "Out of lives". */
  revealed?: boolean
  /** ADR 0053 / #295: final losing accent miss — the teach line survives in the EndCard (short-land hides the grid). */
  teachLine: AccentTeachLine | null
  mode: PlayMode
  word: string
  gloss?: string
  synonyms?: string[]
  example?: string
  /** ADR 0055 extras — EndCard-only, never in-round. */
  pos?: PackPos
  ipa?: string
  family?: string[]
  lang: PackLang
  cefr: PackCefr
  dateKey: string
  streak: number
  freezes: number
  streakPulse: boolean
  practiceOk: boolean
  onPractice: () => void
  pocketId: string | null
  /** True when this pocket round started on a due entry (ADR 0044 1A). */
  pocketWasDue: boolean
  /** Opt-in Practice offer. Null leaves Next word as the only practice step. */
  dueReview: { id: string; count: number } | null
  writeError: string | null
  onPocketCleared: () => void
}) {
  const t = useT()
  // The round freezes dateKey so a midnight cross cannot reseed the word.
  // This line is the schedule the learner sees now, so it uses the live day.
  const reviewDay = useLocalDateKey()
  const showPractice = shouldShowPractice(mode, won)
  const [shareError, setShareError] = useState<string | null>(null)
  const confirmBtnRef = useRef<HTMLButtonElement>(null)
  const saveBtnRef = useRef<HTMLButtonElement>(null)
  const confirmPanelRef = useRef<HTMLDivElement>(null)
  const confirmHeadingId = 'pocket-replace-confirm-heading'
  const {
    savePhase,
    oldestLabel,
    pocketRemoved,
    saveError: actionSaveError,
    cancelConfirm,
    onSavePress,
    onConfirmReplace,
    onManualRemove,
  } = usePocketActions({
    lang,
    cefr,
    word,
    gloss,
    pocketId,
    onPocketCleared,
  })
  const saveError = writeError ?? actionSaveError

  useFocusTrap({
    savePhase,
    cancelConfirm,
    confirmBtnRef,
    saveBtnRef,
    confirmPanelRef,
  })

  const actionsRef = useRef<HTMLDivElement>(null)
  /** scrollTop this card last left the scroller at. A mismatch means the reader moved. */
  const anchorTopRef = useRef<number | null>(null)

  const pocketSchedule =
    mode === 'pocket' && pocketId
      ? findPocketEntryById(listPocketStored(lang, cefr), pocketId)
      : undefined
  const reviewWhen = pocketSchedule
    ? nextReviewWhen(pocketSchedule.dueAt, reviewDay)
    : null
  const confirming = showPractice && savePhase === 'confirm'
  const shareMode = mode === 'practice' || mode === 'pocket' ? 'practice' : 'daily'
  const endBadge =
    mode === 'daily'
      ? t('play.endBadgeDaily')
      : mode === 'pocket'
        ? t('play.endBadgePocket')
        : t('play.endBadgePractice')
  // ADR 0035 / #94: gloss is teach headline; lemma secondary; silent omit when empty
  const teachGloss = gloss?.trim() ?? ''
  const teachSynonyms = (synonyms ?? [])
    .filter((s) => s.trim().length > 0)
    .slice(0, 3)
  // ADR 0049: one example sentence, pack language, EndCard only
  const teachExample = example?.trim() ?? ''
  // ADR 0055: pos / ipa / family render only here, inside the finished EndCard.
  const teachPos = pos
  const teachIpa = ipa?.trim() ?? ''
  const teachFamily = (family ?? [])
    .filter((f) => f.trim().length > 0)
    .slice(0, FAMILY_MAX)

  // ADR 0037 / #113: EndCard tap-to-speak on daily + practice only (not pocket).
  const speakSurface = mode === 'daily' || mode === 'practice'
  const [speechOk, setSpeechOk] = useState(false)
  useEffect(() => {
    if (!speakSurface) {
      setSpeechOk(false)
      return
    }
    // Mount prime only. voiceschanged / the poll may show the control later.
    // Do not speak here — iOS drops speak() outside a user gesture.
    primeSpeechVoices()
    return subscribeSpeechAvailability(lang, setSpeechOk)
  }, [speakSurface, lang])
  const showSpeakControl = speakSurface && speechOk

  function scrollActionsIntoView() {
    const el = actionsRef.current
    if (!el) return
    const scroller = el.closest('[data-layout-scroll]')
    // block:'nearest' is a no-op when the actions are already in view.
    el.scrollIntoView({ block: 'nearest', behavior: 'auto' })
    if (scroller instanceof HTMLElement) anchorTopRef.current = scroller.scrollTop
  }

  // Actions start in view (#209), including 1024×600 where short-land is off.
  // block:'nearest' + behavior:'auto' does not move focus and does not
  // animate, so reduced motion stays instant and the confirm focus rules
  // still own focus. A speechOk flip scrolls again only while the scroller
  // is still where this card left it.
  useLayoutEffect(() => {
    scrollActionsIntoView()
  }, [])

  useLayoutEffect(() => {
    if (!speechOk) return
    const scroller = actionsRef.current?.closest('[data-layout-scroll]')
    // scrollTop other than the position this card left means the reader moved.
    if (
      scroller instanceof HTMLElement &&
      anchorTopRef.current !== null &&
      scroller.scrollTop !== anchorTopRef.current
    ) {
      return
    }
    scrollActionsIntoView()
  }, [speechOk])

  // Replace-confirm can be taller than the buttons it replaces. Only this
  // transition scrolls, so a later manual scroll is left alone.
  useLayoutEffect(() => {
    if (!confirming) return
    scrollActionsIntoView()
  }, [confirming])

  return (
    <div className="motion-result-enter mb-2 space-y-2 short-land:mb-0 short-land:grid short-land:h-full short-land:min-h-0 short-land:grid-cols-2 short-land:items-center short-land:gap-6 short-land:space-y-0">
      <div className="relative min-w-0 space-y-2">
        <EndCardTeach
          won={won}
          revealed={revealed}
          teachLine={teachLine}
          mode={mode}
          word={word}
          teachGloss={teachGloss}
          teachSynonyms={teachSynonyms}
          teachExample={teachExample}
          teachPos={teachPos}
          teachIpa={teachIpa}
          teachFamily={teachFamily}
          lang={lang}
          endBadge={endBadge}
          showSpeakControl={showSpeakControl}
          confirming={confirming}
        />
        {mode !== 'practice' ? (
          <EndCardStreak
            mode={mode}
            won={won}
            lang={lang}
            cefr={cefr}
            dateKey={dateKey}
            streak={streak}
            freezes={freezes}
            streakPulse={streakPulse}
            pocketRemoved={pocketRemoved}
            pocketWasDue={pocketWasDue}
            reviewWhen={reviewWhen}
            confirming={confirming}
          />
        ) : null}
      </div>

      <div
        ref={actionsRef}
        data-endcard-actions
        className="flex min-w-0 flex-col gap-2 short-land:justify-center"
      >
        {confirming ? (
          <EndCardConfirm
            oldestLabel={oldestLabel}
            gloss={gloss}
            saveError={saveError}
            confirmBtnRef={confirmBtnRef}
            confirmPanelRef={confirmPanelRef}
            confirmHeadingId={confirmHeadingId}
            onConfirmReplace={onConfirmReplace}
            cancelConfirm={cancelConfirm}
          />
        ) : (
          <EndCardActions
            mode={mode}
            won={won}
            lang={lang}
            cefr={cefr}
            dateKey={dateKey}
            streak={streak}
            word={word}
            shareMode={shareMode}
            showPractice={showPractice}
            practiceOk={practiceOk}
            pocketId={pocketId}
            pocketRemoved={pocketRemoved}
            dueReview={dueReview}
            saveError={saveError}
            shareError={shareError}
            setShareError={setShareError}
            saveBtnRef={saveBtnRef}
            onSavePress={onSavePress}
            onManualRemove={onManualRemove}
            onPractice={onPractice}
            confirming={confirming}
          />
        )}
      </div>
    </div>
  )
}
