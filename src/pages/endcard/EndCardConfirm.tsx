import { type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useT } from '@/i18n/use-ui-locale'
import { pocketListLabel } from '@/lib/pocket-save'
import { POCKET_CAP } from '@/lib/pocket'

/**
 * Replace-oldest confirm dialog. Presentational — refs and callbacks arrive as props.
 * Focus management is handled by useFocusTrap in the composition root.
 */
export function EndCardConfirm({
  oldestLabel,
  gloss,
  saveError,
  confirmBtnRef,
  confirmPanelRef,
  confirmHeadingId,
  onConfirmReplace,
  cancelConfirm,
}: {
  oldestLabel: string | null
  gloss: string | undefined
  saveError: string | null
  confirmBtnRef: RefObject<HTMLButtonElement | null>
  confirmPanelRef: RefObject<HTMLDivElement | null>
  confirmHeadingId: string
  onConfirmReplace: () => void
  cancelConfirm: () => void
}) {
  const t = useT()
  return (
    <div ref={confirmPanelRef}>
      <Card
        className="px-drop-dialog w-full p-4 text-left"
        role="dialog"
        aria-modal="true"
        aria-labelledby={confirmHeadingId}
      >
        <p
          id={confirmHeadingId}
          className="text-pixel-title text-ink"
        >
          {t('play.replaceTitle')}
        </p>
        <p className="mt-1 text-[13px] leading-snug text-ink-muted">
          {t('play.replaceBody', {
            cap: POCKET_CAP,
            oldest: oldestLabel ?? t('pocket.meaningNotSaved'),
            word: pocketListLabel({ gloss }) ?? t('pocket.meaningNotSaved'),
          })}
        </p>
        <div className="mt-2 flex flex-col gap-2">
          <Button ref={confirmBtnRef} fullWidth onClick={onConfirmReplace}>
            {t('play.replaceConfirm')}
          </Button>
          <Button fullWidth variant="ghost" onClick={cancelConfirm}>
            {t('common.cancel')}
          </Button>
        </div>
        {saveError ? (
          <p role="status" className="mt-2 text-sm text-danger">
            {saveError}
          </p>
        ) : null}
      </Card>
    </div>
  )
}
