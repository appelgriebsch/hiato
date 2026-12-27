import { describe, expect, test } from 'bun:test'
import { formatGitHubOutput, verifyDeployOutput } from './verify-deploy-output.mjs'

const SHA = 'a'.repeat(40)

function makeRecord(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'pages-deploy-detailed',
    version: 1,
    environment: 'preview',
    url: 'https://abc123.hiato.pages.dev',
    deployment_id: 'dep-123',
    deployment_trigger: { metadata: { commit_hash: SHA } },
    ...overrides,
  })
}

describe('verifyDeployOutput', () => {
  test('passes a valid preview record', () => {
    const result = verifyDeployOutput(makeRecord(), 'preview', SHA)
    expect(result.ok).toBe(true)
    expect(result.outcome).toBe('preview')
    expect(result.url).toBe('https://abc123.hiato.pages.dev')
  })

  test('passes a valid production record', () => {
    const result = verifyDeployOutput(
      makeRecord({ environment: 'production', url: 'https://hiato.pages.dev' }),
      'production',
      SHA,
    )
    expect(result.ok).toBe(true)
    expect(result.outcome).toBe('production')
  })

  test('fails when EXPECTED_ENVIRONMENT is invalid', () => {
    const result = verifyDeployOutput(makeRecord(), 'staging', SHA)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('EXPECTED_ENVIRONMENT')
  })

  test('fails when the output is not NDJSON', () => {
    const result = verifyDeployOutput('not json at all', 'preview', SHA)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not NDJSON')
  })

  test('fails when no pages-deploy-detailed record exists', () => {
    const result = verifyDeployOutput(JSON.stringify({ type: 'other' }), 'preview', SHA)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('found 0')
  })

  test('fails when environment does not match expected', () => {
    const result = verifyDeployOutput(
      makeRecord({ environment: 'production' }),
      'preview',
      SHA,
    )
    expect(result.ok).toBe(false)
    expect(result.outcome).toBe('not-preview')
    expect(result.error).toContain('expected environment preview, found production')
  })

  test('fails when multiple detailed records exist', () => {
    const ndjson = [makeRecord(), makeRecord()].join('\n')
    const result = verifyDeployOutput(ndjson, 'preview', SHA)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('found 2')
  })

  test('fails when version is not 1', () => {
    const result = verifyDeployOutput(makeRecord({ version: 2 }), 'preview', SHA)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('version 2')
  })

  test('fails when url is not https', () => {
    const result = verifyDeployOutput(
      makeRecord({ url: 'http://insecure.example.com' }),
      'preview',
      SHA,
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not https')
  })

  test('fails when commit_hash does not match SHA', () => {
    const result = verifyDeployOutput(
      makeRecord({ deployment_trigger: { metadata: { commit_hash: 'b'.repeat(40) } } }),
      'preview',
      SHA,
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('does not match')
  })

  test('skips empty lines in NDJSON', () => {
    const ndjson = `\n${makeRecord()}\n\n`
    const result = verifyDeployOutput(ndjson, 'preview', SHA)
    expect(result.ok).toBe(true)
  })
})

describe('formatGitHubOutput', () => {
  test('formats outcome and url as heredoc blocks', () => {
    const out = formatGitHubOutput({ ok: true, outcome: 'preview', url: 'https://example.pages.dev' })
    expect(out).toContain('outcome<<HIATO_OUTCOME\npreview\nHIATO_OUTCOME\n')
    expect(out).toContain('url<<HIATO_URL\nhttps://example.pages.dev\nHIATO_URL\n')
  })

  test('omits url when missing', () => {
    const out = formatGitHubOutput({ ok: false, outcome: 'not-preview' })
    expect(out).toContain('outcome<<HIATO_OUTCOME\nnot-preview\nHIATO_OUTCOME\n')
    expect(out).not.toContain('HIATO_URL')
  })

  test('omits url when not https', () => {
    const out = formatGitHubOutput({ ok: false, outcome: 'preview', url: 'http://evil.com' })
    expect(out).not.toContain('HIATO_URL')
  })

  test('omits url when it contains whitespace', () => {
    const out = formatGitHubOutput({ ok: false, outcome: 'preview', url: 'https://exa mple.com' })
    expect(out).not.toContain('HIATO_URL')
  })
})
