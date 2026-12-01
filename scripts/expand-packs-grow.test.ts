import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const REPO = path.join(import.meta.dir, '..')
const CEFRS = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2']

/** rel -> sha256 of every pack file, to prove a dry-run writes nothing. */
function snapshotPacks(): Record<string, string> {
  const root = path.join(REPO, 'public', 'packs')
  const out: Record<string, string> = {}
  for (const lang of readdirSync(root)) {
    for (const name of readdirSync(path.join(root, lang))) {
      if (!name.endsWith('.json')) continue
      out[`${lang}/${name}`] = createHash('sha256')
        .update(readFileSync(path.join(root, lang, name)))
        .digest('hex')
    }
  }
  return out
}

describe('expand-packs --grow --dry-run (fixture candidates, ADR 0058 / #328)', () => {
  test('prints per-band capacity for every selected pack and writes nothing', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hiato-grow-'))
    const candidates: Record<string, string[]> = {}
    for (const cefr of CEFRS) {
      candidates[`en/${cefr}`] = ['ZEPPELIN', 'QUINOA', 'BUNGALOW', 'KIOSK', 'LANTERN', 'MARATHON']
    }
    const fixture = path.join(dir, 'candidates.json')
    writeFileSync(fixture, JSON.stringify(candidates))

    const before = snapshotPacks()
    const res = spawnSync(
      'bun',
      ['scripts/expand-packs.ts', '--grow', '--dry-run', '--lang=en'],
      {
        cwd: REPO,
        env: { ...process.env, HIATO_GROW_CANDIDATES: fixture },
        encoding: 'utf8',
        timeout: 180_000,
      },
    )
    expect(res.status).toBe(0)
    expect(res.stderr).not.toContain('Error')
    for (const cefr of CEFRS) {
      // ADR 0058: packs grow append-only past 400, so the existing count is data-dependent.
      expect(res.stdout).toMatch(new RegExp(`en/${cefr}: existing \\d+, capacity \\d+`))
      expect(res.stdout).toMatch(new RegExp(`\\| en/${cefr} \\| \\d+ \\|`))
    }
    expect(res.stdout).toContain('bandTarget')
    expect(res.stdout).toContain('dry-run: skip gloss/synonym generation and pack writes')
    // Zero changes under public/packs/.
    expect(snapshotPacks()).toEqual(before)
  })

  test('accent-only twins of shipped lemmas are dropped from the grow plan (ADR 0028 addendum)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hiato-grow-accent-'))
    // BOÎTE ships in fr/a1, so BOITE must not be appended to fr/a2 even though
    // foldKey keeps the accents distinct; ZYXWVQ is a clean control candidate.
    const candidates: Record<string, string[]> = {
      'fr/a2': ['BOITE', 'ZYXWVQ'],
    }
    const fixture = path.join(dir, 'candidates.json')
    writeFileSync(fixture, JSON.stringify(candidates))

    const before = snapshotPacks()
    const res = spawnSync(
      'bun',
      ['scripts/expand-packs.ts', '--grow', '--dry-run', '--lang=fr', '--levels=a2'],
      {
        cwd: REPO,
        env: { ...process.env, HIATO_GROW_CANDIDATES: fixture },
        encoding: 'utf8',
        timeout: 180_000,
      },
    )
    expect(res.status).toBe(0)
    expect(res.stderr).not.toContain('Error')
    expect(res.stdout).toContain('fr/a2: ceiling/accent guards dropped 1 candidates')
    // Only the control candidate survives into the capacity count.
    expect(res.stdout).toMatch(/fr\/a2: existing \d+, capacity 1,/)
    expect(snapshotPacks()).toEqual(before)
  })

  test('reintroduce-deny words are dropped from the grow plan (#426)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hiato-grow-deny-'))
    // ALMA and TREMENS are on scripts/data/lemma-reintroduce-deny.txt (ADR 0061
    // IT replacements) and are not shipped, so only the deny file can drop them;
    // ZYXWVQ is a clean control candidate.
    const candidates: Record<string, string[]> = {
      'it/a1': ['ALMA', 'TREMENS', 'ZYXWVQ'],
    }
    const fixture = path.join(dir, 'candidates.json')
    writeFileSync(fixture, JSON.stringify(candidates))

    const before = snapshotPacks()
    const res = spawnSync(
      'bun',
      ['scripts/expand-packs.ts', '--grow', '--dry-run', '--lang=it', '--levels=a1'],
      {
        cwd: REPO,
        env: { ...process.env, HIATO_GROW_CANDIDATES: fixture },
        encoding: 'utf8',
        timeout: 180_000,
      },
    )
    expect(res.status).toBe(0)
    expect(res.stderr).not.toContain('Error')
    // Only the control candidate survives into the capacity count.
    expect(res.stdout).toMatch(/it\/a1: existing \d+, capacity 1,/)
    expect(res.stdout).toMatch(/\| it\/a1 \| \d+ \| 1 \| \d+ \| \d+ \| 1 \|/)
    expect(snapshotPacks()).toEqual(before)
  })

  test('--levels=a1 scopes the run to one band and never counts higher-level items for it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hiato-grow-levels-'))
    // One candidate that is already shipped in en/a2 (a higher level): it must
    // be excluded from en/a1 capacity via the cross-pack fold-key `taken` set.
    const a2 = JSON.parse(
      readFileSync(path.join(REPO, 'public/packs/en/a2.json'), 'utf8'),
    ) as { lemmas: { word: string }[] }
    const shippedA2Word = a2.lemmas[0]!.word.toUpperCase()
    const candidates: Record<string, string[]> = {
      'en/a1': ['ZYXWVQ', 'QZVWXJ', 'JXQWVZ', 'ZQXVWJ', 'XVQZWJ', shippedA2Word],
      'en/a2': ['AAAAAA'],
    }
    const fixture = path.join(dir, 'candidates.json')
    writeFileSync(fixture, JSON.stringify(candidates))

    const before = snapshotPacks()
    const res = spawnSync(
      'bun',
      ['scripts/expand-packs.ts', '--grow', '--dry-run', '--lang=en', '--levels=a1'],
      {
        cwd: REPO,
        env: { ...process.env, HIATO_GROW_CANDIDATES: fixture },
        encoding: 'utf8',
        timeout: 180_000,
      },
    )
    expect(res.status).toBe(0)
    expect(res.stderr).not.toContain('Error')
    // Only the selected band is planned/reported.
    expect(res.stdout).toMatch(/en\/a1: existing \d+, capacity 5,/)
    expect(res.stdout).not.toMatch(/en\/a2:/)
    expect(res.stdout).toContain('| en/a1 |')
    expect(res.stdout).not.toContain('| en/a2 |')
    // Zero changes under public/packs/.
    expect(snapshotPacks()).toEqual(before)
  })
})
