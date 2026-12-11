# 0068. EN pack growth via wordhoard frequency windows and FR/IT A1 ceiling raise

- **Status**: Proposed
- **Date**: 2026-12-02
- **Deciders**: Project maintainers
- **Supersedes**: none (amends ADR 0029 source scope and ADR 0058 option D, FR/IT grow-ceiling wording, and related band-cut notes)
- **Related issues**: #411, #429, #430, #431, #432, #433, #434

## Context

Research ticket #411 asked how to grow packs after English sources run out. A later measured `--grow --dry-run` on `main` at `4dc5768` (2 Dec 2026, 13:50 Europe/Berlin) is the baseline. The EN figures in #411 are stale and must not be reused.

At that revision:

- EN A1 (740), A2 (922), C1 (673), and C2 (593) are **source-exhausted** on the current ADR 0029 sources (full CEFR-J content-POS pool for A1–B2; full Octanove pool for C1/C2). Official capacity is 0. EN B1 and B2 are already at the 1000 cap.
- DE and ES still have residual current-source headroom that can reach 1000 (append 66+1+1+1 and 1). PT is already at 1000 at every level.
- FR A1 can append 4 lemmas, to 820, and then the current `FR_RANK_CEILING_GROW.a1 = 2500` is empty. IT A1 is already empty at that ceiling (679). IT A2 can take 1 more lemma, to 1000. Other FR/IT levels are at the cap, with leftover capacity in higher windows.

ADR 0058 option D had deferred wordhoard `en` and Tatoeba lemmas pending a licence review, and had rejected 7ESL (not redistributable) and CEFRLex (banned by ADR 0029). This decision records the review outcome as a **repo reading of existing licence files and source notices, not a legal review**.

Wordhoard v0.1.0 is already an approved CC-BY-SA-4.0 source for DE, ES, FR, and IT (ADR 0029 / ADR 0040). The `en` table is already in the downloaded database but is not wired into `realGrowCandidates` for English. FrequencyWords `en_50k` has the same content licence posture as the existing PT source. Tatoeba is already the example-sentence source (ADR 0048, CC-BY 2.0 FR) and is not adopted as a lemma source.

`loadWordhoardContent` already selects `frequency_rank AS rank` for FR/IT grow. Comments in `scripts/fr-pack.ts` and wording in ADR 0058 still say `cefr_estimate`. That wording is stale and will be corrected.

The 1000-lemma cap and the append-only rule in ADR 0058 stay. `#426`/`#427` reintroduce-deny guards stay in force and are not reopened here.

## Decision

- Keep the **1000 cap**. Do not permanently lower `bandTarget`s until a new-source or ceiling-raise dry-run has been seen.
- Grow current-source residuals first (DE/ES to 1000, IT A2 to 1000, FR A1 to 820), append-only, `version+1`, refresh `pack-pin.json`. Bump `BAND_TARGETS` only for IT A2 in that slice.
- Then raise FR/IT A1 `FR_RANK_CEILING_GROW` cuts in the same contiguous way as #410: A1 `hi` also moves A2 `lo`; only unused candidates are appended; shipped higher-band lemmas are not moved. IT A1 must also be allowed to take unused B1-window candidates. A new `--grow --dry-run` is required before any 1000 claim. Stale `cefr_estimate` comments in the FR/IT grow path are fixed as part of that change. An optional tight Italian `-SI` reflexive citation-form filter may land if it is tested and does not drop valid infinitives.
- **Amend ADR 0029** so wordhoard `en` (CC-BY-SA-4.0) is an approved English lemma source, selected by **frequency-rank windows** of the same family as PT/DE/ES, never by `cefr_estimate`.
- Wire that source first for **EN C1/C2 only**. Those packs are already CC-BY-SA-4.0 (Octanove). Provenance copy (About, NOTICE, THIRD-PARTY, `licenses.ts`, README) must describe the method as a **tagged add-on + frequency-rank** combination. `checkPackLicense` stays on the SA band for C1/C2. POS comes from wordhoard UPOS via `packs:pos`. New lemmas get a hint ceiling once they are in a Pack. Frequency lemmas must **not** be written into `en-easiest-cefr.json` with invented CEFR tags. Token scoring remains fail-open; cache load remains fail-closed. A wired dry-run must record `appendBreaksCeiling` counts before append. The EN denylist and names lists must be audited before that append.
- **Do not** mix share-alike wordhoard lemmas into EN A1/A2 CEFR-J packs until a dual-licence design exists: `checkPackLicense` and `LicenseKey` accept a dual pack; both inbound terms are named without relicensing CEFR-J; a per-lemma `source` field or sidecar exists; About says which lemmas are which. That mix also requires a CEFR-J overlap measurement of the frequency-A1 unused set and a post-ceiling dry-run. Until that work is explicitly unblocked, EN A1/A2 stay at 740/922.
- FrequencyWords `en_50k` is a **fallback only**, used if wordhoard `en` (and any later approved A1/A2 mix) still leaves a short pack. It has no POS column. Tatoeba stays sentences-only (ADR 0048). Banned lists in ADR 0029 stay banned.

The number **0068** is the next free ADR on `main`. `docs/adr/0067-grow-final-parity-gate.md` already occupies 0067. Open PR #422 still proposes a different ADR 0067 against an older base; that collision is for #422 to resolve and is not this file.

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| A (chosen) — residual grow, then FR/IT A1 ceiling raise, then wordhoard `en` on frequency windows for C1/C2, with A1/A2 mix and FrequencyWords deferred | Reuses an already-credited source; C1/C2 stay in one SA band; frequency windows can fill the measured gaps before ceiling; no banned lists; cap stays 1000 | A1/A2 remain short until a dual-licence design; wordhoard EN A1 unused 598 is pre-ceiling; subtitle-heavy candidates need a denylist/names audit |
| B — fill EN A1/A2 immediately by mixing SA lemmas into CEFR-J packs with pack-level copy only | Faster path to 1000 | Does not name both inbound terms per lemma; risks implying CEFR-J is share-alike |
| C — select wordhoard `en` by `cefr_estimate` | Looks like a CEFR tag | Measured unused A1/A2 estimate bands are 25 and 48 and cannot fill the cap; the field is estimated, not syllabus-tagged |
| D — Tatoeba tokens as a lemma source | Already used for sentences | Inflected surface forms, no CEFR or frequency rank, different licence; ADR 0048 is sentences-only |
| E — permanently lower EN and FR/IT A1 `bandTarget`s | Hides exhaustion | Abandons the 1000 cap without trying a licensed window or source change |
| F — FrequencyWords `en_50k` as the first new EN source | Same posture as PT; incremental lemmas exist | No POS; still needs ceiling and denylist work; wordhoard already supplies UPOS and is already in the tree |

## Consequences

- ADR 0029's English source list gains wordhoard `en` for frequency-rank grow, starting at C1/C2. CEFR-J remains the A1–B2 source until a later dual-licence amendment. Octanove remains the tagged C-level add-on; wordhoard frequency-rank lemmas may be appended in the same SA packs.
- ADR 0058 option D is reversed only for wordhoard `en`. Tatoeba-as-lemmas stays rejected. FR/IT A1 grow ceilings may be raised under the contiguous-band rule already used in #410. Stale `cefr_estimate` wording is no longer treated as the grow contract; `frequency_rank` is.
- Implementers must not promise 1000 for FR/IT A1 or for EN C1/C2 until the relevant dry-run, including ceiling drops, is recorded.
- About, NOTICE, THIRD-PARTY, and `licenses.ts` must change when C1/C2 first take wordhoard lemmas. That copy is descriptive, not a legal opinion.
- Revisit when: a dual-licence design for EN A1/A2 is proposed; a wired C1/C2 dry-run cannot reach 1000 and FrequencyWords fallback is needed; or a FR/IT A1 dry-run after a ceiling raise still falls short.
