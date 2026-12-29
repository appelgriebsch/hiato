import { withSecurityHeaders } from '../../src/deploy/harden'
import type { PackLang } from '../../src/packs/schema'

/**
 * POST /api/tts — Voxtral cloud speech proxy (ADR 0071, #458).
 *
 * Unauthenticated by design: Hiato is a consumer PWA with no accounts. Rate
 * limiting is the sole compensating control against abuse of the paid key.
 *
 * Rate limiting uses the Cloudflare Cache API: 30 req/min per IP. The counter
 * is stored as a cache entry with a 60s TTL, so it is shared across isolates
 * within a data center (unlike an in-memory Map, which is per-isolate).
 * Eventually consistent across data centers — a distributed abuser could
 * exceed the limit slightly. No dashboard configuration, no paid plan needed.
 * An in-memory per-isolate fallback takes over when the Cache API is
 * unavailable, so a cache outage does not disable rate limiting entirely.
 *
 * Cloudflare Pages Functions cannot export Durable Object classes (the Pages
 * bundler strips non-route exports), so a DO-based daily cap is not possible
 * on Pages. Cost control relies on the opt-in nature of the feature and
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

const RATE_LIMIT = 30
const WINDOW_SECONDS = 60

type TtsEnv = {
  MISTRAL_API_KEY?: string
}

type TtsBody = {
  lemma?: unknown
  lang?: unknown
}

/** Minimal Cache API surface so tests can inject a mock. */
type CacheLike = {
  match: (key: string) => Promise<Response | undefined>
  put: (key: string, response: Response) => Promise<void>
}

function getCache(): CacheLike | null {
  try {
    const c = (globalThis as { caches?: { default?: CacheLike } }).caches
    return c?.default ?? null
  } catch {
    return null
  }
}

/**
 * In-memory fallback counter, used only when the Cache API is unavailable.
 * Per-isolate (weaker than the Cache API's per-data-center sharing) but
 * prevents a cache outage from disabling rate limiting entirely.
 * Stale entries are swept on each check.
 */
const fallbackCounters = new Map<string, { count: number; resetAt: number }>()

function checkFallback(ip: string): boolean {
  const now = Date.now()
  for (const [key, entry] of fallbackCounters) {
    if (now >= entry.resetAt) fallbackCounters.delete(key)
  }
  let entry = fallbackCounters.get(ip)
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + WINDOW_SECONDS * 1000 }
    fallbackCounters.set(ip, entry)
  }
  if (entry.count >= RATE_LIMIT) return false
  entry.count += 1
  return true
}

/**
 * Check and increment the rate-limit counter for `ip`, serialized per IP
 * within this isolate. Returns true when the request is allowed.
 *
 * The Cache API read-modify-write is not atomic: two concurrent requests
 * could both read count N and both write N+1. Chaining per IP closes that
 * race inside one isolate. Cross-isolate and cross-data-center races remain
 * (the cache is eventually consistent) — the limit stays a conservative
 * compensating control, not a hard guarantee.
 *
 * Primary path: Cloudflare Cache API — the counter is a cache entry with a
 * 60s TTL, shared across isolates within a data center. Eventually consistent
 * across data centers.
 *
 * Fallback path: in-memory per-isolate counter, used when the Cache API is
 * unavailable or throws. Weaker (per-isolate) but prevents a cache outage
 * from disabling rate limiting entirely.
 */
const rateLimitChains = new Map<string, Promise<boolean>>()

function checkRateLimit(ip: string): Promise<boolean> {
  const prev = rateLimitChains.get(ip) ?? Promise.resolve(true)
  const next = prev.catch(() => true).then(() => checkRateLimitInner(ip))
  rateLimitChains.set(ip, next)
  void next.then(
    () => {
      if (rateLimitChains.get(ip) === next) rateLimitChains.delete(ip)
    },
    () => {
      if (rateLimitChains.get(ip) === next) rateLimitChains.delete(ip)
    },
  )
  return next
}

async function checkRateLimitInner(ip: string): Promise<boolean> {
  const cache = getCache()
  if (!cache) return checkFallback(ip)
  const cacheKey = `https://ratelimit.internal/tts/${ip}`
  try {
    const cached = await cache.match(cacheKey)
    const raw = cached ? parseInt(await cached.text(), 10) : 0
    // Guard against NaN from empty or corrupted cache bodies — treat as zero
    // rather than poisoning the counter with 'NaN'.
    const count = Number.isNaN(raw) ? 0 : raw
    if (count >= RATE_LIMIT) return false
    await cache.put(
      cacheKey,
      new Response(String(count + 1), {
        headers: { 'cache-control': `max-age=${WINDOW_SECONDS}` },
      }),
    )
    return true
  } catch {
    return checkFallback(ip)
  }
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

  if (!(await checkRateLimit(ip))) return jsonError(429, 'rate_limited')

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
