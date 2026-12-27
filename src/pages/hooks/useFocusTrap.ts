import { useEffect, useRef, type RefObject } from 'react'
import { type SavePhase } from './usePocketActions'

/**
 * Manages focus for the replace-oldest confirm dialog (WCAG-critical).
 *
 * - Focuses the Confirm button when the dialog opens.
 * - Restores focus to the Save button on cancel (or blurs if unmounted).
 * - Escape key cancels the confirm.
 * - Tab/Shift+Tab cycles focus within the dialog panel.
 */
export function useFocusTrap({
  savePhase,
  cancelConfirm,
  confirmBtnRef,
  saveBtnRef,
  confirmPanelRef,
}: {
  savePhase: SavePhase
  cancelConfirm: () => void
  confirmBtnRef: RefObject<HTMLButtonElement | null>
  saveBtnRef: RefObject<HTMLButtonElement | null>
  confirmPanelRef: RefObject<HTMLDivElement | null>
}) {
  const prevSavePhase = useRef(savePhase)

  // Focus Confirm on enter; restore Save (or blur) on leave.
  useEffect(() => {
    const prev = prevSavePhase.current
    prevSavePhase.current = savePhase
    if (savePhase === 'confirm') {
      confirmBtnRef.current?.focus()
      return
    }
    if (prev !== 'confirm') return
    // Cancel returns to idle. The save button is still mounted, so focus it.
    if (savePhase === 'idle' && saveBtnRef.current) {
      saveBtnRef.current.focus()
    } else {
      ;(document.activeElement as HTMLElement | null)?.blur?.()
    }
  }, [savePhase, confirmBtnRef, saveBtnRef])

  // Escape cancels confirm (same as Cancel). Tab/Shift+Tab cycles within panel.
  useEffect(() => {
    if (savePhase !== 'confirm') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        cancelConfirm()
        return
      }
      if (e.key !== 'Tab') return
      const root = confirmPanelRef.current
      if (!root) return
      const items = [
        ...root.querySelectorAll<HTMLElement>('button:not([disabled])'),
      ]
      if (items.length === 0) return
      const first = items[0]!
      const last = items[items.length - 1]!
      const active = document.activeElement
      const outside = !root.contains(active)
      if (e.shiftKey && (active === first || outside)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (active === last || outside)) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [savePhase, cancelConfirm, confirmPanelRef])
}
