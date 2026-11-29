# ADR 0058: Pack depth — append-only growth of all 36 packs to per-band targets

- **Status**: Accepted
- **Date**: 2026-11-20
- **Deciders**: Andreas Gerlach
- **Supersedes**: none (amends ADR 0026, ADR 0028, ADR 0040 addendum)
- **Related issues**: #305, EPIC #327, sub-tickets #328–#334; amendment: #357–#361, #369
- **Amended**: 2026-11-25 (see Amendment: scope and proper-noun lemmas)

## Context

Every shipped pack (`public/packs/{lang}/{cefr}.json`, 36 packs) has exactly 400 lemmas (ADR 0026 target, pin-enforced by `PACK_LEMMA_COUNT = 400` in `scripts/pack-pin.ts`). Daily picks one word per day via `hash(date|lang|cefr) % n` (`src/engine/daily.ts`) and Practice draws from the same pack, so at n=400 a learner at one lang×CEFR repeats a Daily word after ~400 days (#305). Deeper packs mean a longer Daily runway and more variety. Growth must not break the guards that exist today: the pack-pin slot stability check (CI), the #208 exclusive-band/accent-pair guard, the Hunspell verdict cache (`hunspell-verdicts.json`, fail-closed in CI), the license matrix (ADR 0029), the hint ceiling, and the offline model (ADR 0006: packs runtime-cached in SW `hiato-packs`, `maxEntries: 30`, plus a one-language localStorage mirror).

## Decision

Grow **all 36 packs append-only**: existing lemmas keep their array slots; new lemmas are appended. Per-band target = min(dry-run source capacity, **1000** lemmas per pack); floor is **350 for every band including C2** (ADR 0028's C2 floor of 200 goes away when the widened window covers 350). Sources stay exactly ADR 0029 — widened frequency-rank windows for DE/ES/PT B2–C2 and FR/IT, raised `cefr_estimate` ceilings for FR/IT A1–B1, full CEFR-J content-POS pool for EN A1–B2, full Octanove pool for EN C1/C2. No new source, so NOTICE, About, and `src/packs/licenses.ts` do not change. This amends ADR 0026 (target is no longer ~400), ADR 0028 (within-band fill is now the growth mechanism; bands stay exclusive), and the ADR 0040 addendum (A1–B1 are unfrozen **once** for `--grow`; frozen again afterwards — later edits need their own decision).

Guards: `pack-pin.ts` checks count ∈ [350, bandTarget] instead of == 400, keeping order/body hashes and slot stability (append-only passes, reorder/removal fails). `packs:check` gains a fail-closed budget check: ≤ **2.5 MB per language** (6 packs) and ≤ **12 MB total**; SW `maxEntries` stays 30 and the SW/localStorage loading code is unchanged — a `version+1` bump per touched pack refreshes cached packs through the existing NetworkFirst/version-check path. New lemmas pass every existing gate (hangman 3–10, denylist, Hunspell verdict cache committed, name-gloss, spoiler, pack-language gloss, synonym coverage, hint ceiling, exclusive bands, accent-pair allowlist), get Mistral glosses/synonyms from the committed caches, and get CEFR-gated example sentences (gate v2 in `example-gate.json`).

Rollout: one prep PR (#328: guards + `--grow` mode + tests, no pack data), then one PR per language (#333 EN, #332 PT, #329 DE, #331 ES, #334 FR, #330 IT), each green through CI (slot guard, `packs:check` incl. budget and verdict-committed, build, `bun test`, Playwright) and the existing CI-gated staging→promote deploy (ADR 0042).

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| A — append-only growth of all 36 packs within ADR 0029 sources, per-band targets capped at 1000 (chosen) | Longer Daily runway at every level; pin slot guard and daily picks for existing words stay stable; no license-review surface | Needs a deliberate unfreeze of A1–B1; Mistral spend for new glosses/synonyms (cached, bounded); EN C-level pools are tight, so EN targets may land below the cap |
| B — grow only B2–C2 (the expand write-set) | No unfreeze needed | A1–B1 stay at 400 — the levels learners dwell on longest keep the short runway |
| C — keep 400 lemmas, add depth via examples/synonyms only | Cheap | Does not lengthen the Daily runway, which is the issue's stated value |
| D — add new sources (7ESL, CEFRLex, Tatoeba-mined lemmas, wordhoard `en` for EN) | Bigger pools | 7ESL is not redistributable; CEFRLex is banned by ADR 0029; Tatoeba/wordhoard-en need new per-source license bands and license review |

## Consequences

- Pack files grow roughly linearly (~170 B/lemma); the budget guard caps one language at 2.5 MB (fits the ~5 MB localStorage quota with the existing memory-cache fallback) and all packs at 12 MB. Packs are still not precached at install (ADR 0006), so the install-time SW precache is unchanged.
- The Daily pick for a given date shifts once per pack when n changes (`hash % n`); existing words keep slots (pin green) and per-date Daily records are unaffected. Practice availability is unchanged in shape (`lemmasExcludingDaily`).
- `packs:expand --grow` is the only mode that may write a1–b1 for en/pt/de/es, and it refuses to rewrite existing slots; `--dry-run` reports per-band capacity and sets the `bandTarget` table.
- Hunspell verdict cache must be regenerated locally (`bun run packs:check`) and committed per language PR; CI fails closed on a miss, as today.
- Revisit if: a band cannot reach 350 from its widened source (record the exception here), or the budget guard starts failing at target sizes.

## Amendment: scope and proper-noun lemmas (2026-11-25)

- **Scope.** This ADR applies to the full pack, slots 0–999, and not only to the slots added by growth.
- **Proper-noun lemmas.** Slot stability keeps the position of valid lemmas. It does not protect a lemma that is a person name, a trade or brand name, a city or place name, or a similar proper noun. Such a lemma is replaced in its own slot wherever it is found, in any slot from 0 to 999, slots 0–399 included. The slot keeps its index, the pack `version` is bumped, and `scripts/data/pack-pin.json` is refreshed. Reordering and removing slots stay forbidden.
- **Lemmas only.** The replacement rule applies to lemmas only. Person names, trade or brand names, city and place names, and similar proper nouns stay allowed in example sentences.
- **Consequences.** Pack size (n) does not change, so Daily and Practice picks keep their slots. A pick that lands on a replaced slot shows the replacement word from the next pack version on.

## Amendment: #410 low-band window re-partition (2026-11-28)

- **Windows.** `LOW_BAND_WINDOWS` (`scripts/pack-select.ts`) re-partitioned from `[0,1500]` / `[1500,3000]` / `[3000,4000]` to `[0,2500]` / `[2500,3600]` / `[3600,4000]` on the hangman-filtered DE/ES/PT frequency lists; `FR_RANK_CEILING_GROW` (`scripts/fr-pack.ts`) raised from `{ a1: 1500, a2: 3000, b1: 6000 }` to `{ a1: 2500, a2: 5000, b1: 10000 }`. Windows stay contiguous and non-overlapping with B2–C2 (ADR 0028): b1 still ends at 4000 where b2 begins, and the FR/IT rank bands only widen upwards. Motivation (#410): the low bands of the frequency-list languages were window-limited, not gate-limited — `--grow --dry-run` found no more in-window candidates even though the packs sat below both `bandTarget` and the 1000 cap (es/a1 capacity 0, fr/a1 room 0 at the old committed target).
- **Targets.** `BAND_TARGETS` refreshed from the new dry-run report to the new `min(existing + capacity, 1000)` values: `de.a1` 840→1000, `es.a1` 858→1000, `fr.a1` 810→820, `it.a1` 671→680, `it.a2` 935→1000. All other values unchanged. (`fr.a1`/`it.a1` landed lower than the raw window math first suggested because the `--grow` FR/IT filter now applies the #366 name list exactly like `okLemma` does for DE/ES/PT — 61 of the 71 raw fr/a1 window candidates were listed names.)
- **Guards unchanged.** Append-only (`assertGrowAppendOnly`), fold-key exclusivity across all six packs, denylist (ADR 0065/0066), Hunspell verdict cache, person-name list, hint ceiling, budget guard, and the pin range `[350, bandTarget]` are all enforced exactly as before; only the window/ceiling constants and the committed targets moved. Two selection-time alignments included: the `--grow` FR/IT candidate filter (`growFrItFiltered`) now applies `listedNameRejected` like the DE/ES/PT `okLemma` path, so `capacity` no longer overcounts name-listed words for fr/it (pinned by `expand-packs-name-gate.test.ts`); and `--grow` now drops candidates that would push an unresolved gloss/synonym token of a lower pack above its hint ceiling (`appendBreakIndex`/`appendBreaksCeiling` in `scripts/hint-ceiling.ts`), because appending a lemma grows the easiest-band map and can otherwise make committed lower-pack lemmas violate (de: ABSCHNITT appended to c2 broke STÜCK's "Abschnitt" chip in a2). With the guard, the dry-run `capacity` for the five target bands is unchanged (a1 appends cannot break lower packs; a2 targets sit at the 1000 cap).
- **Write-time gate.** `--grow` also gates every appended lemma after gloss/synonym generation with the same checks `packs:check` runs after the write (`gateGrownLemma` in `scripts/grow-gate.ts`): stem spoiler (ADR 0023, #179), word-family leak (#193), and the hint ceiling, evaluated against the projected post-grow easiest-band map (all six shipped packs plus the kept appends, iterated to a fixpoint because dropping a low-band append can raise another append's hint tokens). A gloss leak or above-ceiling gloss token drops the appended lemma; a leaking or above-ceiling chip is trimmed and the cleaned chips are written back to the synonym cache. Generation no longer produces these leaks in the first place: `glossRejected` (`scripts/expand-packs.ts`) rejects stem/family-leaking glosses and `filterSynonymChips` (`scripts/synonym-chips.ts`) drops leaking chips, so the caches stay clean. This closes the gap where a grow wrote e.g. en/c2 METALLED with "metal" in the gloss and en/c1 CHISELLED with the C2 chip "etched", which `packs:check` then failed.
- **One-shot entry point.** `bun run packs:grow --lang=en --levels=c1,c2` (`scripts/packs-grow.ts`) runs the full growth sequence and fails fast on the first non-zero exit: `packs:expand -- --grow` (one run per language, since `--grow` takes a single `--lang`), then `scripts/example-sentences.ts` and `scripts/lemma-extras.ts` with the same `--lang`/`--levels`, then `packs:pos`, then the gates `packs:check && bun test && bun run lint`. `--dry-run` prints the exact command sequence without executing it (pinned by `scripts/packs-grow.test.ts`).
