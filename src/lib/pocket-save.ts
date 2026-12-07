import { POCKET_CAP } from './pocket'

/**
 * EndCard "Save to pocket" gate (ADR 0043 / #219, amended by ADR 0068 / #436;
 * was Save in ADR 0034). Daily lose only — never practice or pocket, never any win.
 */
export function shouldShowPractice(mode: string, won: boolean): boolean {
  return mode === 'daily' && !won
}

export type PocketSavedNote = 'saved' | 'already'

/** Router state from the EndCard save CTA (ADR 0068). Anything else is not a note. */
export function pocketSavedFromState(state: unknown): PocketSavedNote | null {
  if (!state || typeof state !== 'object') return null
  const note = (state as { pocketSaved?: unknown }).pocketSaved
  return note === 'saved' || note === 'already' ? note : null
}

/** The note copy itself is UI copy — Home renders it via t() (ADR 0062). */

/**
 * Gate replace-oldest confirm when Practice this word is pressed.
 * Full slot + new word → confirm first. Duplicates are keep-first no-ops
 * and must not prompt (addToPocket is idempotent).
 */
export function needsReplaceOldestConfirm(
  slotCount: number,
  wordAlreadyInPocket: boolean,
  cap: number = POCKET_CAP,
): boolean {
  return !wordAlreadyInPocket && slotCount >= cap
}

/**
 * Gloss-only row label for the pocket sheet (#85).
 * No lemma field — an empty gloss must not fall back to the spelling; it
 * returns null and the caller renders the localized "Meaning not saved"
 * (t('pocket.meaningNotSaved'), ADR 0062).
 */
export function pocketListLabel(entry: { gloss?: string }): string | null {
  return typeof entry.gloss === 'string' && entry.gloss.trim().length > 0
    ? entry.gloss
    : null
}

/**
 * Pocket retry route (#84 load effect keys off `seed`).
 * One `encodeURIComponent` on the raw id — do not also run URLSearchParams,
 * which would double-encode `|`.
 */
export function pocketRetryHref(id: string, seed: number): string {
  return `/play?mode=pocket&id=${encodeURIComponent(id)}&seed=${seed}`
}

export type ConfirmReCheckDecision = 'commit' | 'duplicate' | 'refresh'

/**
 * Re-check pocket slot on Confirm before commit (Avery W3 / multi-tab TOCTOU).
 * Snapshot was taken when entering confirm; freshSlot is a live re-read.
 * Oldest is slot[0] (oldest-first from listPocketStored).
 */
export function decideConfirmReCheck(
  snapshotOldestId: string,
  freshSlot: ReadonlyArray<{ id: string }>,
  currentWordId: string,
  cap: number = POCKET_CAP,
): ConfirmReCheckDecision {
  if (freshSlot.some((e) => e.id === currentWordId)) return 'duplicate'
  if (freshSlot.length < cap) return 'commit'
  const oldestId = freshSlot[0]?.id
  if (oldestId !== snapshotOldestId) return 'refresh'
  return 'commit'
}
