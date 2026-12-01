/**
 * Reintroduce-deny list (#426): lemmas that pack QA already replaced in-slot
 * (#404, ADR 0061 / #361, #360) and that `--grow` must never append again.
 *
 * Exact lines live in data/lemma-reintroduce-deny.txt (`lang WORD`, or a global
 * `WORD`). Keys go through spellingKey like everywhere else, so case and the
 * German ß/ẞ→SS fold match. This is deliberately NOT part of
 * lemma-denylist.txt: these words are not profanity/slur/violence content —
 * they are names, brands, clitics, conjugated forms, or above-band nouns —
 * so the gloss/chip/example scans of the content denylist must not see them.
 *
 * Enforcement: okLemma / growFrItFiltered / planGrowBand in
 * scripts/expand-packs.ts reject these words as candidates, and validatePack
 * in scripts/packs-check-lib.ts hard-fails a shipped hit.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spellingKey } from './lemma-denylist'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const FILE = path.join(DIR, 'data', 'lemma-reintroduce-deny.txt')

/**
 * Parse the file into a key set: `lang WORD` becomes `"lang KEY"`, a bare
 * `WORD` becomes `KEY` (global). Throws on a malformed line so a typo fails
 * loudly instead of silently allowing the word.
 */
export function parseReintroduceDeny(text: string): Set<string> {
  const out = new Set<string>()
  for (const [i, line] of text.split('\n').entries()) {
    const w = line.split('#')[0]?.trim()
    if (!w) continue
    const parts = w.split(/\s+/)
    if (parts.length === 1) {
      out.add(spellingKey(parts[0]!))
      continue
    }
    if (parts.length === 2 && /^[a-z]{2}$/i.test(parts[0]!)) {
      out.add(`${parts[0]!.toLowerCase()} ${spellingKey(parts[1]!)}`)
      continue
    }
    throw new Error(`lemma-reintroduce-deny:${i + 1}: expected "WORD" or "lang WORD", got ${JSON.stringify(w)}`)
  }
  return out
}

let cache: Set<string> | null = null

export function loadReintroduceDeny(file = FILE): Set<string> {
  if (file === FILE && cache) return cache
  const set = parseReintroduceDeny(readFileSync(file, 'utf8'))
  if (file === FILE) cache = set
  return set
}

export function resetReintroduceCache(): void {
  cache = null
}

/**
 * True when `word` is on the reintroduce-deny list for `lang` (language-scoped
 * line) or globally. spellingKey match, so `de FLEHEN` does not block an EN
 * `fleden`-shaped word and DE ß/SS spellings fold.
 */
export function isReintroduceDenied(
  word: string,
  lang?: string,
  deny: Set<string> = loadReintroduceDeny(),
): boolean {
  const w = spellingKey(word)
  const L = lang?.toLowerCase()
  if (L && deny.has(`${L} ${w}`)) return true
  return deny.has(w)
}
