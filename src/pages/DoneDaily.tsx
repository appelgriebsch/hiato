import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { BrandMark } from '@/components/brand/BrandMark'
import { Layout, TopBar } from '@/components/Layout'
import { PixelIcon } from '@/components/PixelIcon'
import { OfflineChip } from '@/components/OfflineChip'
import { StreakChip } from '@/components/StreakChip'
import { LemmaTeach } from '@/components/play/LemmaTeach'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import type { DailyRecord } from '@/lib/daily-record'
import { buildShareCardPayload } from '@/lib/share-card'
import { sharePathWithToken } from '@/lib/share-url'
import { primeSpeechVoices, subscribeSpeechAvailability } from '@/lib/speech'
import { useT } from '@/i18n/use-ui-locale'
import { CEFR_CODES, LANG_CODES } from '@/packs/labels'
import type { PackCefr, PackLang } from '@/packs/schema'

/**
 * Already-played daily view. Shown when the daily record exists for today.
 * Extracted from Play.tsx per EPIC #442 / #447.
 */
export function DoneDaily({
  lang,
  cefr,
  dateKey,
  streak,
  freezes,
  streakPulse,
  practiceOk,
  onPractice,
  rec,
}: {
  lang: PackLang
  cefr: PackCefr
  dateKey: string
  streak: number
  freezes: number
  streakPulse: boolean
  practiceOk: boolean
  onPractice: () => void
  rec: DailyRecord | null
}) {
  const nav = useNavigate()
  const t = useT()
  const [speechOk, setSpeechOk] = useState(false)
  const [shareError, setShareError] = useState<string | null>(null)
  const won = rec?.won === true
  const teachGloss = rec?.gloss?.trim() ?? ''
  const teachSynonyms = (rec?.synonyms ?? [])
    .filter((s) => s.trim().length > 0)
    .slice(0, 3)

  useEffect(() => {
    primeSpeechVoices()
    return subscribeSpeechAvailability(lang, setSpeechOk)
  }, [lang])

  return (
    <Layout>
      <TopBar
        left={
          <div className="flex items-center gap-2">
            <BrandMark size="sm" className="opacity-90" />
            <OfflineChip />
          </div>
        }
        center={<Badge tone="accent">{t('play.badgeDaily')}</Badge>}
        right={<StreakChip count={streak} freezes={freezes} pulse={streakPulse} />}
      />
      <div className="motion-result-enter flex flex-1 flex-col items-center justify-center gap-4 text-center">
        <div
          className={
            won
              ? 'px-frame flex h-16 w-16 items-center justify-center bg-accent-soft text-accent-fg [--px-edge:var(--color-accent-fg)]'
              : 'px-frame flex h-16 w-16 items-center justify-center bg-cream-dark text-ink-muted [--px-edge:var(--color-line)]'
          }
          aria-hidden="true"
        >
          {won ? <PixelIcon name="check" size={32} /> : <PixelIcon name="close" size={32} />}
        </div>
        <h1 className="text-pixel-display text-ink">
          {won ? t('play.todayDone') : t('play.todayMissed')}
        </h1>
        <p className="text-body max-w-xs text-ink-muted">
          {t('play.doneBody')}
        </p>
        {rec ? (
          <div
            className="px-frame w-full bg-raised/80 px-4 py-4 text-center"
            data-endcard-teach
          >
            <LemmaTeach
              lang={lang}
              word={rec.word}
              gloss={teachGloss}
              synonyms={teachSynonyms}
              example={rec.example}
              pos={rec.pos}
              ipa={rec.ipa}
              family={rec.family}
              showSpeak={speechOk}
            />
          </div>
        ) : null}
        <Card className="px-flat w-full text-left [--px-edge:var(--color-line)]">
          <div className="flex items-center justify-between text-sm">
            <span className="text-ink-muted">
              {LANG_CODES[lang]} · {CEFR_CODES[cefr]}
            </span>
            <StreakChip count={streak} freezes={freezes} />
          </div>
          {won ? (
            <p className="mt-2 text-xs text-accent-fg">
              {t('play.streakUpdated', { date: dateKey })}
            </p>
          ) : (
            <p className="mt-2 text-xs text-ink-faint">
              {t('play.streakPauses')}
            </p>
          )}
        </Card>
        <div className="mt-2 flex w-full flex-col gap-2">
          {rec ? (
            <Button
              fullWidth
              onClick={() => {
                try {
                  const sharePayload = buildShareCardPayload({
                    lang,
                    cefr,
                    streak,
                    dateKey,
                    word: rec.word,
                    won: rec.won,
                    mode: 'daily',
                  })
                  setShareError(null)
                  nav(sharePathWithToken(sharePayload), { state: sharePayload })
                } catch {
                  setShareError(t('play.couldNotOpenShare'))
                }
              }}
            >
              {t('common.share')}
            </Button>
          ) : null}
          {shareError ? (
            <p role="status" className="text-center text-sm text-danger">
              {shareError}
            </p>
          ) : null}
          <Button
            fullWidth
            variant={rec ? 'secondary' : 'primary'}
            onClick={onPractice}
            disabled={!practiceOk}
          >
            {t('common.practice')}
          </Button>
          {!practiceOk ? (
            <p className="text-xs text-ink-faint">
              {t('home.practiceUnavailable')}
            </p>
          ) : null}
          <Button fullWidth variant="ghost" onClick={() => nav('/')}>
            {t('common.backHome')}
          </Button>
          <Button fullWidth variant="ghost" onClick={() => nav('/language')}>
            {t('play.changeLevel')}
          </Button>
        </div>
      </div>
    </Layout>
  )
}
