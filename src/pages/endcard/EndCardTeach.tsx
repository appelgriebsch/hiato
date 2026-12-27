import { PixelIcon } from '@/components/PixelIcon'
import { LemmaTeach } from '@/components/play/LemmaTeach'
import { Badge } from '@/components/ui/badge'
import { ACCENT_TEACH_FORGIVEN_CUE, type AccentTeachLine } from '@/engine'
import { useT } from '@/i18n/use-ui-locale'
import type { PackLang, PackPos } from '@/packs/schema'

type PlayMode = 'daily' | 'practice' | 'pocket'

/**
 * Teach panel: outcome badge, accent teach line, LemmaTeach, practice note.
 * Presentational — all values arrive as props.
 */
export function EndCardTeach({
  won,
  revealed,
  teachLine,
  mode,
  word,
  teachGloss,
  teachSynonyms,
  teachExample,
  teachPos,
  teachIpa,
  teachFamily,
  lang,
  endBadge,
  showSpeakControl,
  confirming,
}: {
  won: boolean
  revealed: boolean
  teachLine: AccentTeachLine | null
  mode: PlayMode
  word: string
  teachGloss: string
  teachSynonyms: string[]
  teachExample: string
  teachPos: PackPos | undefined
  teachIpa: string
  teachFamily: string[]
  lang: PackLang
  endBadge: string
  showSpeakControl: boolean
  confirming: boolean
}) {
  const t = useT()
  return (
    <div
      className="px-frame relative bg-raised/80 px-4 py-2 text-center short-land:max-h-full short-land:overflow-y-auto"
      data-endcard-teach
      inert={confirming ? true : undefined}
    >
      {won
        ? ([
            { top: -6, left: -6 },
            { top: -6, right: -6 },
            { bottom: -6, left: -6 },
            { bottom: -6, right: -6 },
            { top: '45%', left: -10 },
            { top: '45%', right: -10 },
          ] as const).map((pos, i) => (
            <PixelIcon
              key={i}
              name="spark"
              size={16}
              className="px-spark text-spark [--icon-2:var(--color-coin)]"
              style={pos}
            />
          ))
        : null}
      <h2>
        <Badge tone={won ? 'accent' : 'warm'} pulse={won} data-endcard-badge>
          {won ? t('play.youGotIt') : revealed ? t('play.wordRevealed') : t('play.outOfLives')}
          {endBadge}
        </Badge>
      </h2>
      {teachLine ? (
        <p lang="en" role="status" className="mb-3 text-center text-xs text-ink-muted">
          <span lang={lang} className="text-pixel-label text-accent-fg">
            {teachLine.grapheme}
          </span>
          {`: ${teachLine.text}`}
          {teachLine.forgiven ? ACCENT_TEACH_FORGIVEN_CUE : null}
        </p>
      ) : null}
      <LemmaTeach
        lang={lang}
        word={word}
        gloss={teachGloss}
        synonyms={teachSynonyms}
        example={teachExample}
        pos={teachPos}
        ipa={teachIpa}
        family={teachFamily}
        showSpeak={showSpeakControl}
      />
      {mode === 'practice' ? (
        <p className="mt-1 text-center text-xs text-ink-faint">
          {t('play.practiceNoStreak')}
        </p>
      ) : null}
    </div>
  )
}
