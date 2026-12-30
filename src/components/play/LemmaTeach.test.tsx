import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { LemmaTeach } from '@/components/play/LemmaTeach'

function renderTeach(example?: string): string {
  return renderToStaticMarkup(
    <LemmaTeach
      lang="de"
      word="HAUS"
      gloss="Ein Gebäude zum Wohnen."
      synonyms={['Wohnung']}
      example={example}
      showSpeak={false}
    />,
  )
}

function renderTeachExtras(): string {
  return renderToStaticMarkup(
    <LemmaTeach
      lang="pt"
      word="CARTÃO"
      gloss="peça retangular de plástico."
      synonyms={['bilhete', 'ficha']}
      example="Você tem cartão?"
      pos="noun"
      ipa="/kaʁˈtɐ̃w̃/"
      family={['cartões', 'carteiro', 'cartolina']}
      showSpeak={false}
    />,
  )
}

describe('LemmaTeach example sentence (ADR 0049, #246)', () => {
  test('renders exactly one sentence in the pack language when example is set', () => {
    const html = renderTeach('Wir wohnen in einem kleinen Haus.')
    expect(html).toContain('data-endcard-example')
    expect(html).toContain('lang="de"')
    expect(html).toContain('Wir wohnen in einem kleinen Haus.')
    expect(html.split('data-endcard-example').length - 1).toBe(1)
  })

  test('omits the sentence when no example is set', () => {
    expect(renderTeach(undefined)).not.toContain('data-endcard-example')
    expect(renderTeach('   ')).not.toContain('data-endcard-example')
  })
})

describe('LemmaTeach lemma extras (ADR 0055/0057, #314)', () => {
  test('renders the meta row: localized POS chip + slashed IPA under the word', () => {
    const html = renderTeachExtras()
    expect(html).toContain('data-endcard-meta')
    expect(html.split('data-endcard-meta').length - 1).toBe(1)
    expect(html).toContain('data-endcard-pos')
    expect(html).toContain('substantivo')
    expect(html).toContain('data-endcard-ipa')
    expect(html).toContain('kaʁˈtɐ̃w̃')
    // Slashes render aria-hidden so screen readers hear the bare transcription.
    expect(html).toContain('aria-hidden="true">/')
  })

  test('renders labeled Synonyms (filled) and Word family (outlined) chip groups', () => {
    const html = renderTeachExtras()
    expect(html).toContain('data-endcard-synonyms')
    expect(html).toContain('Synonyms')
    expect(html).toContain('data-endcard-family')
    expect(html.split('data-endcard-family').length - 1).toBe(1)
    expect(html).toContain('Word family')
    expect(html).toContain('cartões')
    expect(html).toContain('carteiro')
    expect(html).toContain('cartolina')
  })

  test('degrades when pos/ipa/family are all missing: no meta row, no family group', () => {
    const html = renderTeach(undefined)
    expect(html).not.toContain('data-endcard-meta')
    expect(html).not.toContain('data-endcard-pos')
    expect(html).not.toContain('data-endcard-ipa')
    expect(html).not.toContain('data-endcard-family')
    expect(html).not.toContain('Word family')
    // Synonyms still render (now labeled per ADR 0057).
    expect(html).toContain('data-endcard-synonyms')
    expect(html).toContain('Wohnung')
  })

  test('meta row renders with only ipa set (pos chip omitted)', () => {
    const ipaOnly = renderToStaticMarkup(
      <LemmaTeach
        lang="en"
        word="ACTION"
        gloss="something someone does"
        synonyms={[]}
        ipa="/ˈækʃən/"
        showSpeak={false}
      />,
    )
    expect(ipaOnly).toContain('data-endcard-meta')
    expect(ipaOnly).not.toContain('data-endcard-pos')
    expect(ipaOnly).toContain('data-endcard-ipa')
  })
})

describe('LemmaTeach screen-reader lang (#401)', () => {
  test('translated UI labels carry no lang="en"; target-language elements retain lang={lang}', async () => {
    const src = await Bun.file(new URL('./LemmaTeach.tsx', import.meta.url)).text()
    expect(src).not.toContain('lang="en"')
    for (const key of ['teach.playing', 'teach.speakFailed', 'teach.speakRetryLocal', 'teach.muteHelp', 'teach.synonyms', 'teach.wordFamily']) {
      expect(src).toContain(`t('${key}')`)
    }
    const html = renderToStaticMarkup(
      <LemmaTeach
        lang="pt"
        word="CARTÃO"
        gloss="peça retangular de plástico."
        synonyms={['bilhete']}
        example="Você tem cartão?"
        pos="noun"
        ipa="/kaʁˈtɐ̃w̃/"
        family={['cartões']}
        showSpeak
      />,
    )
    expect(html).not.toContain('lang="en"')
    // word, gloss, example, POS chip, IPA, synonym + family chips keep the pack language
    expect(html.match(/lang="pt"/g)?.length).toBeGreaterThanOrEqual(6)
  })

  test('Play.tsx teachLine keeps lang="en": the accent explanation is English by design (ADR 0053)', async () => {
    const src = await Bun.file(new URL('../../pages/Play.tsx', import.meta.url)).text()
    const endcardTeach = await Bun.file(new URL('../../pages/endcard/EndCardTeach.tsx', import.meta.url)).text()
    const accents = await Bun.file(new URL('../../engine/accents.ts', import.meta.url)).text()
    // teachLine.text comes from the English ACCENT_TEACH map, not from the UI catalog.
    expect(accents).toContain('ACCENT_TEACH')
    expect(accents).not.toContain("t('")
    // One wrapper in PlayRound (in-round), one in EndCardTeach (EndCard)
    const teachLangEn =
      (src.match(/<p\s+lang="en"\s+role="status"/g)?.length ?? 0) +
      (endcardTeach.match(/<p\s+lang="en"\s+role="status"/g)?.length ?? 0)
    expect(teachLangEn).toBe(2)
    // the grapheme itself stays in the pack language inside those wrappers
    const graphemeLang =
      (src.match(/<span lang=\{lang\} className="text-pixel-label text-accent-fg">/g)?.length ?? 0) +
      (endcardTeach.match(/<span lang=\{lang\} className="text-pixel-label text-accent-fg">/g)?.length ?? 0)
    expect(graphemeLang).toBe(2)
  })
})

describe('EndCard structural gate (ADR 0049, #246; ADR 0055, #314)', () => {
  test('Play.tsx mounts EndCard only when finished and never feeds the fields in-round', async () => {
    const src = await Bun.file(new URL('../../pages/Play.tsx', import.meta.url)).text()
    const roundSrc = await Bun.file(new URL('../../pages/hooks/useRoundState.ts', import.meta.url)).text()
    const streakSrc = await Bun.file(new URL('../../pages/hooks/useStreakCues.ts', import.meta.url)).text()
    const hint = await Bun.file(new URL('./LearnerHint.tsx', import.meta.url)).text()

    // The example flows into EndCard from the finished word entry only.
    expect(src).toContain('{finished ? (')
    const finishedAt = src.indexOf('{finished ? (')
    const endCardAt = src.indexOf('<EndCard')
    expect(endCardAt).toBeGreaterThan(finishedAt)
    expect(src).toContain('example={wordEntry.example}')
    // ADR 0055 extras flow into EndCard from the finished word entry only.
    expect(src).toContain('pos={wordEntry.pos}')
    expect(src).toContain('ipa={wordEntry.ipa}')
    expect(src).toContain('family={wordEntry.family}')
    // EndCard receives and forwards the example + extras to the teach block.
    const endcardMain = await Bun.file(new URL('../../pages/endcard/EndCard.tsx', import.meta.url)).text()
    const endcardTeach = await Bun.file(new URL('../../pages/endcard/EndCardTeach.tsx', import.meta.url)).text()
    expect(endcardMain).toContain('example?: string')
    expect(endcardTeach).toContain('example={teachExample}')
    expect(endcardMain).toContain('pos?: PackPos')
    expect(endcardMain).toContain('ipa?: string')
    expect(endcardMain).toContain('family?: string[]')
    expect(endcardTeach).toContain('pos={teachPos}')
    expect(endcardTeach).toContain('ipa={teachIpa}')
    expect(endcardTeach).toContain('family={teachFamily}')
    // Already-played daily replay carries the stored example + extras (via
    // useRoundState load effect); the finished round persists them from the
    // pack entry (via useStreakCues persistDaily).
    expect(roundSrc).toContain('example: rec.example')
    expect(streakSrc).toContain('example: entry.example')
    expect(roundSrc).toContain('pos: rec.pos')
    expect(streakSrc).toContain('pos: entry.pos')
    expect(roundSrc).toContain('ipa: rec.ipa')
    expect(streakSrc).toContain('ipa: entry.ipa')
    expect(roundSrc).toContain('family: rec.family')
    expect(streakSrc).toContain('family: entry.family')
    // In-round UI never receives example or the ADR 0055 fields.
    expect(hint).not.toContain('example')
    expect(hint).not.toContain('entry.pos')
    expect(hint).not.toContain('entry.ipa')
    expect(hint).not.toContain('entry.family')
    const inRound = src.slice(0, finishedAt)
    expect(inRound).not.toContain('wordEntry.example')
    expect(inRound).not.toContain('wordEntry.pos')
    expect(inRound).not.toContain('wordEntry.ipa')
    expect(inRound).not.toContain('wordEntry.family')
  })
})
