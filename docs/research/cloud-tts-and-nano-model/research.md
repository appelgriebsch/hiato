# Research — mistral-5-nano switch + Voxtral cloud TTS option

Date: 2026-12-24. Facts sourced from primary sources only. Decisions are in [decisions.md](decisions.md).

## Current state in the repo

### LLM usage (build-time only)

`mistral-small-latest` is used **only** in `scripts/mistral-chat.ts` (build-time pack tooling, not the runtime app). Callers:

- `scripts/synonym-generate.ts` — synonym chip generation
- `scripts/expand-packs.ts` — gloss generation during pack expansion
- `scripts/example-sentences.ts` — example sentence generation + CEFR gate
- `scripts/lemma-extras.ts` — word family / POS extras
- `scripts/apply-lemma-pos.ts` — POS tagging + verification

The model is set via `MISTRAL_MODEL` env var, defaulting to `'mistral-small-latest'` in `scripts/mistral-chat.ts:11`. The key comes from `MISTRAL_API_KEY` (ADR 0048).

### TTS usage (runtime)

Browser `speechSynthesis` (Web Speech API) only — ADR 0037: *"Engine: Web Speech API speechSynthesis only. No cloud TTS."* Implemented in `src/lib/speech.ts`. Used by `src/components/play/LemmaTeach.tsx` (EndCard tap-to-speak) and primed by `src/pages/hooks/useSpeechPrime.ts`. The speak button is hidden when no usable voice matches the pack language (`canSpeakLemma` / `subscribeSpeechAvailability`).

### Backend

Cloudflare Pages Functions in `functions/`. Existing routes: `/api/health`, `/api/[[path]]` (404 catch-all), `/packs/[[path]]`. `_routes.json` includes `/api/*` and `/packs/*`. Security headers (incl. CSP) are set in `src/deploy/harden.ts` and `public/_headers`. Current CSP `connect-src 'self' https://cloudflareinsights.com` — a same-origin `/api/tts` call from the frontend needs **no CSP change**; the Pages Function calls `api.mistral.ai` server-side (CSP does not apply server-side).

### User-facing toggle pattern

`src/pages/About.tsx` has `SoundCard` — a `role="switch"` toggle stored in `localStorage` under `hiato.sound` (see `src/lib/sound.ts`). This is the pattern to follow for a cloud-TTS opt-in toggle.

## Model facts

### mistral-5-nano (replaces mistral-small-latest)

Source: https://docs.mistral.ai/models/mistral-5-nano and https://docs.mistral.ai/resources/release-notes/2026-12-17-mistral-5-nano-and-flash-public-preview

| Property | `mistral-small-latest` (Small 4) | `mistral-5-nano` |
| --- | --- | --- |
| Status | GA | **Public Preview** (released 2026-12-17) |
| Input price | $0.15 /M tokens | $0.105 /M tokens ($0.0125 cached) |
| Output price | $0.60 /M tokens | $0.30 /M tokens |
| Context window | 256K | 1M |
| Max output | — | 256K |
| API model IDs | `mistral-small-2603`, `mistral-small-latest` | `mistral-5-nano`, `mistral-5-0-nano` |
| License | Apache 2.0 | Mistral Ecosystem Open-Weight |
| Architecture | 119B total / 6.5B active MoE | 95B total / 6.7B active MoE (with NVIDIA Nemotron Coalition) |

Source for Small 4: https://docs.mistral.ai/models/mistral-small-4-0-26-03

**Key risk:** `mistral-5-nano` is in Public Preview. ADR 0048 amendment (2026-11-12) records that `mistral-large-4-0` was in preview and "hung/502'd on every CI call" (run 43222663925), forcing a revert to `mistral-small-latest`. Preview stability is a real concern for CI gate scripts.

### voxtral-mini-tts-3-1 (cloud TTS)

Source: https://docs.mistral.ai/models/voxtral-mini-tts-3-1

| Property | Value |
| --- | --- |
| Status | Public Preview (released 2026-12-21) |
| API model ID | `voxtral-mini-tts-3-1` |
| Input | Text, Audio |
| Output | Audio |
| Price | $13 / 1M characters |
| Languages | 39 languages, 50+ dialects |
| Voices | 43 preset voices + voice cloning |
| License | Premier (proprietary) |

### TTS API endpoint

Source: https://docs.mistral.ai/studio/audio/text-to-speech/quickstarts

```
POST https://api.mistral.ai/v1/audio/speech
Authorization: Bearer $MISTRAL_API_KEY
Content-Type: application/json

{
  "model": "voxtral-mini-tts-3-1",
  "input": "text to speak",
  "voice_id": "voice_478",
  "response_format": "wav"
}
```

Response: `{ "audio_data": "<base64-encoded audio>" }`

### Voxtral 3 preset voices for Hiato pack languages

Source: https://docs.mistral.ai/studio/audio/text-to-speech/voices

| Pack lang | Voice name | Voice ID | Gender |
| --- | --- | --- | --- |
| en (US) | Sheila | `voice_478` | F |
| en (US) | Rob | `voice_485` | M |
| en (UK) | Mary | `voice_1787` | F |
| en (UK) | David | `voice_1788` | M |
| de | Heidi | `voice_481` | F |
| de | Jonas | `voice_3158` | M |
| es | Elena | `voice_483` | F |
| pt | Gabriela | `voice_480` | F |
| fr | Marie | `voice_592` | F |
| fr | Julien | `voice_3159` | M |
| it | Lorenzo | `voice_482` | M |

All six Hiato pack languages (en, de, es, pt, fr, it) are covered.

## Architecture implications

### Change 1: mistral-small-latest → mistral-5-nano

- One-line change in `scripts/mistral-chat.ts`: default `MISTRAL_MODEL` from `'mistral-small-latest'` to `'mistral-5-nano'`.
- `MISTRAL_MODEL` env var override already exists — no code change needed for override capability.
- ADR 0048 should be amended to record the model switch and the reason.
- Risk: Public Preview stability. The existing retry logic in `mistralChat` (5 attempts, exponential backoff for 408/429/5xx) already handles transient failures. Deliberate 4xx errors are not retried.
- Cost: **cheaper** than `mistral-small-latest` (30% lower input, 50% lower output).

### Change 2: Cloud TTS via voxtral-mini-tts-3-1 with local fallback

This amends ADR 0037 ("No cloud TTS"). New components needed:

1. **Pages Function `/api/tts`** (`functions/api/tts.ts`): proxies to `api.mistral.ai/v1/audio/speech`. Holds `MISTRAL_API_KEY` as a Cloudflare Pages secret (never in the frontend). Validates input (lemma string, pack lang), maps lang → voice_id, returns audio bytes. Rate limiting needed to prevent abuse.
2. **Client TTS module** (`src/lib/cloud-tts.ts` or extend `src/lib/speech.ts`): fetches `/api/tts`, decodes base64 audio, plays via `HTMLAudioElement`. Falls back to `speakLemma` (browser speechSynthesis) on any failure (offline, API error, toggle off).
3. **User toggle on About page**: same pattern as `SoundCard`. Stores in `localStorage` (e.g. `hiato.cloud-tts`). Off by default (opt-in). i18n copy keys needed in all 6 locales.
4. **Voice mapping**: `Record<PackLang, string>` mapping each pack language to a default Voxtral voice ID.
5. **ADR amendment**: ADR 0037 needs an amendment (or new ADR) recording the cloud TTS option, the fallback behavior, and the privacy/cost implications.
6. **CSP**: No change needed — frontend calls same-origin `/api/tts`.
7. **iOS audio session**: Cloud TTS uses `HTMLAudioElement`, not `speechSynthesis`. The `navigator.audioSession.type = 'playback'` setting may still be relevant. Need to verify iOS behavior with HTMLAudioElement playback from a fetch response.
