/**
 * Shared Mistral chat client for pack tooling scripts (not run on CI / bun:test).
 * Key follows ADR 0048 via MISTRAL_API_KEY. Model defaults to mistral-5-nano
 * (ADR 0048 amendment 2026-12-24, #458: cheaper $0.105/$0.30 vs $0.15/$0.60 per
 * M tokens, 1M vs 256K context. Public Preview — retry logic handles transient
 * failures; MISTRAL_MODEL env override is the rollback to mistral-small-latest).
 * Reasoning models reject an explicit temperature (error 3051): once seen, it
 * is omitted for the rest of the process (see temperatureRejected below).
 * Override with MISTRAL_MODEL.
 */

export const MISTRAL_MODEL = process.env.MISTRAL_MODEL || 'mistral-5-nano'

export function readMistralKey(): string | null {
  return process.env.MISTRAL_API_KEY || null
}

/**
 * Mistral returns message.content either as a string or as an array of
 * content blocks; join the text blocks so callers always get a string
 * (run 43104173938 crashed on `content.replace` when the API sent blocks).
 */
export function messageContentToString(
  content: string | { type?: string; text?: string }[] | null | undefined,
): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && (p.type === undefined || p.type === 'text'))
      .map((p) => p.text ?? '')
      .join('')
  }
  return ''
}

/** Non-transient HTTP status from the Mistral API (4xx other than 408/429) — deliberate, never retried. */
export class MistralHttpError extends Error {
  readonly status: number
  constructor(status: number, body: string) {
    super(`Mistral API ${status}: ${body.slice(0, 300)}`)
    this.status = status
  }
}

/** 408/429/5xx are transient (rate limit, upstream gateway failure) — retried with backoff. */
function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/**
 * Learned per-process quirk: Mistral 5 reasoning models (mistral-5-nano &
 * friends) reject any explicit temperature — API error 3051 "temperature is
 * controlled by reasoning_effort for this model; omit it or use 1.0".
 * Once the API has told us, temperature/top_p are omitted for the rest of the
 * process instead of paying one failed request per call. Callers' temperature
 * argument is then ignored (randomness is the model's reasoning_effort).
 * Concurrent callers (example-sentences mapPool) may already have a request
 * in flight that was sent with temperature before the quirk was learned;
 * those retry per call via omitTemperature below instead of throwing.
 */
let temperatureRejected = false

/** Test-only: clear learned API quirks (module state persists across tests in one process). */
export function resetMistralChatQuirks(): void {
  temperatureRejected = false
}

export async function mistralChat(
  key: string,
  system: string,
  prompt: string,
  temperature: number,
  timeoutMs = 300_000,
): Promise<string> {
  let lastStatus = 0
  // Per-call view of the learned quirk, so a request that was already in
  // flight with temperature when a concurrent call discovered error 3051
  // still retries without it instead of throwing (mapPool concurrency).
  let omitTemperature = temperatureRejected
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch('https://api.mistral.ai/v1/chat/completions', {
        method: 'POST',
        // 300s default timeout; raise timeoutMs if a real batch still aborts.
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: MISTRAL_MODEL,
          // Omitted once the API rejected it (error 3051, reasoning models);
          // Mistral rejects greedy sampling (temperature 0) unless top_p is 1
          // (API error 3054 "top_p must be 1 when using greedy sampling").
          ...(omitTemperature
            ? {}
            : { temperature, ...(temperature === 0 ? { top_p: 1 } : {}) }),
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
        }),
      })
      if (isTransientStatus(res.status)) {
        lastStatus = res.status
        const wait = 1000 * 2 ** attempt
        console.warn(`  Mistral ${res.status}, backing off ${wait}ms`)
        await Bun.sleep(wait)
        continue
      }
      if (!res.ok) {
        const text = await res.text()
        // Error 3051: reasoning models control randomness via reasoning_effort
        // and reject an explicit temperature. Drop temperature/top_p and retry
        // once; the quirk is remembered for the rest of the process. Not
        // counted against the attempt budget — it is a discovery, not a failure.
        // Keyed on the per-call flag: a concurrent sibling may have learned the
        // quirk after this request was already sent with temperature.
        if (
          res.status === 400 &&
          !omitTemperature &&
          text.includes('reasoning_effort') &&
          text.includes('temperature')
        ) {
          omitTemperature = true
          if (!temperatureRejected) {
            temperatureRejected = true
            console.warn('  Mistral 400: temperature is reasoning_effort-controlled for this model — omitting it and retrying')
          }
          attempt -= 1
          continue
        }
        throw new MistralHttpError(res.status, text)
      }
      const body = (await res.json()) as {
        choices?: {
          message?: {
            /** String, or a list of content blocks ({type:'text', text}) on newer models. */
            content?: string | { type?: string; text?: string }[]
          }
        }[]
      }
      return messageContentToString(body.choices?.[0]?.message?.content)
    } catch (err) {
      // Deliberate HTTP errors are not retried; anything else (a hung request
      // aborts with a TimeoutError, run 43198026054; transient 5xx handled
      // above) is transient — back off and retry instead of crashing.
      if (err instanceof MistralHttpError) throw err
      if (attempt === 4) throw err
      const wait = 1000 * 2 ** attempt
      console.warn(`  Mistral request failed (${(err as Error)?.name ?? err}), backing off ${wait}ms`)
      await Bun.sleep(wait)
    }
  }
  throw new Error(`Mistral API ${lastStatus}: retries exhausted`)
}
