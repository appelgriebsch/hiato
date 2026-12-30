# ADR 0072: TTS daily rate-limit caps via Durable Object binding from a separate Worker

- **Status**: Accepted
- **Date**: 2026-12-29
- **Deciders**: Andreas Gerlach
- **Amends**: ADR 0071 (corrects the DO limitation claim in decision 3)
- **Related issues**: #468, #469, #470, #471

## Context

ADR 0071 shipped cloud TTS with a single burst rate-limit layer (30 req/min/IP
via the Cloudflare Cache API). The original research
(`docs/research/cloud-tts-and-nano-model/decisions.md` Q6) specified three
layers — burst, daily per-IP, and daily global — but Layers 2 and 3 were dropped
because ADR 0071 stated: "Cloudflare Pages Functions cannot export Durable Object
classes (the Pages bundler strips non-route exports), so a DO-based daily cap is
not possible on Pages."

That claim was incorrect. Pages Functions cannot *define* (export) DO classes
inside the Pages project, but they CAN *bind* to DO classes defined in a
**separate Worker**. This is a documented, supported pattern
(`https://developers.cloudflare.com/pages/functions/bindings/`). The DO binding
uses `script_name` in `wrangler.toml` to point to the separate Worker.

Without daily caps, cost control relies solely on opt-in adoption and manual
monitoring of the Mistral usage dashboard. A single IP can spend ~$3.93/day;
a botnet with 1,000 IPs can spend ~$3,930/day. There is no automated ceiling.

The native Cloudflare Rate Limiting binding was evaluated and rejected: it only
supports 10s/60s periods (no daily), is eventually consistent, and is per-location
— the same limitations as the Cache API approach.

See `docs/research/tts-rate-limit-do-migration/research.md` for primary-source
citations.

## Decision

Deploy a tiny separate Worker (`hiato-tts-budget`) that exports a `TtsBudget`
Durable Object class with SQLite storage. Bind it to the Pages project via
`script_name` in `wrangler.toml`. The Pages Function calls the DO for strongly
consistent daily counters: 200 req/day per IP (key `ip:<ip>`) and 10,000 req/day
global (key `global`). The existing Cache API burst layer (30 req/min/IP) remains
as Layer 1. The DO counts all requests to `/api/tts`, not just upstream cache
misses. Daily caps fail open if the DO binding is absent or the DO call fails —
the burst layer remains the primary protection.

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| **Separate Worker + DO binding (chosen)** | Strongly consistent daily caps; small change; no site migration; all code in version control | Requires deploying and maintaining a second Worker; DO binding adds a network hop |
| Native Rate Limiting binding | Zero code; dashboard-configurable | No daily period support (10s/60s only); eventually consistent; per-location — does not solve the problem |
| Full migration to Workers + Static Assets | Cloudflare's recommended path for new projects; full Workers feature access | Large scope; migrates the entire site; not justified for rate limiting alone |
| Monitoring only (Mistral spending alerts) | Zero code changes | Detective control, not preventive; no automated cap; relies on human response |
| Accept current risk | Zero effort | Unbounded cost exposure; depends on opt-in adoption staying low |

## Consequences

- ADR 0071's claim that "a DO-based daily cap is not possible on Pages" is
  corrected. Pages Functions can bind to DOs from a separate Worker.
- A new Worker (`hiato-tts-budget`) must be deployed before the Pages Function
  changes take effect. CI deploys the Worker before Pages.
- Staging uses `hiato-tts-budget-staging` through the preview binding. Production
  uses `hiato-tts-budget`, so a Staging deploy does not change Production counters.
- Daily caps are strongly consistent (DO single-threaded model per key),
  eliminating the cross-isolate race that exists with the Cache API burst layer.
- The global daily cap (10,000/day) limits Mistral spend to ~$0.70/day even
  under distributed abuse.
- Daily caps fail open: if the DO binding is missing or the DO call fails, the
  request is allowed and the burst layer still applies. This is a deliberate
  availability-over-strictness tradeoff.
- Counter rows are swept on the insert path: rows expired more than one full
  window ago are deleted, so one-time visitor IPs do not accumulate indefinitely
  in DO SQLite storage. Rows are retained for one window past expiry (48h total
  for daily caps) before removal.
- DO costs are negligible at expected volume (thousands of requests/day vs 1M
  included request units/month on Workers Paid).
- If response caching (postponed from the original review) is later introduced,
  the daily limits may be lowered since each allowed request costs less.

## Amendment (2026-12-30) — Atomic rolling caps

- The Pages Function validates the request body and API key before calling the
  Durable Object. Invalid requests consume only the burst layer's budget. This
  supersedes the earlier decision to count every request in the 24-hour caps.
- One `checkAndIncrementPair` RPC evaluates the per-IP and global counters in a
  single SQLite transaction. A rejection of either cap leaves both counters
  unchanged, and an allowed request increments both together.
- Counters now use rolling 24-hour windows and store one row per request in
  `counter_events`, so a burst cannot double the cap at a fixed-window reset.
  Indexes cover per-key reads and expired-event cleanup. Time-based cleanup
  runs at least once per window; new-key cleanups do not postpone it. A
  `migrated_at` marker is added lazily for existing databases. Legacy
  fixed-window counts become timestamped events at migration time and remain
  active for one full window.
- The previous single-counter RPC remains available during the Worker-first
  deployment. It uses the same rolling-event store as the new atomic pair RPC.
- The deliberate fail-open behavior for a missing binding or Durable Object
  error is unchanged.
