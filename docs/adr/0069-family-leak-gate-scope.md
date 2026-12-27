# ADR 0069: Family-leak gate scope — DE/ES/PT only, FR/IT/EN deferred

- **Status**: Accepted
- **Date**: 2026-12-27
- **Deciders**: Andreas Gerlach
- **Amends**: none
- **Supersedes**: none
- **Related issues**: #193 (original gate), #440 (code review finding)

## Context

The word-family leak gate (#193) detects when a Gloss or Synonym chips
contain a token that shares a root with the lemma (e.g. DEZOITO "dez",
FREITAG "Tag"), which would spoil the answer. It currently runs only for
DE/ES/PT (`FAMILY_LANGS` in `scripts/gloss-quality.ts`).

A code review (#440) flagged that FR/IT/EN packs are not covered. The
code comment has always acknowledged this: "FR/IT/EN have hits too, add
them when those packs are cleaned."

## Decision

FR/IT/EN family-leak detection is **deferred**, not rejected. Extending
`FAMILY_LANGS` to all six languages requires:

1. Adding `FAMILY_STOP` entries for FR/IT/EN (articles, prepositions,
   conjunctions that share 3+ letters with many lemmas by chance).
2. Running detection across all 18 FR/IT/EN packs to inventory leaks.
3. Creating `family-leak-baseline.json` entries for grandfathered leaks
   (shrink-only: new leaks fail, fixed leaks must have baselines removed).
4. Fixing or replacing leaking Gloss/chip content in the packs.

This is a content QA task, not a code change. It is tracked as follow-up
work from #440 and should be scheduled as a dedicated pack-cleaning pass.

## Consequences

- FR/IT/EN packs do not benefit from family-leak detection. The stem
  spoiler gate (ADR 0023, all languages) and denylist scans still apply.
- The risk is mitigated by the existing stem-spoiler gate which catches
  the most common leak pattern (4-5 letter shared stems).
- When the content QA pass is scheduled, remove this ADR's "deferred"
  status and extend `FAMILY_LANGS` + `FAMILY_STOP` + baseline data.
