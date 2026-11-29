/**
 * One-shot pack growth pipeline (ADR 0058, #410):
 *
 *   bun run packs:grow --lang=en --levels=c1,c2
 *
 * runs the growth steps in order and fails fast on the first non-zero exit:
 *   1. bun run packs:expand -- --grow --lang=… --levels=…   (one run per language)
 *   2. bun run scripts/example-sentences.ts --lang=… --levels=…
 *   3. bun run scripts/lemma-extras.ts --lang=… --levels=…
 *   4. bun run scripts/build-lemma-pos.ts --lang=… --levels=… &&
 *      bun run scripts/apply-lemma-pos.ts --lang=… --levels=…
 *   5. bun run packs:check && bun test && bun run lint
 *
 * Every step is scoped to the same --lang/--levels. The orchestrator also
 * snapshots the selected packs' versions (HIATO_PACKS_GROW_STATE) so each
 * pack's `version` is bumped at most once per run across all steps
 * (scripts/pack-version.ts).
 *
 * `--lang=all` expands every pack language. `--dry-run` prints the exact
 * command sequence without executing it.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  PACKS_GROW_STATE_ENV,
  snapshotPackVersions,
  writeRunState,
} from './pack-version'
import {
  isPackCefr,
  isPackLang,
  PACK_CEFR_LEVELS,
  PACK_LANGS,
  type PackCefr,
  type PackLang,
} from '../src/packs/schema'

const ROOT = path.join(import.meta.dir, '..')

function parseArgs(argv: string[]): {
  langs: PackLang[]
  levels: PackCefr[]
  dryRun: boolean
} {
  let langs: PackLang[] = []
  let levels: PackCefr[] = []
  let dryRun = false
  for (const a of argv) {
    if (a === '--dry-run') dryRun = true
    else if (a.startsWith('--lang=')) {
      for (const v of a.slice('--lang='.length).split(',')) {
        const id = v.trim().toLowerCase()
        if (id === 'all') langs.push(...PACK_LANGS)
        else if (isPackLang(id)) langs.push(id)
        else throw new Error(`invalid --lang=${id}`)
      }
    } else if (a.startsWith('--levels=')) {
      for (const v of a.slice('--levels='.length).split(',')) {
        const id = v.trim().toLowerCase()
        if (!isPackCefr(id)) throw new Error(`invalid --levels=${id}`)
        levels.push(id)
      }
    } else throw new Error(`unknown arg ${a}`)
  }
  return {
    langs: [...new Set(langs.length ? langs : [...PACK_LANGS])],
    levels: [...new Set(levels.length ? levels : [...PACK_CEFR_LEVELS])],
    dryRun,
  }
}

function stepList(langs: PackLang[], levels: PackCefr[]): [label: string, args: string[]][] {
  const langArg = `--lang=${langs.join(',')}`
  const levelArg = `--levels=${levels.join(',')}`
  return [
    // packs:expand --grow takes a single --lang, so one run per language.
    ...langs.map(
      (lang) =>
        [
          `packs:expand --grow --lang=${lang}`,
          ['run', 'packs:expand', '--', '--grow', `--lang=${lang}`, levelArg],
        ] as [string, string[]],
    ),
    ['example-sentences', ['run', 'scripts/example-sentences.ts', langArg, levelArg]],
    ['lemma-extras', ['run', 'scripts/lemma-extras.ts', langArg, levelArg]],
    // The `packs:pos` alias cannot forward args through its `&&`, so call the
    // two POS scripts directly with the same --lang/--levels scope (#410).
    ['build-lemma-pos', ['run', 'scripts/build-lemma-pos.ts', langArg, levelArg]],
    ['apply-lemma-pos', ['run', 'scripts/apply-lemma-pos.ts', langArg, levelArg]],
    ['packs:check', ['run', 'packs:check']],
    ['bun test', ['test']],
    ['lint', ['run', 'lint']],
  ]
}

function main() {
  const { langs, levels, dryRun } = parseArgs(process.argv.slice(2))
  const steps = stepList(langs, levels)

  if (dryRun) {
    for (const [label, args] of steps) console.log(`$ bun ${args.join(' ')}  # ${label}`)
    console.log('dry-run: no step executed')
    return
  }

  // Snapshot the selected packs' versions so every step's change bumps each
  // pack at most once for the whole run (scripts/pack-version.ts).
  const stateDir = mkdtempSync(path.join(tmpdir(), 'hiato-packs-grow-'))
  const stateFile = path.join(stateDir, 'pack-versions.json')
  writeRunState(stateFile, snapshotPackVersions(langs, levels))
  const env = { ...process.env, [PACKS_GROW_STATE_ENV]: stateFile }
  try {
    for (const [label, args] of steps) {
      console.log(`\n=== ${label} ===`)
      console.log(`$ bun ${args.join(' ')}`)
      const res = spawnSync('bun', args, { cwd: ROOT, stdio: 'inherit', env })
      const code = res.status ?? 1
      if (code !== 0) {
        console.error(`packs:grow: step "${label}" failed (exit ${code}) — aborting`)
        process.exit(code)
      }
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true })
  }
  console.log('\npacks:grow: all steps passed')
}

main()
