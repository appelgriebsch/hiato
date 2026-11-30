/**
 * #410: --grow gates every appended lemma with the same checks packs:check
 * runs after the write — stem spoiler (ADR 0023, #179), word-family leak
 * (#193) and the hint ceiling — so a grow run can never ship a pack that
 * fails the checker. Pure — no I/O.
 */
import { familyLeakTokens, stemSpoilerTokens } from './gloss-quality'
import {
  buildLemmaEasiestBand,
  hintCeilingViolations,
  type HintCeilingHit,
  type HintCeilingInputs,
  type PackCefr,
} from './hint-ceiling'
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
  /** Gloss tokens that leak the lemma stem/family — fed back as forbidden words on regeneration. */
  leaks: string[]
  /** Gloss tokens above the pack's hint ceiling — fed back as forbidden words on regeneration. */
  hits: HintCeilingHit[]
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
    leaks: glossLeaks,
    hits: glossHits,
  }
}

export type GateKeptFixpointResult = {
  /** The stable kept set per band: every survivor passes the gate against the map of exactly the survivors. */
  keptByBand: Record<string, string[]>
  /** Words dropped by the fixpoint, with the 1-based pass they dropped on. */
  dropped: { word: string; band: string; reasons: string[]; pass: number }[]
  /** Words whose chips were trimmed, mapped to the surviving chips. */
  trimmed: Record<string, string[]>
}

/**
 * Final parity fixpoint for a --grow run (#410, checker parity): re-gate the
 * kept appends against the easiest-band map of exactly the kept set, iterating
 * until stable. A lemma can pass a gate pass only because another lemma that
 * drops in that same pass still resolves one of its gloss tokens at a lower
 * band (de/a1 UNIFORM shipped with "Kleidung" while KLEIDUNG was dropped in
 * the final pass); without this fixpoint such a lemma is written and
 * packs:check then fails. Gate-only — pure, no regeneration, no I/O.
 *
 * The kept set shrinks monotonically, so the loop terminates without the cap;
 * `maxPasses` is only a safety bound — when it is reached with drops still
 * pending the function throws rather than return a non-fixpoint kept set
 * (#423 review: a truncated fixpoint is exactly the final-pass coupling bug).
 */
export function gateKeptFixpoint(
  lang: SelectLang,
  levels: readonly PackCefr[],
  keptByBand: Record<string, string[]>,
  shipped: readonly { cefr: string; lemmas: { word: string }[] }[],
  glossOf: (word: string) => string | undefined,
  chipsOf: (word: string) => readonly string[],
  ctx: Omit<GrowGateContext, 'lemmaEasiestBand'>,
  maxPasses = 8,
): GateKeptFixpointResult {
  const kept: Record<string, string[]> = {}
  for (const cefr of levels) kept[cefr] = [...(keptByBand[cefr] ?? [])]
  const dropped: GateKeptFixpointResult['dropped'] = []
  const trimmed: Record<string, string[]> = {}
  for (let pass = 0; pass < maxPasses; pass++) {
    const projected = shipped.map((p) => ({
      cefr: p.cefr,
      lemmas: [
        ...p.lemmas.map((l) => ({ word: l.word })),
        ...(kept[p.cefr] ?? []).map((w) => ({ word: w })),
      ],
    }))
    const gateCtx: GrowGateContext = {
      ...ctx,
      lemmaEasiestBand: buildLemmaEasiestBand(lang, projected),
    }
    let droppedThisPass = 0
    for (const cefr of levels) {
      const survivors: string[] = []
      for (const w of kept[cefr] ?? []) {
        const chips = [...chipsOf(w)]
        const gate = gateGrownLemma(
          lang,
          cefr,
          { word: w, gloss: glossOf(w), synonyms: chips },
          gateCtx,
        )
        if (gate.synonyms.length !== chips.length) trimmed[w] = gate.synonyms
        if (!gate.ok) {
          dropped.push({ word: w, band: cefr, reasons: gate.reasons, pass: pass + 1 })
          droppedThisPass++
          continue
        }
        survivors.push(w)
      }
      kept[cefr] = survivors
    }
    if (!droppedThisPass) break
    if (pass === maxPasses - 1) {
      throw new Error(
        `gateKeptFixpoint: ${droppedThisPass} word(s) still dropping after ${maxPasses} passes — refusing to return a non-fixpoint kept set`,
      )
    }
  }
  return { keptByBand: kept, dropped, trimmed }
}
