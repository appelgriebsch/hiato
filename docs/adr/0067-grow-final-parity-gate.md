# ADR 0067: `--grow` final parity fixpoint + forbidden-token regeneration (#410/#423 follow-up)

- **Status**: Proposed
- **Date**: 2026-11-30
- **Deciders**: Andreas Gerlach
- **Supersedes**: none (sharpens the ADR 0058 §"write-time gate" and the #423 regenerate-on-drop fix in `scripts/expand-packs.ts`)
- **Related issues**: #410, #423

## Context

The `--grow` write-time gate iterates up to 8 passes: each pass gates the kept
appends against the projected post-grow easiest-band map, drops failures,
regenerates their glosses with the band-aware prompt, and re-queues them for the
next pass. Two gaps let a pack that `packs:check` would fail slip through:

1. **Final-pass coupling.** A pass gates against the map of the *previous*
   pass's kept set. A lemma can pass only because another lemma dropped in that
   same pass still resolved one of its gloss tokens at a lower band. When that
   happens on the last pass there is no further pass to catch it: de/a1
   **UNIFORM** was written with gloss "gleiche Kleidung für eine Gruppe" while
   KLEIDUNG (fold KLEIDUNG, stem KLEID@a2) was dropped in the same final pass,
   so `packs:check` then failed with `gloss token "Kleidung" is A2 (stem→KLEID)`.
2. **Stale cache across runs.** A lemma dropped on the final pass kept its
   gloss-cache entry, and `generateGlosses` only regenerates entries that fail
   the quality-only `glossRejected` filter — a cached gloss that fails *only*
   the hint ceiling was never re-made, so every later run re-dropped the same
   word with the same gloss (de/a1 stalled at +1…+5 per run).
3. **Deterministic re-failure in-run.** Regeneration retries at temperature
   0.2 returned the *same* over-ceiling gloss (es/a1 BÉISBOL → "pelota" is A2,
   8 identical drops in one run), so the 8-pass fixpoint never converged for
   those words.

## Decision

- `gateKeptFixpoint` (`scripts/grow-gate.ts`, pure): after the pass loop,
  `--grow` re-gates the kept set against the easiest-band map of **exactly the
  kept appends**, iterating until stable (gate-only, no regeneration). Dropped
  words are logged and their gloss-cache entries deleted. This makes the
  shipped kept set self-consistent, matching what `packs:check` evaluates.
- Dropped lemmas' gloss-cache entries are now **always** deleted (previously
  only when another pass followed), so a ceiling-only failure can never stick
  across runs.
- The gate result carries structured findings (`leaks`, `hits`), and
  regeneration passes them as per-lemma `"(do NOT use: …)"` annotations in the
  gloss prompt (accumulated across passes), so a retry cannot repeat the same
  over-ceiling token.

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| A — final parity fixpoint + always-delete + forbidden-token prompt (chosen) | Closes the checker-parity hole; self-healing across runs; retries actually vary | Slightly more prompt tokens on retries |
| B — only extend the pass loop by one gate-only pass | Smaller diff | Still leaves stale cache entries across runs and deterministic re-failures |
| C — post-hoc gloss rewrite to allowed vocabulary | No Mistral re-calls | Invents synonyms mechanically; gloss quality risk (ADR 0023 spoiler rule) |

## Consequences

- A `--grow` run can no longer write a pack that fails `packs:check` on the hint
  ceiling via the final-pass coupling; `gateKeptFixpoint` is unit-tested with
  the UNIFORM/KLEIDUNG case (`scripts/grow-gate.test.ts`).
- Repeated `--grow` runs converge instead of stalling: each run regenerates
  exactly the words that failed, with every rejected token forbidden.
- Residual gap: a band whose remaining head-of-window candidates all need
  above-band gloss vocabulary (de/a1) still cannot reach its bandTarget — the
  dry-run `append` flag stays > 0 there and is reported, not hidden.
- Revisit if: the forbidden-token prompt still yields deterministic failures,
  or a band stalls above its bandTarget after several runs.

## Amendment: #423 review — last-pass cache save (2026-11-30)

The "always deleted" rule above had one hole: `saveGlossCache` sat inside the
`if (pass + 1 < 8)` guard, so gloss entries deleted on the literal last gate
pass (`pass === 7`) were dropped in memory but never written — and the
post-fixpoint save only fires when the fixpoint itself dropped something. In
the 8-passes-exhausted edge the stale over-ceiling gloss stayed on disk, the
exact cross-run stall this ADR claims to have closed. `scripts/expand-packs.ts`
now saves the gloss cache whenever a pass deleted any entry
(`if (retryWords.length) saveGlossCache(...)`), independent of the pass guard.
