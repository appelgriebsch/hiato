import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  nextPackVersion,
  PACKS_GROW_STATE_ENV,
  snapshotPackVersions,
  writeRunState,
} from './pack-version'

function withState(
  versions: Record<string, number>,
  fn: (stateFile: string) => void,
): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'hiato-pack-version-'))
  const stateFile = path.join(dir, 'state.json')
  writeRunState(stateFile, versions)
  const prev = process.env[PACKS_GROW_STATE_ENV]
  process.env[PACKS_GROW_STATE_ENV] = stateFile
  try {
    fn(stateFile)
  } finally {
    if (prev === undefined) delete process.env[PACKS_GROW_STATE_ENV]
    else process.env[PACKS_GROW_STATE_ENV] = prev
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('nextPackVersion (one bump per pack per packs:grow run)', () => {
  test('standalone run (no state env) always bumps', () => {
    delete process.env[PACKS_GROW_STATE_ENV]
    expect(nextPackVersion('en/c1.json', 5)).toBe(6)
  })

  test('first changing step of a run bumps', () => {
    withState({ 'en/c1.json': 5 }, () => {
      expect(nextPackVersion('en/c1.json', 5)).toBe(6)
    })
  })

  test('a pack already bumped this run keeps its version', () => {
    withState({ 'en/c1.json': 5 }, () => {
      expect(nextPackVersion('en/c1.json', 6)).toBe(6)
      expect(nextPackVersion('en/c1.json', 7)).toBe(7)
    })
  })

  test('a pack not in the snapshot (not selected this run) bumps normally', () => {
    withState({ 'en/c1.json': 5 }, () => {
      expect(nextPackVersion('de/a1.json', 3)).toBe(4)
    })
  })

  test('missing state file behaves like a standalone run', () => {
    const prev = process.env[PACKS_GROW_STATE_ENV]
    process.env[PACKS_GROW_STATE_ENV] = path.join(tmpdir(), 'hiato-no-such-state.json')
    try {
      expect(nextPackVersion('en/c1.json', 5)).toBe(6)
    } finally {
      if (prev === undefined) delete process.env[PACKS_GROW_STATE_ENV]
      else process.env[PACKS_GROW_STATE_ENV] = prev
    }
  })
})

describe('snapshotPackVersions', () => {
  test('records the selected langs × levels from the shipped packs', () => {
    const snap = snapshotPackVersions(['en'], ['c1', 'c2'])
    expect(Object.keys(snap).sort()).toEqual(['en/c1.json', 'en/c2.json'])
    for (const v of Object.values(snap)) expect(typeof v).toBe('number')
  })
})
