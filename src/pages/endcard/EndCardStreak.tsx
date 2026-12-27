import { StreakChip } from '@/components/StreakChip'
import { Card } from '@/components/ui/card'
import { useT } from '@/i18n/use-ui-locale'
import { CEFR_CODES, LANG_CODES } from '@/packs/labels'
import type { NextReviewWhen } from '@/lib/pocket'
import type { PackCefr, PackLang } from '@/packs/schema'

type PlayMode = 'daily' | 'practice' | 'pocket'

/**
 * Streak display card: language + CEFR label, StreakChip, streak/pocket notes.
 * Presentational — all values arrive as props. Rendered for daily + pocket only.
 */
export function EndCardStreak({
  mode,
  won,
  lang,
  cefr,
  dateKey,
  streak,
  freezes,
  streakPulse,
  pocketRemoved,
  pocketWasDue,
  reviewWhen,
  confirming,
}: {
  mode: PlayMode
  won: boolean
  lang: PackLang
  cefr: PackCefr
  dateKey: string
  streak: number
  freezes: number
  streakPulse: boolean
  pocketRemoved: boolean
  pocketWasDue: boolean
  reviewWhen: NextReviewWhen | null
  confirming: boolean
}) {
  const t = useT()
  return (
    <div inert={confirming ? true : undefined}>
      <Card className="px-flat w-full p-2.5 text-left [--px-edge:var(--color-line)]">
        <div className="flex items-center justify-between text-sm">
          <span className="text-ink-muted">
            {LANG_CODES[lang]} · {CEFR_CODES[cefr]}
          </span>
          <StreakChip count={streak} freezes={freezes} pulse={streakPulse} />
        </div>
        {mode === 'daily' && won && (
          <p className="mt-1 text-xs text-accent-fg">
            {t('play.streakUpdated', { date: dateKey })}
          </p>
        )}
        {mode === 'daily' && !won && (
          <p className="mt-1 text-xs text-ink-faint">
            {t('play.streakPauses')}
          </p>
        )}
        {mode === 'pocket' && (
          <p className="mt-1 text-xs text-ink-faint">
            {t('play.pocketNote')}
            {won || pocketRemoved ? t('play.pocketClearedSuffix') : ''}
          </p>
        )}
        {mode === 'pocket' && !won && !pocketRemoved && reviewWhen ? (
          <p role="status" className="mt-1 text-xs text-ink-faint">
            {pocketWasDue ? t('play.backForReview') : t('play.nextReview')}{' '}
            {t(reviewWhen.key, reviewWhen.params)}
          </p>
        ) : null}
      </Card>
    </div>
  )
}
