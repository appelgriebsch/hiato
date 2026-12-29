/**
 * TtsBudget Durable Object (ADR 0071, #458). Counts requests per key inside a
 * fixed window. One DO instance holds many keys in a Map; the Pages Function
 * uses key `tts:ip:${ip}` for the daily per-IP layer and `tts:global` for the
 * daily global layer. All state is in-memory — a DO eviction resets counts,
 * which is acceptable for rate limiting (the burst layer is per-isolate too).
 */

type BudgetEntry = { count: number; resetAt: number }

type TakeRequest = {
  key: string
  limit: number
  windowSeconds: number
}

type TakeResult = { allowed: boolean; remaining: number }

function parseTake(body: unknown): TakeRequest | null {
  if (!body || typeof body !== 'object') return null
  const rec = body as Record<string, unknown>
  if (typeof rec.key !== 'string' || rec.key === '') return null
  if (typeof rec.limit !== 'number' || !Number.isInteger(rec.limit) || rec.limit < 1) {
    return null
  }
  if (
    typeof rec.windowSeconds !== 'number' ||
    !Number.isInteger(rec.windowSeconds) ||
    rec.windowSeconds < 1
  ) {
    return null
  }
  return { key: rec.key, limit: rec.limit, windowSeconds: rec.windowSeconds }
}

export class TtsBudget {
  private readonly counters = new Map<string, BudgetEntry>()

  async fetch(request: Request): Promise<Response> {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return Response.json({ error: 'bad_request' }, { status: 400 })
    }
    const take = parseTake(body)
    if (!take) {
      return Response.json({ error: 'bad_request' }, { status: 400 })
    }
    const now = Date.now()
    let entry = this.counters.get(take.key)
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + take.windowSeconds * 1000 }
      this.counters.set(take.key, entry)
    }
    const allowed = entry.count < take.limit
    if (allowed) entry.count += 1
    const result: TakeResult = {
      allowed,
      remaining: Math.max(0, take.limit - entry.count),
    }
    return Response.json(result)
  }
}
