#!/usr/bin/env bun
/**
 * Verify wrangler pages deploy NDJSON output (#440).
 *
 * Reads WRANGLER_OUTPUT_FILE_PATH (NDJSON from wrangler), finds the
 * pages-deploy-detailed record, validates it, and writes outcome + url
 * to GITHUB_OUTPUT.
 *
 * Expected environment is set via EXPECTED_ENVIRONMENT ('preview' or 'production').
 * Expected commit SHA is set via SHA.
 */
import { appendFileSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export type VerifyResult = {
  ok: boolean
  outcome: string
  url?: string
  error?: string
}

/**
 * Parse and validate wrangler NDJSON deploy output.
 */
export function verifyDeployOutput(
  ndjson: string,
  expectedEnv: string,
  expectedSha: string,
): VerifyResult {
  if (expectedEnv !== 'preview' && expectedEnv !== 'production') {
    return { ok: false, outcome: '', error: `EXPECTED_ENVIRONMENT must be 'preview' or 'production', got ${JSON.stringify(expectedEnv)}` }
  }

  const records: Record<string, unknown>[] = []
  try {
    for (const line of ndjson.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      records.push(JSON.parse(trimmed) as Record<string, unknown>)
    }
  } catch (err) {
    return { ok: false, outcome: '', error: `pages deploy output is not NDJSON: ${(err as Error).message}` }
  }

  const detailed = records.filter((r) => r && r.type === 'pages-deploy-detailed')
  if (detailed.length === 0) {
    return { ok: false, outcome: '', error: 'expected one pages-deploy-detailed record, found 0' }
  }

  const notExpected = detailed.find((r) => r.environment !== expectedEnv)
  if (notExpected) {
    return {
      ok: false,
      outcome: `not-${expectedEnv}`,
      url: notExpected.url as string | undefined,
      error: `expected environment ${expectedEnv}, found ${notExpected.environment}`,
    }
  }

  const record = detailed[0]
  if (detailed.length !== 1) {
    return { ok: false, outcome: expectedEnv, url: record.url as string | undefined, error: `expected one pages-deploy-detailed record, found ${detailed.length}` }
  }
  if (record.version !== 1) {
    return { ok: false, outcome: expectedEnv, url: record.url as string | undefined, error: `unexpected pages-deploy-detailed version ${record.version}` }
  }
  const url = record.url
  if (typeof url !== 'string' || !url.startsWith('https://') || /[\r\n\s]/.test(url)) {
    return { ok: false, outcome: expectedEnv, error: 'pages-deploy-detailed url is missing or not https' }
  }
  const trigger = record.deployment_trigger as Record<string, unknown> | undefined
  const metadata = trigger?.metadata as Record<string, unknown> | undefined
  const commit = (metadata?.commit_hash as string | undefined) ?? ''
  if (commit !== expectedSha) {
    return { ok: false, outcome: expectedEnv, url, error: `commit_hash ${commit} does not match ${expectedSha}` }
  }
  return { ok: true, outcome: expectedEnv, url }
}

/**
 * Format a verify result as GITHUB_OUTPUT heredoc blocks.
 */
export function formatGitHubOutput(result: VerifyResult): string {
  let block = `outcome<<HIATO_OUTCOME\n${result.outcome}\nHIATO_OUTCOME\n`
  if (typeof result.url === 'string' && result.url.startsWith('https://') && !/[\r\n\s]/.test(result.url)) {
    block += `url<<HIATO_URL\n${result.url}\nHIATO_URL\n`
  }
  return block
}

// CLI entry point. Both sides realpath'd, because the runtime resolves
// symlinks for the main module (same pattern as node-check.mjs).
function invokedDirectly(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (invokedDirectly()) {
  const expectedEnv = process.env.EXPECTED_ENVIRONMENT ?? ''
  const expectedSha = process.env.SHA ?? ''
  const outputPath = process.env.WRANGLER_OUTPUT_FILE_PATH ?? ''
  const githubOutput = process.env.GITHUB_OUTPUT ?? ''

  let text: string
  try {
    text = readFileSync(outputPath, 'utf8')
  } catch (err) {
    console.error(`pages deploy output was not written: ${(err as Error).message}`)
    process.exit(1)
  }

  const result = verifyDeployOutput(text, expectedEnv, expectedSha)
  appendFileSync(githubOutput, formatGitHubOutput(result))

  if (!result.ok) {
    console.error(result.error)
    process.exit(1)
  }
  console.log(`pages-deploy-detailed environment=${result.outcome}`)
}
