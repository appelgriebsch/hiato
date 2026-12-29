import { withSecurityHeaders } from '../../src/deploy/harden'
import type { PackLang } from '../../src/packs/schema'

/**
 * POST /api/tts — Voxtral cloud speech proxy (ADR 0071, #458).
 *
 * Unauthenticated by design: Hiato is a consumer PWA with no accounts. Rate
 * limiting is the sole compensating control against abuse of the paid key.
 *
 * Cloudflare Pages Functions cannot export Durable Object classes (the Pages
 * bundler strips non-route exports), so rate limiting is a single in-memory
 * burst layer: 30 req/min per IP, per-isolate. There is no cross-isolate
 * daily cap — cost control relies on the opt-in nature of the feature and
 * monitoring the Mistral usage dashboard. See ADR 0071 for the tradeoff.
 *
 * The letters-only lemma rule ([\p{L}\p{M}]+) also blocks Voxtral markup
 * injection ([pause], [pace=slow]) — brackets and digits are rejected.
 */

const MISTRAL_TTS_URL = 'https://api.mistral.ai/v1/audio/speech'
const TTS_MODEL = 'voxtral-mini-tts-3-1'
const UPSTREAM_TIMEOUT_MS = 15_000

const LEMMA_MAX = 20
const LETTERS_ONLY = /^[\p{L}\p{M}]+$/u
const PACK_LANGS = new Set(['en', 'de', 'es', 'pt', 'fr', 'it'])

const VOICE_BY_LANG: Record<PackLang, string> = {
  en: 'voice_478',
  de: 'voice_481',
  es: 'voice_483',
  pt: 'voice_480',
  fr: 'voice_592',
  it: 'voice_482',
}

const BURST_LIMIT = 30
const BURST_WINDOW_MS = 60_000

type TtsEnv = {
  MISTRAL_API_KEY?: string
}

type TtsBody = {
  lemma?: unknown
  lang?: unknown
}

/** Per-isolate burst counter. Resets 60s after the first hit. */
const burstCounters = new Map<string, { count: number; resetAt: number }>()

/** Test seam: current number of tracked burst entries. */
export function burstCounterSize(): number {
  return burstCounters.size
}

function checkBurst(ip: string): boolean {
  const now = Date.now()
  // Sweep stale entries so the Map does not grow without bound.
  for (const [key, entry] of burstCounters) {
    if (now >= entry.resetAt) burstCounters.delete(key)
  }
  let entry = burstCounters.get(ip)
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + BURST_WINDOW_MS }
    burstCounters.set(ip, entry)
  }
  if (entry.count >= BURST_LIMIT) return false
  entry.count += 1
  return true
}

function jsonError(status: number, error: string): Response {
  return withSecurityHeaders(
    Response.json({ ok: false, error }, { status }),
    { 'cache-control': 'no-store' },
  )
}

function parseBody(body: unknown): { lemma: string; lang: PackLang } | null {
  if (!body || typeof body !== 'object') return null
  const rec = body as TtsBody
  if (typeof rec.lemma !== 'string') return null
  const lemma = rec.lemma.trim()
  if (lemma.length < 1 || lemma.length > LEMMA_MAX) return null
  if (!LETTERS_ONLY.test(lemma)) return null
  if (typeof rec.lang !== 'string' || !PACK_LANGS.has(rec.lang)) return null
  return { lemma, lang: rec.lang as PackLang }
}

export async function onRequestPost(context: {
  request: Request
  env?: TtsEnv
}): Promise<Response> {
  const env = context.env ?? {}
  const ip =
    context.request.headers.get('cf-connecting-ip') ?? 'unknown'

  let rawBody: unknown
  try {
    rawBody = await context.request.json()
  } catch {
    return jsonError(400, 'bad_request')
  }
  const parsed = parseBody(rawBody)
  if (!parsed) return jsonError(400, 'bad_request')

  if (!checkBurst(ip)) return jsonError(429, 'rate_limited')

  const apiKey = env.MISTRAL_API_KEY
  if (!apiKey) return jsonError(502, 'upstream_error')

  let upstream: Response
  try {
    upstream = await fetch(MISTRAL_TTS_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: TTS_MODEL,
        input: parsed.lemma,
        voice_id: VOICE_BY_LANG[parsed.lang],
        response_format: 'mp3',
      }),
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      return jsonError(504, 'upstream_timeout')
    }
    return jsonError(502, 'upstream_error')
  }

  if (!upstream.ok) return jsonError(502, 'upstream_error')

  let bytes: Uint8Array
  try {
    const payload = (await upstream.json()) as { audio_data?: unknown }
    if (typeof payload.audio_data !== 'string') {
      return jsonError(502, 'upstream_error')
    }
    const binary = atob(payload.audio_data)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
  } catch {
    return jsonError(502, 'upstream_error')
  }

  return withSecurityHeaders(
    new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    }),
    { 'cache-control': 'no-store' },
  )
}
