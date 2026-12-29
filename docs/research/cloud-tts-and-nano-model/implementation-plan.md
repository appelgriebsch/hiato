# Implementation plan — mistral-5-nano switch + Voxtral cloud speech option

Date: 2026-12-24. Decisions in [decisions.md](decisions.md). Facts in [research.md](research.md).

## Milestones

### Milestone 1 — Switch build-time model to `mistral-5-nano` (size: S)

One-line change plus ADR amendment. Independent of Milestone 2.

**Files changed:**
- `scripts/mistral-chat.ts` — change default `MISTRAL_MODEL` from `'mistral-small-latest'` to `'mistral-5-nano'`. Update the doc comment.
- `docs/adr/0048-example-sentence-source-license.md` — add amendment recording the model switch, date, and reason (cost reduction, preview status accepted with env-override rollback).

**Verification:** `bun test scripts/mistral-chat.test.ts` passes. `MISTRAL_MODEL=mistral-small-latest bun run packs:check` still works (env override). One manual `bun run example-sentences` run against a single pack with the new default to confirm no preview instability.

### Milestone 2 — Opt-in cloud speech via `voxtral-mini-tts-3-1` (size: M)

Add an opt-in cloud speech toggle on the About page. When enabled and online, the EndCard speak button uses Voxtral cloud TTS. When disabled, offline, or on any error, it silently falls back to the existing browser `speechSynthesis` path.

#### Component A — Pages Function `/api/tts` (`functions/api/tts.ts`, new)

Proxies speech requests to the Mistral API. The API key never reaches the client.

- **Route:** `POST /api/tts` (already covered by `_routes.json` `/api/*` include).
- **Request body:** `{ "lemma": string, "lang": PackLang }`.
- **Validation (trust boundary):**
  - `lemma`: required, string, 1–20 chars after trim, matches `/^\P{C}+$/u` (letters only, no control chars). Reject otherwise with 400. The letters-only rule also blocks Voxtral emotion/pace markup (`[pause]`, `[pace=slow]`) — TTS markup injection is not possible.
  - `lang`: required, must be one of `en|de|es|pt|fr|it`. Reject otherwise with 400.
- **Authentication:** None. Hiato is a consumer PWA with no accounts (ADR 0032 Clerk login was never implemented). Rate limiting is the sole compensating control against abuse. This must be stated explicitly in ADR 0071.
- **Voice mapping** (server-side constant):
  ```ts
  const VOICE_BY_LANG: Record<PackLang, string> = {
    en: 'voice_478', // Sheila, US English, female
    de: 'voice_481', // Heidi, German, female
    es: 'voice_483', // Elena, Spanish, female
    pt: 'voice_480', // Gabriela, Portuguese, female
    fr: 'voice_592', // Marie, French, female
    it: 'voice_482', // Lorenzo, Italian, male
  }
  ```
- **Upstream call:** `POST https://api.mistral.ai/v1/audio/speech` with `{ model: 'voxtral-mini-tts-3-1', input: lemma, voice_id: VOICE_BY_LANG[lang], response_format: 'mp3' }`. Key from `env.MISTRAL_API_KEY` (Cloudflare Pages secret).
- **Response:** Decode `audio_data` from base64, return as `audio/mpeg` with `cache-control: no-store`. Non-200 from upstream → 502 with generic body (no upstream error details leaked).
- **Rate limiting — three layers** (matches the bica project pattern, requires Workers Paid plan for the Durable Object):
  - **Layer 1 — Burst:** 30 requests/minute per IP. In-memory `Map` counter, per-isolate, no Cloudflare binding. Resets after 60s.
  - **Layer 2 — Daily per-IP:** 200 requests/day per IP. `TtsBudget` Durable Object, key `tts:ip:${ip}`, 24h window.
  - **Layer 3 — Daily global:** 10,000 requests/day across all IPs. Same `TtsBudget` DO, key `tts:global`, 24h window. Caps Mistral spend at ~$0.70/day.
  - All rate-limit code and the `wrangler.toml` DO binding live in version control. No dashboard-only configuration.
- **Durable Object:** New `TtsBudget` class (`src/durable-objects/tts-budget.ts`). Stores counters in a `Map` with per-key `(count, resetAt)` entries. Exposes a `fetch` method that accepts `{ key, limit, windowSeconds }` and returns `{ allowed, remaining }`. Bound in `wrangler.toml` as `TTS_BUDGET` with a migration.
- **Security headers:** Use `withSecurityHeaders` from `src/deploy/harden.ts`, same as `functions/api/health.ts`.
- **Timeout:** `AbortSignal.timeout(15_000)` on the upstream fetch. Timeout → 504, client falls back to local TTS.

#### Component B — Client cloud speech module (`src/lib/cloud-speech.ts`, new)

- `getCloudSpeechOn(): boolean` / `setCloudSpeechOn(on: boolean)` — reads/writes `localStorage` key `hiato.cloud-speech` as `{ "v": 1, "on": boolean }`. Same pattern as `src/lib/sound.ts` (in-memory fallback on write failure, `subscribeCloudSpeechChange` for cross-tab sync).
- `speakLemmaCloud(lemma: string, lang: PackLang): Promise<boolean>` — fetches `/api/tts`, decodes the audio, plays via `HTMLAudioElement`. Returns `true` if audio started playing, `false` on any failure (network error, non-OK response, decode error, play rejection). Never throws.
- **Activity indicator covers fetch latency:** `emitActivity(true)` fires when the fetch *starts*, not when audio begins playing. Cloud TTS has 1–3s network time-to-first-audio; without this the button looks dead during the fetch. `emitActivity(false)` fires on audio `ended`/`error` or fetch failure.
- `navigator.audioSession.type = 'playback'` set immediately before `audio.play()` (same iOS pattern as `speech.ts`).
- Does NOT touch `speechSynthesis` — fully separate path.

#### Component C — Speech orchestrator (`src/lib/speech.ts`, extend)

Add a new exported function `speakLemmaAuto(lemma, packLang, opts)` that wraps the decision:

```
if (getCloudSpeechOn()) {
  const ok = await speakLemmaCloud(lemma, packLang)
  if (ok) return true
  // silent fallback — fall through to local
}
return speakLemma(lemma, packLang, opts)
```

The existing `speakLemma` is unchanged. `subscribeSpeakActivity` is extended so cloud speech also emits activity (the EndCard speaking indicator works for both paths).

#### Component D — EndCard integration (`src/components/play/LemmaTeach.tsx`)

Change the click handler from `speakLemma(word, lang)` to `speakLemmaAuto(word, lang)`. No visual change. The existing `speakNote` states (`idle`/`playing`/`failed`) work unchanged.

#### Component E — About page toggle (`src/pages/About.tsx`)

New `CloudSpeechCard` following the exact `SoundCard` pattern:
- `role="switch"`, `aria-checked`, visible On/Off label, 44px touch target.
- Placed directly below `SoundCard`.
- Helper text explains: uses internet, falls back to device voice when offline.
- **Enable feedback:** when toggled on, speaks a sample word in the current pack language via `speakLemmaCloud` (the cloud equivalent of SoundCard playing a coin cue). Immediate proof the feature works. If the sample fails (offline), the toggle still turns on — the next EndCard tap will fall back to local silently.
- i18n keys: `about.cloudSpeechTitle`, `about.cloudSpeechHelp` in all 6 locales (`en`, `de`, `es`, `fr`, `it`, `pt`).

#### Component F — ADR 0071 (`docs/adr/0071-cloud-speech-option.md`, new)

Records: opt-in cloud speech via Voxtral, supersedes the "No cloud TTS" decision in ADR 0037, silent fallback to on-device voice, curated voice per language, mp3 format, 30 req/min/IP rate limit, lemma-only scope. Uses the repo's ADR template.

#### Component G — GLOSSARY.md

Already updated in Phase 3 with **Cloud speech** and **On-device voice** terms.

## Data flow

```
User taps EndCard speak button
  │
  ├─ cloud speech OFF → speakLemma (browser speechSynthesis) ──→ audio out
  │
  └─ cloud speech ON
       │
       ├─ POST /api/tts { lemma, lang }
       │     │
       │     ├─ Layer 1: burst > 30/min/IP (in-memory)? → 429 → fallback to local
       │     ├─ Layer 2: daily > 200/day/IP (TtsBudget DO)? → 429 → fallback to local
       │     ├─ Layer 3: daily > 10,000/day global (TtsBudget DO)? → 429 → fallback to local
       │     ├─ invalid input? → 400 → fallback to local
       │     ├─ Pages Function → Mistral /v1/audio/speech
       │     │     ├─ success → audio/mpeg → HTMLAudioElement.play() → audio out
       │     │     └─ error/timeout → 502/504 → fallback to local
       │     └─ network error (offline) → fallback to local
       │
       └─ fallback: speakLemma (browser speechSynthesis) ──→ audio out
            └─ also fails → "Could not play the word" (existing UI)
```

## Test strategy

- **Unit (bun test):**
  - `functions/api/tts.test.ts` — input validation (bad lang, long lemma, control chars), voice mapping correctness, upstream error → 502, success → audio/mpeg response. Mock `fetch` for the upstream call.
  - `src/lib/cloud-speech.test.ts` — storage read/write, `speakLemmaCloud` success/failure paths with mocked `fetch` and `HTMLAudioElement`.
  - `src/lib/speech.test.ts` — extend with `speakLemmaAuto` tests: cloud off → local only; cloud on + cloud success → no local call; cloud on + cloud fail → local fallback.
- **E2E (Playwright):** Toggle cloud speech on in About, play a round, tap speak on EndCard, assert audio request to `/api/tts` was made. Toggle off, assert no `/api/tts` request. Offline scenario: assert fallback to local.
- **Manual:** Physical iPhone test for HTMLAudioElement playback with `navigator.audioSession` (same gate as ADR 0037 notes for speechSynthesis).

## Rollout

1. Merge Milestone 1 (model switch) independently — it is build-time only, zero runtime risk.
2. Configure Cloudflare Pages secret `MISTRAL_API_KEY` for the Pages project (production + preview environments).
3. Deploy the `TtsBudget` Durable Object: the `wrangler.toml` binding and migration are in version control. Run `wrangler deploy` to create the DO namespace.
4. Merge Milestone 2 behind the opt-in toggle. Off by default — no user sees any change until they enable it.
5. Monitor Mistral API usage dashboard for the first week after launch.

## Risks

| Risk | Mitigation |
| --- | --- |
| `mistral-5-nano` Public Preview instability breaks CI gate scripts | Existing retry logic (5 attempts, backoff). `MISTRAL_MODEL` env override for immediate rollback. Monitor first few CI runs. |
| `/api/tts` abuse drains the Mistral API key | Three-layer rate limiting: in-memory burst (30/min/IP), DO daily per-IP (200/day), DO daily global (10,000/day). Letters-only input validation blocks TTS markup injection. |
| Durable Object binding missing or misconfigured | `wrangler.toml` migration and binding are in version control. CI validates the wrangler config. |
| DO cold start adds latency on first request | DO initializes on first access — typically <50ms. Subsequent requests are fast. Activity indicator covers any perceived delay. |
| Burst counter is per-isolate (not global) | Same limitation as bica. Daily DO layers provide the strongly consistent backstop. |
| Voxtral preview status changes or model is retired | Pin to `voxtral-mini-tts-3-1` (not `-latest`). Silent fallback means users never see a broken feature. |
| iOS HTMLAudioElement playback issues | Same `navigator.audioSession.type = 'playback'` pattern as speechSynthesis path. Physical device test before promote. |
| Cost at scale ($13/1M chars) | Opt-in only. Daily global cap of 10,000 requests limits spend to ~$0.70/day. Monitor usage dashboard. |
| Cloud TTS latency (1–3s time-to-first-audio) feels broken vs instant local TTS | Activity indicator fires at fetch start, not audio start. Users see immediate feedback. |

## Domain expert review (Step 4a)

**Mode:** Consultant. **Experts consulted:** `security`, `web-frontend`, `ci-cd`, `ui-ux-design` (all from table domain files in `appelgriebsch/dotFiles/ai/skills/ask-the-expert/references/domains/`). Repo-defined expert `lexicography-linguistics` (AGENTS.md `## Expert:` section) not dispatched — this change does not touch Pack content, Gloss quality, Synonym chips, or CEFR level fit. The model switch changes *which* LLM generates content, not the content policy itself.

**What changed because of the review:**

1. **Security:** Added explicit note that `/api/tts` is unauthenticated by design (no accounts in Hiato) with rate limiting as the sole compensating control. Must be in ADR 0071.
2. **Security:** Noted that letters-only lemma validation also blocks Voxtral emotion/pace markup injection (`[pause]`, `[pace=slow]`).
3. **Security/CI-CD:** Rate limiting uses a `TtsBudget` Durable Object (Workers Paid plan) with three layers — in-memory burst, daily per-IP, daily global. All code and `wrangler.toml` configuration in version control. This replaces the original dashboard-rule approach which was not available on the free DNS plan.
4. **Web-frontend:** Activity indicator must fire at fetch *start*, not audio *start* — otherwise the button looks dead during the 1–3s network fetch. Added to Component B.
5. **UI-UX:** Added enable-feedback sample pronunciation when the toggle is turned on (cloud equivalent of SoundCard's coin cue). Added to Component E.
6. **Risk table:** Added DO cold start risk, burst per-isolate limitation, and daily global cost cap.

**No-expert hints:** None.

## UI/UX review (Step 4b)

**Frontend work involved:** Yes — About page toggle, EndCard speak button integration, activity indicator states. The `ui-ux-design` domain lens was applied as part of the domain-expert review above (finding 5: enable-feedback sample). No separate `ui-ux-expert` persona dispatch needed — the repo's design system is well-established (pixel-art retro, ADR 0052) and the toggle follows the existing `SoundCard` pattern exactly. The ui-ux-design domain file was consulted directly.

**What changed:** Enable-feedback sample pronunciation on toggle-on (finding 5 above). No other UI/UX changes — the feature is additive and follows existing patterns.

## Step 4c — T-shirt sizing

### Milestone 1 (model switch): **S**

1. Very complex? **No** — one-line default change.
2. Spans multiple areas? **No** — one script file + one ADR.
3. Deep refactoring? **No** — no abstraction changes.
4. Exceeds context window? **No** — trivial.

### Milestone 2 (cloud speech): **M**

1. Very complex? **No** — a proxy endpoint, a fetch+play module, a toggle. Standard patterns already in the repo.
2. Spans multiple areas? **Yes** — frontend (About, LemmaTeach, speech lib, i18n), backend (Pages Function), infrastructure (Cloudflare secret + rate limiting). Three distinct areas.
3. Deep refactoring? **No** — purely additive. Existing `speakLemma` path untouched as fallback.
4. Exceeds context window? **No** — ~10-15 files, all following existing patterns. Holdable in one session.

### Overall plan: **M** (largest of the two milestones; criterion 2 is borderline — the areas are distinct but the change is additive and each piece is small. If the reviewer judges criterion 2 as a clear yes, this becomes **L** and Phase 5 would create an EPIC + sub-tickets instead of one Issue.)
