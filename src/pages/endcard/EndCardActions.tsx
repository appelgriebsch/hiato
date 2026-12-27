import { type RefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useT } from '@/i18n/use-ui-locale'
import { buildShareCardPayload } from '@/lib/share-card'
import { sharePathWithToken } from '@/lib/share-url'
import { pocketRetryHref } from '@/lib/pocket-save'
import type { PackCefr, PackLang } from '@/packs/schema'

type PlayMode = 'daily' | 'practice' | 'pocket'

/**
 * Action button stack: save, retry, share, remove, practice, next word, back.
 * Presentational — callbacks and state arrive as props.
 * CTA hierarchy per #402: Share primary on win, Save/Retry primary on loss.
 */
export function EndCardActions({
  mode,
  won,
  lang,
  cefr,
  dateKey,
  streak,
  word,
  shareMode,
  showPractice,
  practiceOk,
  pocketId,
  pocketRemoved,
  dueReview,
  saveError,
  shareError,
  setShareError,
  saveBtnRef,
  onSavePress,
  onManualRemove,
  onPractice,
  confirming,
}: {
  mode: PlayMode
  won: boolean
  lang: PackLang
  cefr: PackCefr
  dateKey: string
  streak: number
  word: string
  shareMode: 'daily' | 'practice'
  showPractice: boolean
  practiceOk: boolean
  pocketId: string | null
  pocketRemoved: boolean
  dueReview: { id: string; count: number } | null
  saveError: string | null
  shareError: string | null
  setShareError: (error: string | null) => void
  saveBtnRef: RefObject<HTMLButtonElement | null>
  onSavePress: () => void
  onManualRemove: () => void
  onPractice: () => void
  confirming: boolean
}) {
  const nav = useNavigate()
  const t = useT()
  return (
    <div className="flex flex-col gap-2">
      {showPractice ? (
        <Button
          ref={saveBtnRef}
          fullWidth
          onClick={onSavePress}
        >
          {t('play.saveToPocket')}
        </Button>
      ) : null}
      {mode === 'pocket' && !won && pocketId && !pocketRemoved ? (
        <Button
          fullWidth
          onClick={() =>
            nav(
              `/play?mode=pocket&id=${encodeURIComponent(pocketId)}&seed=${Date.now()}`,
            )
          }
        >
          {t('common.retry')}
        </Button>
      ) : null}
      {/* #402 CTA hierarchy: Share is primary only on a Daily/Pocket win;
          on losses and in Practice the primary slot belongs to Pocket save /
          Retry / Next word. */}
      <Button
        fullWidth
        variant={won && mode !== 'practice' ? undefined : 'secondary'}
        onClick={() => {
          try {
            const sharePayload = buildShareCardPayload({
              lang,
              cefr,
              streak,
              dateKey,
              word,
              won,
              mode: shareMode,
            })
            setShareError(null)
            nav(sharePathWithToken(sharePayload), {
              state: sharePayload,
            })
          } catch {
            setShareError(t('play.couldNotOpenShare'))
          }
        }}
      >
        {t('common.share')}
      </Button>
      {shareError ? (
        <p role="status" className="text-center text-sm text-danger">
          {shareError}
        </p>
      ) : null}
      {saveError && !confirming ? (
        <p role="status" className="text-center text-sm text-danger">
          {saveError}
        </p>
      ) : null}
      {mode === 'pocket' && !won && pocketId && !pocketRemoved ? (
        <Button fullWidth variant="outline" onClick={onManualRemove}>
          {t('play.removeFromPocket')}
        </Button>
      ) : null}
      {mode === 'pocket' && pocketRemoved ? (
        <p className="text-center text-sm text-accent-fg" role="status">
          {t('play.removedFromPocket')}
        </p>
      ) : null}
      {mode !== 'pocket' ? (
        <>
          {mode === 'practice' && dueReview ? (
            <Button
              fullWidth
              variant="secondary"
              onClick={() => nav(pocketRetryHref(dueReview.id, Date.now()))}
            >
              {dueReview.count === 1
                ? t('play.reviewDueOne')
                : t('play.reviewDueMany', { count: dueReview.count })}
            </Button>
          ) : null}
          <Button
            fullWidth
            variant={mode === 'practice' ? undefined : 'secondary'}
            onClick={onPractice}
            disabled={!practiceOk}
          >
            {mode === 'practice' ? t('play.nextWord') : t('common.practice')}
          </Button>
        </>
      ) : null}
      {mode !== 'pocket' && !practiceOk ? (
        <p className="text-center text-xs text-ink-faint">
          {t('home.practiceUnavailable')}
        </p>
      ) : null}
      {mode === 'practice' ? (
        <Button
          fullWidth
          variant="outline"
          onClick={() => nav('/play?mode=daily')}
        >
          {t('play.backToDaily')}
        </Button>
      ) : null}
      <Button fullWidth variant="ghost" onClick={() => nav('/')}>
        {t('common.backHome')}
      </Button>
    </div>
  )
}
