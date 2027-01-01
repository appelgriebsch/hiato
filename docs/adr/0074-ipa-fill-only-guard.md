# ADR 0074: IPA writes in `lemma-extras.ts` are fill-only

- **Status**: Accepted
- **Date**: 2027-01-01
- **Deciders**: Andreas Gerlach
- **Supersedes**: none (mirrors the #426 fill-only `mergeFamily` guard for family)
- **Related issues**: #426, #480, #482

## Context

`scripts/lemma-extras.ts` fills missing `ipa` and `family` fields from
wiktextract with a Mistral fallback (`MISTRAL_API_KEY`). Family writes go
through the #426 `mergeFamily` guard: fill up to `FAMILY_MAX`, never shrink,
never overwrite. IPA writes had no equivalent guard: `if (r.ipa && L.ipa !==
r.ipa) L.ipa = r.ipa` rewrote any shipped IPA that differed from the source,
pack-wide. A run presented as "fill the ~484 missing ES IPA values" (#480)
could therefore churn existing shipped IPA across all six ES packs and rewrite
`lemma-extras-gate.json` timestamps for unchanged values. The trade-off is
source freshness (a newer or better licensed source could carry corrected
IPA) against shipped stability (learners keep the same pronunciation data
until a deliberate change).

## Decision

IPA writes in `lemma-extras.ts` are fill-only, mirroring `mergeFamily`: a
shipped `ipa` is never overwritten by a pipeline run; only a missing `ipa` is
filled. Correcting a wrong shipped IPA is an in-slot replacement decision
under ADR 0058, not a side effect of an extras run.

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| A (chosen): fill-only guard | shipped IPA stays stable; small diff; matches the #426 family precedent | a stale shipped IPA persists until a deliberate replacement |
| B: accept the overwrite, document it | fresher source data flows in automatically | pack-wide churn; gate-log timestamp rewrites; surprises reviewers |

## Consequences

- Extras runs only add IPA; review diffs show additions, not rewrites.
- `lemma-extras-gate.json` churn shrinks to genuinely new entries.
- A shipped IPA that a newer source would correct stays until someone replaces
  it in-slot (ADR 0058). Revisit if a licensed source proves clearly better
  than what shipped.
