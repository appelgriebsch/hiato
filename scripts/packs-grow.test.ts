import { spawnSync } from 'node:child_process'
import { describe, expect, test } from 'bun:test'
import path from 'node:path'

const REPO = path.join(import.meta.dir, '..')

function runGrow(args: string[]) {
  return spawnSync('bun', ['run', 'scripts/packs-grow.ts', ...args], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 60_000,
  })
}

describe('packs:grow orchestrator (ADR 0058, #410)', () => {
  test('--dry-run prints the full step sequence in order and runs nothing', () => {
    const res = runGrow(['--dry-run', '--lang=en', '--levels=c1,c2'])
    expect(res.status).toBe(0)
    expect(res.stderr).not.toContain('Error')
    const out = res.stdout
    const seq = [
      'bun run packs:expand -- --grow --lang=en --levels=c1,c2',
      'bun run scripts/example-sentences.ts --lang=en --levels=c1,c2',
      'bun run scripts/lemma-extras.ts --lang=en --levels=c1,c2',
      'bun run scripts/build-lemma-pos.ts --lang=en --levels=c1,c2',
      'bun run scripts/apply-lemma-pos.ts --lang=en --levels=c1,c2',
      'bun run packs:check',
      'bun test',
      'bun run lint',
    ]
    let prev = -1
    for (const cmd of seq) {
      const i = out.indexOf(cmd)
      expect(i).toBeGreaterThanOrEqual(0)
      expect(i).toBeGreaterThan(prev)
      prev = i
    }
    expect(out).toContain('dry-run: no step executed')
  })

  test('multiple languages expand once per language but share the other steps', () => {
    const res = runGrow(['--dry-run', '--lang=en,de', '--levels=c1'])
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('--grow --lang=en --levels=c1')
    expect(res.stdout).toContain('--grow --lang=de --levels=c1')
    expect(res.stdout).toContain('example-sentences.ts --lang=en,de --levels=c1')
    expect(res.stdout).toContain('lemma-extras.ts --lang=en,de --levels=c1')
    // one shared tail, not one per language
    expect(res.stdout.match(/bun run packs:check/g)?.length).toBe(1)
  })

  test('--lang=all expands all six languages', () => {
    const res = runGrow(['--dry-run', '--lang=all', '--levels=a1'])
    expect(res.status).toBe(0)
    for (const lang of ['en', 'pt', 'de', 'es', 'fr', 'it']) {
      expect(res.stdout).toContain(`--grow --lang=${lang} --levels=a1`)
    }
  })

  test('invalid --lang/--levels fail before any step runs', () => {
    const badLang = runGrow(['--dry-run', '--lang=xx'])
    expect(badLang.status).not.toBe(0)
    expect(badLang.stderr).toContain('invalid --lang=xx')
    const badLevel = runGrow(['--dry-run', '--levels=z9'])
    expect(badLevel.status).not.toBe(0)
    expect(badLevel.stderr).toContain('invalid --levels=z9')
    expect(runGrow(['--dry-run', '--bogus']).status).not.toBe(0)
  })
})
