import { withSecurityHeaders } from '../../src/deploy/harden'
import type { PackLang } from '../../src/packs/schema'

/**
 * POST /api/tts — Voxtral cloud speech proxy (ADR 0071, #458).
 *
 * Unauthenticated by design: Hiato is a consumer PWA with no accounts. Rate
 * limiting is the sole compensating control against abuse of the paid key.
 *
 * Rate limiting uses the Cloudflare Cache API: 30 req/min per IP, fixed
 * 60s window. The counter is stored as a JSON cache entry { count, resetAt }
 * whose TTL matches the remaining window time, so the entry expires exactly
 * at the window boundary. Each write does not extend the window. The entry is
 * shared across isolates within a data center (unlike an in-memory Map, which
 * is per-isolate). Eventually consistent across data centers — a distributed
 * abuser could exceed the limit slightly. No dashboard configuration, no paid
 * plan needed. An in-memory per-isolate fallback takes over when the Cache API
 * is unavailable, so a cache outage does not disable rate limiting entirely.
 * Old bare-number cache entries are read as { count: N, resetAt: now + 60s }.
 *
 * The burst limit is checked before body parsing, so invalid requests also
 * consume burst budget. The 24-hour caps use one atomic Durable Object call
 * after validation. Requests without a cf-connecting-ip header are rejected.
 *
 * The letters-only lemma rule ([\p{L}\p{M}]+) also blocks Voxtral markup
 * injection ([pause], [pace=slow]) — brackets and digits are rejected.
 */

const MISTRAL_TTS_URL = 'https://api.mistral.ai/v1/audio/speech'
const TTS_MODEL = 'voxtral-mini-tts-3-1'
const UPSTREAM_TIMEOUT_MS = 15_000

const LEMMA_MAX = 20
const REQUEST_BODY_MAX_BYTES = 4096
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
const DAILY_IP_LIMIT = 200
const DAILY_GLOBAL_LIMIT = 10_000
const DAILY_WINDOW_SECONDS = 86_400
const BUDGET_DO_NAME = 'tts-budget'
const SWEEP_THRESHOLD = 1000

type TtsBudgetPair = {
  ipKey: string
  ipLimit: number
  globalKey: string
  globalLimit: number
  windowSeconds: number
}

type TtsBudgetStub = {
  checkAndIncrementPair: (request: TtsBudgetPair) => Promise<boolean>
}

type TtsBudgetNamespace = {
  idFromName: (name: string) => unknown
  get: (id: unknown) => TtsBudgetStub
}

type TtsEnv = {
  MISTRAL_API_KEY?: string
  TTS_BUDGET?: TtsBudgetNamespace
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
 * Stale entries are swept only when the map grows past SWEEP_THRESHOLD,
 * avoiding an O(n) scan on every request.
 */
export const fallbackCounters = new Map<string, { count: number; resetAt: number }>()

function checkFallback(ip: string): boolean {
  const now = Date.now()
  if (fallbackCounters.size > SWEEP_THRESHOLD) {
    for (const [key, entry] of fallbackCounters) {
      if (now >= entry.resetAt) fallbackCounters.delete(key)
    }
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
 * Primary path: Cloudflare Cache API — the counter is a JSON cache entry
 * { count, resetAt } with a TTL matching the remaining window time, shared
 * across isolates within a data center. Fixed 60s window: the entry expires
 * at the window boundary, not 60s after each write. Eventually consistent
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

/** Cache entry format: JSON { count, resetAt }. Old format was a bare number. */
type RateLimitEntry = { count: number; resetAt: number }

function parseEntry(text: string, now: number): RateLimitEntry {
  const fallback = { count: 0, resetAt: now + WINDOW_SECONDS * 1000 }
  try {
    const parsed: unknown = JSON.parse(text)
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as RateLimitEntry).count === 'number' &&
      typeof (parsed as RateLimitEntry).resetAt === 'number'
    ) {
      return parsed as RateLimitEntry
    }
    // JSON parsed as a bare number — old format (e.g. '29').
    if (typeof parsed === 'number' && !Number.isNaN(parsed)) {
      return { count: Math.max(0, parsed), resetAt: now + WINDOW_SECONDS * 1000 }
    }
  } catch {
    // Not valid JSON — try old bare-number format (e.g. '29' that is not JSON).
    const raw = parseInt(text, 10)
    if (!Number.isNaN(raw)) return { count: Math.max(0, raw), resetAt: now + WINDOW_SECONDS * 1000 }
  }
  return fallback
}

async function checkRateLimitInner(ip: string): Promise<boolean> {
  const cache = getCache()
  if (!cache) return checkFallback(ip)
  const cacheKey = `https://ratelimit.internal/tts/${ip}`
  try {
    const now = Date.now()
    const cached = await cache.match(cacheKey)
    let entry = cached
      ? parseEntry(await cached.text(), now)
      : { count: 0, resetAt: now + WINDOW_SECONDS * 1000 }
    // Fixed window: reset when the window has elapsed, not on every write.
    if (now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + WINDOW_SECONDS * 1000 }
    }
    if (entry.count >= RATE_LIMIT) return false
    // TTL matches the remaining window time so the cache entry expires exactly
    // at the window boundary. Each put does not extend the window.
    const ttlSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    await cache.put(
      cacheKey,
      new Response(JSON.stringify({ count: entry.count + 1, resetAt: entry.resetAt }), {
        headers: { 'cache-control': `max-age=${ttlSeconds}` },
      }),
    )
    return true
  } catch {
    return checkFallback(ip)
  }
}

async function checkDailyCaps(env: TtsEnv, ip: string): Promise<boolean> {
  const binding = env.TTS_BUDGET
  if (!binding) return true
  try {
    const stub = binding.get(binding.idFromName(BUDGET_DO_NAME))
    return await stub.checkAndIncrementPair({
      ipKey: `ip:${ip}`,
      ipLimit: DAILY_IP_LIMIT,
      globalKey: 'global',
      globalLimit: DAILY_GLOBAL_LIMIT,
      windowSeconds: DAILY_WINDOW_SECONDS,
    })
  } catch {
    // ponytail: fail-open on DO errors — daily caps are bypassed when the DO is
    // unreachable; only the burst layer (30 req/min/IP) still applies. Upgrade
    // to fail-closed on the global cap if Mistral spend during a DO outage
    // exceeds the cost of TTS unavailability. See ADR 0072.
    return true
  }
}

function jsonError(status: number, error: string, extraHeaders?: Record<string, string>): Response {
  return withSecurityHeaders(
    Response.json({ ok: false, error }, { status }),
    { 'cache-control': 'no-store', ...extraHeaders },
  )
}

class RequestBodyTooLarge extends Error {}

async function readRequestJson(request: Request): Promise<unknown> {
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null && Number(contentLength) > REQUEST_BODY_MAX_BYTES) {
    throw new RequestBodyTooLarge()
  }
  if (!request.body) return request.json()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > REQUEST_BODY_MAX_BYTES) {
        await reader.cancel().catch(() => {})
        throw new RequestBodyTooLarge()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder().decode(bytes))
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

/**
 * Fetch-Metadata origin check. Effective against browser-based cross-origin
 * requests (the primary threat for an unauthenticated endpoint). Non-browser
 * clients can omit both `sec-fetch-site` and `origin` and bypass this check
 * entirely — rate limiting remains the compensating control for those.
 */
function isSameOriginRequest(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site')?.toLowerCase()
  if (site && site !== 'same-origin' && site !== 'none') return false
  const origin = request.headers.get('origin')
  return !origin || origin === new URL(request.url).origin
}

function hasJsonContentType(request: Request): boolean {
  const mime = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  return mime === 'application/json'
}

export async function onRequestPost(context: {
  request: Request
  env?: TtsEnv
}): Promise<Response> {
  const env = context.env ?? {}
  if (!isSameOriginRequest(context.request)) return jsonError(403, 'forbidden')
  if (!hasJsonContentType(context.request)) {
    return jsonError(415, 'unsupported_media_type')
  }
  const ip = context.request.headers.get('cf-connecting-ip')
  if (!ip) return jsonError(400, 'bad_request')

  // Burst rate limit before body parsing so invalid requests also consume burst budget.
  if (!(await checkRateLimit(ip))) {
    return jsonError(429, 'rate_limited', { 'retry-after': String(WINDOW_SECONDS) })
  }

  let rawBody: unknown
  try {
    rawBody = await readRequestJson(context.request)
  } catch (error) {
    if (error instanceof RequestBodyTooLarge) {
      return jsonError(413, 'payload_too_large')
    }
    return jsonError(400, 'bad_request')
  }
  const parsed = parseBody(rawBody)
  if (!parsed) return jsonError(400, 'bad_request')

  const apiKey = env.MISTRAL_API_KEY
  if (!apiKey) return jsonError(502, 'upstream_error')

  if (!(await checkDailyCaps(env, ip))) {
    return jsonError(429, 'rate_limited', { 'retry-after': String(DAILY_WINDOW_SECONDS) })
  }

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
