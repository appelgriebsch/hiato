import { useCallback, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  addToPocket,
  listPocketStored,
  pocketEntryId,
  removeFromPocket,
} from '@/lib/pocket'
import {
  decideConfirmReCheck,
  needsReplaceOldestConfirm,
  pocketListLabel,
} from '@/lib/pocket-save'
import { useT } from '@/i18n/use-ui-locale'
import type { PackCefr, PackLang } from '@/packs/schema'

export type SavePhase = 'idle' | 'confirm'

/**
 * Owns pocket save/remove/reschedule actions and confirm dialog state.
 * Called BY PlayRound's endGame orchestrator and EndCard — does not own endGame.
 */
export function usePocketActions({
  lang,
  cefr,
  word,
  gloss,
  pocketId,
  onPocketCleared,
}: {
  lang: PackLang
  cefr: PackCefr
  word: string
  gloss?: string
  pocketId: string | null
  onPocketCleared: () => void
}) {
  const nav = useNavigate()
  const t = useT()
  const [savePhase, setSavePhase] = useState<SavePhase>('idle')
  const [oldestLabel, setOldestLabel] = useState<string | null>(null)
  const [snapshotOldestId, setSnapshotOldestId] = useState('')
  const [pocketRemoved, setPocketRemoved] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  // Latch before nav: a second tap can land before the route paints.
  const leavingRef = useRef(false)

  const commitSave = useCallback(() => {
    // Pocket only — never touches streaks, Clerk, or D1.
    const result = addToPocket({ lang, cefr, word, gloss })
    // Quota / private mode: nothing was stored. Stay on the current phase
    // so a replace confirm keeps its gloss and Confirm can retry.
    if (!result.added && !result.duplicate) return false
    setSaveError(null)
    // Another tab may have saved this lemma between the already-check and
    // this write. addToPocket is then a keep-first no-op (addedAt unchanged).
    return result.duplicate ? 'already' : 'saved'
  }, [lang, cefr, word, gloss])

  const goHome = useCallback(
    (note: 'saved' | 'already') => {
      if (leavingRef.current) return
      leavingRef.current = true
      nav('/', { state: { pocketSaved: note } })
    },
    [nav],
  )

  const cancelConfirm = useCallback(() => {
    setSavePhase('idle')
    setOldestLabel(null)
    setSnapshotOldestId('')
  }, [])

  const onSavePress = useCallback(() => {
    if (leavingRef.current) return
    const slot = listPocketStored(lang, cefr)
    const id = pocketEntryId(lang, cefr, word)
    const already = slot.some((e) => e.id === id)
    if (already) {
      goHome('already')
      return
    }
    if (needsReplaceOldestConfirm(slot.length, already)) {
      const oldest = slot[0]!
      setOldestLabel(pocketListLabel(oldest))
      setSnapshotOldestId(oldest.id)
      setSaveError(null)
      setSavePhase('confirm')
      return
    }
    const stored = commitSave()
    if (!stored) setSaveError(t('play.couldNotSave'))
    else goHome(stored)
  }, [lang, cefr, word, commitSave, goHome, t])

  const onConfirmReplace = useCallback(() => {
    if (leavingRef.current) return
    const slot = listPocketStored(lang, cefr)
    const id = pocketEntryId(lang, cefr, word)
    const decision = decideConfirmReCheck(snapshotOldestId, slot, id)
    if (decision === 'duplicate') {
      goHome('already')
      return
    }
    if (decision === 'refresh') {
      const oldest = slot[0]!
      setOldestLabel(pocketListLabel(oldest))
      setSnapshotOldestId(oldest.id)
      // stay in confirm so the user sees the refreshed gloss-only label
      return
    }
    // commit — either still replace-oldest or slot no longer full.
    // A failed write stays on confirm with the same gloss so Confirm retries it.
    const stored = commitSave()
    if (!stored) return setSaveError(t('play.couldNotSave'))
    goHome(stored)
  }, [lang, cefr, word, snapshotOldestId, commitSave, goHome, t])

  const onManualRemove = useCallback(() => {
    if (!pocketId) return
    const remaining = removeFromPocket(pocketId)
    if (remaining === null) {
      setSaveError(t('play.couldNotUpdatePocket'))
      return
    }
    setSaveError(null)
    setPocketRemoved(true)
    onPocketCleared()
  }, [pocketId, onPocketCleared, t])

  return {
    savePhase,
    oldestLabel,
    snapshotOldestId,
    pocketRemoved,
    saveError,
    commitSave,
    goHome,
    cancelConfirm,
    onSavePress,
    onConfirmReplace,
    onManualRemove,
  }
}
