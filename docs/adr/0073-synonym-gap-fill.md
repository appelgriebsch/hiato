# ADR 0073: Synonym gap-fill writer for shipped packs (`packs:synonyms`)

- **Status**: Proposed
- **Date**: 2027-01-01
- **Deciders**: Andreas Gerlach
- **Supersedes**: none (complements ADR 0023 chip rules and the ADR 0058 append-only write pattern)
- **Related issues**: pack-coverage review findings (synonym gap-fill suggestion)

## Context

`scripts/synonym-generate.ts` fills missing synonym-cache keys, but every
existing entry point that reaches it (`expand-packs.ts` default, `--grow`,
fr/it frequency mode) also selects or appends lemmas and rewrites packs from
sources. None of them gap-fills chips for **already-shipped** lemmas, so a
pack whose coverage drifted low (or was reviewed as low) could only be fixed
by hand-editing pack JSON. Review findings repeatedly suggested "run synonym
generation targeting the lowest-coverage packs", which had no runnable form.

Two parity gaps made a naive writer dangerous:

1. **Generation gates were weaker than `packs:check`.** `filterSynonymChips`
   lacked the person/place-name list check `validatePack` applies to chips
   (the same class of gap as the `gateFamilyEntry` fix for family chips), and
   nothing on the generation side applied the hint ceiling, which
   `checkHintCeiling` scores on synonym tokens too.
2. **Pack writes are pinned.** Any chip added to a shipped pack changes its
   canonical bytes, so ADR 0058 requires a version bump, a `pack-pin.json`
   refresh, and the byte-budget guard must still pass on projected bytes.

## Decision

Add `scripts/synonym-gap-fill.ts` (`bun run packs:synonyms`), a writer that:

- Targets in-scope packs below their own `packs:check` coverage threshold
  (A1–B1 gate-aware floor 0.8, B2–C2 warn 0.7 — the same metrics
  `checkSynonymCoverage` scores), or the N lowest with `--lowest=N`; scoping
  via `--lang=` / `--levels=` as in the other pack scripts.
- Fills chips only for shipped lemmas that have **no** `synonyms` key:
  settled cache entries first (settled `[]` = unique referent, never
  retried), Mistral (`generateSynonyms`, `MISTRAL_API_KEY`) for unsettled
  keys. Lemmas that already ship chips are never touched; no lemma is
  appended, removed, or reordered (ADR 0058).
- Gates every chip at write time with full `packs:check` parity:
  `filterSynonymChips` (denylist, name list, Hunspell membership, spoiler,
  stem/family leak, cap — the name-list check was added to
  `filterSynonymChips` itself so all generation paths share it) plus the hint
  ceiling evaluated per chip against the pack band, mirroring
  `checkHintCeiling`. A chip that fails any gate is not written; the lemma
  simply keeps no chips.
- Fails closed: no Hunspell dicts or no committed hint-ceiling caches → no
  writes; the ADR 0058 byte budget is re-checked on projected bytes before
  the first write; changed packs get `nextPackVersion` and a
  `pack-pin.json` refresh.
- `--dry-run` plans without Mistral calls or writes.

Cache entries keep whatever `generateSynonyms` settled (including chips later
filtered by the hint ceiling) — a cache `[]` still means unique referent, so
ceiling-filtered chips are never written back into the cache as `[]`.

## Consequences

- Low-coverage packs become fixable with one command instead of hand edits,
  and the run cannot ship a pack `packs:check` would fail.
- `filterSynonymChips` now drops capitalized name-list chips on every
  generation path (synonym-generate, expand-packs `cleanSynonyms`, gap-fill),
  closing the chip-side parity gap; `synonymCoverageRatio` (the A1–B1 floor
  metric) inherits the stricter predicate, which only affects packs that
  `validatePack` already fails.
- The script writes pack files, `scripts/data/pack-pin.json`, and
  `scripts/data/synonym-cache/<lang>.json`; all three are committed together,
  then `bun run packs:check` must pass.
