# Research — TTS rate limiting: Durable Object migration options

Date: 2026-12-29. Research for adding daily per-IP and global rate-limiting caps
to `POST /api/tts` (ADR 0071, #458). The shipped implementation has only a burst
layer (30 req/min/IP via Cache API). The original research
(`docs/research/cloud-tts-and-nano-model/decisions.md` Q6) specified three layers
but only Layer 1 shipped because ADR 0071 stated DOs were not possible on Pages.

## Key finding: ADR 0071's DO limitation is misleading

ADR 0071 states: "Cloudflare Pages Functions cannot export Durable Object classes
(the Pages bundler strips non-route exports), so a DO-based daily cap is not
possible on Pages."

This is **partially correct but misleading**. Pages Functions cannot *define*
(export) DO classes inside the Pages project. But they CAN *bind* to DO classes
defined in a **separate Worker**. The Cloudflare docs explicitly document this
pattern:

Source: https://developers.cloudflare.com/pages/functions/bindings/
> "You must create a Durable Object Worker and bind it to your Pages project
> using the Cloudflare dashboard or your Pages project's Wrangler configuration
> file."

Source: https://developers.cloudflare.com/pages/functions/wrangler-configuration/
> "Configure Durable Object namespace bindings via your Wrangler file the same
> way they are configured with Cloudflare Workers."
> "Caution: You must create a Durable Object Worker [separately]."

Code example from the docs:
```typescript
interface Env {
  DURABLE_OBJECT: DurableObjectNamespace;
}
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const id = context.env.DURABLE_OBJECT.newUniqueId();
  const stub = context.env.DURABLE_OBJECT.get(id);
  return stub.fetch(context.request);
};
```

The `script_name` field in the DO binding points to the separate Worker:
```toml
[[durable_objects.bindings]]
name = "TTS_BUDGET"
class_name = "TtsBudget"
script_name = "hiato-tts-budget"  # the separate Worker
```

Source: https://developers.cloudflare.com/durable-objects/get-started/
> "`script_name` - Optional. Defaults to the current environment's Worker code."

## Option A: Separate Worker + DO binding (recommended)

A tiny separate Worker (~50 lines) exports the `TtsBudget` DO class. The Pages
project binds to it. The Pages Function calls the DO for strongly consistent
daily counters. No migration of the existing Pages site needed.

Components:
1. New Worker `hiato-tts-budget` with `TtsBudget` DO class (SQLite storage)
2. DO binding in Pages `wrangler.toml` pointing to the Worker via `script_name`
3. Updated `functions/api/tts.ts` to call the DO for daily caps
4. Keep the existing Cache API burst layer as Layer 1

Enables:
- Layer 2: Daily per-IP cap (200 req/day/IP) — strongly consistent
- Layer 3: Daily global cap (10,000 req/day) — strongly consistent, caps spend

## Option B: Native Rate Limiting binding (rejected)

Source: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/

Cloudflare's native Rate Limiting binding (GA since 2025-09-19):
- Period must be **10 or 60 seconds** — no daily (86400s) period support
- "The Rate Limiting API provides an approximate limit. Counts are eventually
  consistent" — same consistency model as the Cache API
- "Rate limits... are local to the Cloudflare location" — same per-DC limitation
- Docs explicitly say: "If you need one strict limit... use a Durable Object"

This binding does NOT solve the daily cap problem. It is functionally equivalent
to the existing Cache API approach.

## Option C: Full migration to Workers + Static Assets (rejected for now)

Source: https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/

Cloudflare now recommends Workers + Static Assets over Pages for new projects.
This would be a full site migration — significant scope beyond rate limiting.
Worth evaluating as a future direction but not required for this fix.

## Option D: Monitoring only (complement, not replacement)

Set up Mistral API spending alerts as a detective control. Zero code changes.
Does not add automated caps but provides visibility. Could complement Option A.

## DO pricing (Workers Paid plan)

Source: https://developers.cloudflare.com/durable-objects/platform/pricing/

| Unit | Workers Paid |
|------|-------------|
| Read request units | 1 million included, + $0.20/million |
| Write request units | 1 million included, + $0.20/million |
| Compute duration | Billed per wall-clock time active |
| Storage (SQLite) | Billed per GB-month |

The account already has Workers Paid (per `decisions.md` Q6). At the expected
TTS volume (thousands of requests/day), DO costs are negligible — well within
the included 1M request units/month.

## DO consistency model

Source: https://developers.cloudflare.com/durable-objects/

Durable Objects provide **strongly consistent** storage. Each DO instance is
single-threaded — requests to the same DO are serialized. This eliminates the
read-modify-write race that exists with the Cache API approach. A DO keyed by
IP address gives a strongly consistent per-IP counter. A single global DO gives
a strongly consistent global counter.
