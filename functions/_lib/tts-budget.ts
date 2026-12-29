/**
 * TtsBudget Durable Object (ADR 0071, #458). Counts requests per key inside a
 * fixed window. One DO instance holds many keys; the Pages Function uses key
 * `tts:ip:${ip}` for the daily per-IP layer and `tts:global` for the daily
 * global cost cap.
 *
 * Counters persist via `ctx.storage` so a DO eviction or deploy does not
 * reset the daily cost cap. State loads once at construction inside
 * `blockConcurrencyWhile`; mutations write through to storage.
 *
 * Lives under `functions/_lib/` so the Pages Functions runtime can resolve
 * the class for the `wrangler.toml` binding.
 */

type BudgetEntry = { count: number; resetAt: number }

type TakeRequest = {
  key: string
  limit: number
  windowSeconds: number
}

type TakeResult = { allowed: boolean; remaining: number }

const STORAGE_KEY = 'counters'

type StorageLike = {
  get: (key: string) => Promise<unknown>
  put: (key: string, value: unknown) => Promise<void>
}

type DurableObjectStateLike = {
  storage: StorageLike
  blockConcurrencyWhile: (fn: () => Promise<void>) => Promise<void>
}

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
  private readonly ctx: DurableObjectStateLike
  private readonly counters = new Map<string, BudgetEntry>()
  private ready: Promise<void>

  constructor(ctx: DurableObjectStateLike) {
    this.ctx = ctx
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const stored = (await ctx.storage.get(STORAGE_KEY)) as
        | Record<string, BudgetEntry>
        | undefined
      if (stored && typeof stored === 'object') {
        for (const [key, entry] of Object.entries(stored)) {
          this.counters.set(key, entry)
        }
      }
    })
  }

  private async persist(): Promise<void> {
    await this.ctx.storage.put(STORAGE_KEY, Object.fromEntries(this.counters))
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready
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
    if (allowed) {
      entry.count += 1
      await this.persist()
    }
    const result: TakeResult = {
      allowed,
      remaining: Math.max(0, take.limit - entry.count),
    }
    return Response.json(result)
  }
}
