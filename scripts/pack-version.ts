/**
 * Pack `version` bumps (ADR 0006): every script that changes a pack bumps its
 * version — but at most ONCE per pack per `packs:grow` pipeline run. The
 * orchestrator snapshots the selected packs' versions into a temp state file
 * and exports its path as HIATO_PACKS_GROW_STATE; nextPackVersion() then keeps
 * the version when another step already bumped that pack during the same run.
 * Standalone script runs (no state file in the env) always bump on change.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { PackCefr, PackLang } from '../src/packs/schema'

export const PACKS_GROW_STATE_ENV = 'HIATO_PACKS_GROW_STATE'

const ROOT = path.join(import.meta.dir, '..')
const PACKS = path.join(ROOT, 'public', 'packs')

/** rel → version at pipeline-run start, for the selected langs × levels. */
export function snapshotPackVersions(
  langs: readonly PackLang[],
  levels: readonly PackCefr[],
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const lang of langs) {
    for (const cefr of levels) {
      const file = path.join(PACKS, lang, `${cefr}.json`)
      if (!existsSync(file)) continue
      const pack = JSON.parse(readFileSync(file, 'utf8')) as { version: number }
      out[`${lang}/${cefr}.json`] = pack.version
    }
  }
  return out
}

export function writeRunState(file: string, versions: Record<string, number>): void {
  writeFileSync(file, JSON.stringify(versions, null, 2) + '\n')
}

/**
 * Version to write for a changed pack. Without a run-state file (standalone
 * script run) this is always current+1. Inside a packs:grow run, a pack whose
 * on-disk version is already above its run-start snapshot keeps that version:
 * the first changing step of the run owns the single bump.
 */
export function nextPackVersion(rel: string, current: number): number {
  const stateFile = process.env[PACKS_GROW_STATE_ENV]
  if (!stateFile || !existsSync(stateFile)) return current + 1
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, number>
  const atStart = state[rel]
  if (atStart === undefined) return current + 1
  if (current > atStart) {
    console.log(
      `${rel}: version already bumped this packs:grow run (${atStart}→${current}); keeping ${current}`,
    )
    return current
  }
  return current + 1
}
