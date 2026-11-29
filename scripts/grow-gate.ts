/**
 * #410: --grow gates every appended lemma with the same checks packs:check
 * runs after the write — stem spoiler (ADR 0023, #179), word-family leak
 * (#193) and the hint ceiling — so a grow run can never ship a pack that
 * fails the checker. Pure — no I/O.
 */
import { familyLeakTokens, stemSpoilerTokens } from './gloss-quality'
import { hintCeilingViolations, type HintCeilingInputs } from './hint-ceiling'
import { nfcUpper } from './lemma-denylist'
import {
  isFrPersonGloss,
  isItNameOrPlaceGloss,
  isNameOrPlaceGloss,
  isPersonNameGloss,
} from './name-gloss'
import type { SelectLang } from './pack-select'

export type GrownLemma = {
  word: string
  gloss?: string
  synonyms?: readonly string[]
}

export type GrowGateContext = Pick<
  HintCeilingInputs,
  'lemmaEasiestBand' | 'stemCache' | 'enEasiestTag'
> & {
  /**
   * Person-name list (lemma-names.txt). When present, a listed lemma whose
   * gloss names a person also drops — the same rule packs:check applies
   * (packs-check-lib "person-name gloss"). The lang-specific FR/IT and
   * DE/ES/PT name-or-place gloss rules apply regardless.
   */
  names?: ReadonlySet<string>
}

export type GrowGateResult = {
  /** False when the gloss leaks a stem/family or sits above the pack's hint ceiling — drop the lemma. */
  ok: boolean
  /** Chips that survive the gate (stem/family leaks and above-ceiling tokens removed). */
  synonyms: string[]
  /** Human-readable gate findings, for the grow log. */
  reasons: string[]
}

/**
 * Gate one appended lemma at `packBand`. A gloss leak, gloss ceiling hit, or
 * person/place-name gloss drops the lemma (`ok: false`); a chip leak or chip
 * ceiling hit only trims that chip from `synonyms`.
 */
export function gateGrownLemma(
  lang: SelectLang,
  packBand: string,
  lemma: GrownLemma,
  ctx: GrowGateContext,
): GrowGateResult {
  const { word } = lemma
  const gloss = lemma.gloss ?? ''
  const chips = [...(lemma.synonyms ?? [])]
  const reasons: string[] = []

  // #423: the person/place-name gloss rules packs:check enforces
  // (packs-check-lib.ts "person-name gloss") so a grow can never write a
  // lemma the checker would reject — TONINO shipped through --grow before.
  const nameGlossHit =
    (ctx.names?.has(nfcUpper(word)) === true && isPersonNameGloss(gloss, lang)) ||
    (lang === 'fr' && isFrPersonGloss(gloss)) ||
    (lang === 'it' && isItNameOrPlaceGloss(gloss)) ||
    isNameOrPlaceGloss(gloss, lang)
  if (nameGlossHit) {
    reasons.push('person/place-name gloss (packs:check parity)')
  }

  const glossLeaks = [
    ...stemSpoilerTokens(gloss, word),
    ...familyLeakTokens(gloss, word, lang),
  ]
  if (glossLeaks.length) {
    reasons.push(`gloss leaks via "${glossLeaks.join('", "')}"`)
  }
  const glossHits = hintCeilingViolations({
    lang,
    packBand,
    gloss,
    synonyms: chips,
    ...ctx,
  }).filter((h) => h.kind === 'gloss')
  if (glossHits.length) {
    reasons.push(
      `gloss tokens above ceiling: ${glossHits
        .map((h) => `"${h.token}" is ${h.band.toUpperCase()}`)
        .join(', ')}`,
    )
  }

  const synonyms: string[] = []
  for (const chip of chips) {
    const leaks = [
      ...stemSpoilerTokens(chip, word),
      ...familyLeakTokens(chip, word, lang),
    ]
    if (leaks.length) {
      reasons.push(`chip "${chip}" leaks via "${leaks.join('", "')}"`)
      continue
    }
    const chipHits = hintCeilingViolations({
      lang,
      packBand,
      gloss: '',
      synonyms: [chip],
      ...ctx,
    })
    if (chipHits.length) {
      reasons.push(
        `chip "${chip}" above ceiling: ${chipHits
          .map((h) => `"${h.token}" is ${h.band.toUpperCase()}`)
          .join(', ')}`,
      )
      continue
    }
    synonyms.push(chip)
  }

  return {
    ok: glossLeaks.length === 0 && glossHits.length === 0 && !nameGlossHit,
    synonyms,
    reasons,
  }
}
