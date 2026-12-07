# ADR 0068: EndCard save CTA saves to Pocket only — Home hint, no pocket deep link

- **Status**: Accepted
- **Date**: 2026-12-07
- **Deciders**: Andreas Gerlach
- **Amends**: ADR 0043
- **Supersedes**: none
- **Related issues**: #219 (original CTA), #436 (this change)

## Context

ADR 0043 shipped "Practice this word" on a lost Daily as save **plus** a deep
link into the pocket play path (`goPracticeWord` → `/play?mode=pocket&id=…`),
so the button jumped straight into a Pocket round with the actual word
selected. That navigation is not intended: GLOSSARY.md defines the action as
"adds a lost Daily word to the Pocket", and the learner already has a Pocket
entry point on Home (`Pocket(n)` chip → bottom sheet → Retry). The Pocket
round for the just-saved word remains reachable from Home → Pocket → Retry.

## Decision

The lost-Daily EndCard action (relabeled "Save to pocket") **only adds the
lemma to the Pocket** (idempotent `addToPocket`, replace-oldest confirm when
the slot is full, both unchanged) and then **navigates to Home** with a
one-shot router-state note that renders as a `role="status"` hint next to the
Pocket chip ("Saved to pocket — find it under Pocket", plus an "already in
your pocket" variant), in all six UI locales per ADR 0062. It no longer
navigates into `/play?mode=pocket`. The now-dead navigation path
(`goPracticeWord`, the `pocketNote` one-shot note UI in Play,
`pocketNoteFromState`) is removed; `pocketRetryHref` stays for the Pocket
sheet Retry and the Pocket EndCard Retry. The replace-oldest confirm button
is relabeled "Replace and save".

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| Save only + navigate Home with hint (chosen) | Matches GLOSSARY wording; Pocket reachable from Home as designed; smallest complete change | One extra tap for learners who want an instant retry |
| Keep ADR 0043 deep link into pocket play | Instant retry | Jumps with the word selected — reported as unintended; contradicts GLOSSARY "Save" definition |
| Save only, stay on EndCard with inline note | No navigation at all | EndCard has no Home context; learner still has to find the Pocket |

## Grill decisions (2026-12-07, requester)

1. **Land on Home** after the save, not on the EndCard, not in a pocket round.
2. **New typed i18n keys in all 6 locales** for the Home hint (ADR 0062 catalog).
3. **Relabel both** the action ("Save to pocket") and the replace-oldest confirm ("Replace and save").
4. **Full cleanup** of the dead `goPracticeWord` / `pocketNote` path and its pinning tests; `pocketRetryHref` stays.
5. **One-shot `role="status"` note on Home** via router state, mirroring `home.pocketCleared`.

## Consequences

- `shouldShowPractice` (`src/lib/pocket-save.ts`) stays the gate (`mode === 'daily' && !won`); Practice and Pocket EndCards stay action-free.
- Replace-oldest confirm (ADR 0034, #83/#85) and the multi-tab re-check
  (`decideConfirmReCheck`) are unchanged; Cancel keeps the EndCard, Confirm
  saves and navigates Home. Cap stays 5 per lang×CEFR slot.
- Pocket play stays streak-immune: it never calls `recordDailyWin`; the pocket
  never touches streaks, Clerk, or D1 (ADR 0034 hard boundary).
- `pocketNoteFromState` is replaced by a Home-note parser; the Play one-shot
  note banner and its copy keys (`play.noteSaved`, `play.noteAlready`) are
  removed; `play.practiceThisWord` becomes `play.saveToPocket`.
- Copy tests (`src/pages/copy.test.ts`) and `pocket-save.test.ts` are updated
  to the new labels, keys, and removed path.
- Revisit when a deliberate instant-retry CTA is wanted again: it must be an
  explicit separate action, not bundled into Save.
