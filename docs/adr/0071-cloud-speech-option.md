# ADR 0071: Opt-in cloud speech via Voxtral with on-device fallback

- **Status**: Accepted
- **Date**: 2026-12-24
- **Deciders**: Andreas Gerlach
- **Amends**: ADR 0037 (supersedes decision 1 "No cloud TTS")
- **Supersedes**: ADR 0037 decision 1 ("Engine: Web Speech API speechSynthesis only. No cloud TTS.")
- **Related issues**: #458

## Context

ADR 0037 chose Web Speech API `speechSynthesis` only, with no cloud TTS. The
on-device voice quality is OS-dependent and varies widely. Mistral now offers
`voxtral-mini-tts-3-1`, a text-to-speech model covering all six Hiato pack
languages (en, de, es, pt, fr, it) with preset voices, at $13 per million
characters. A lemma is 5–10 characters, so cost per pronunciation is negligible.

The learner benefit is a consistent, high-quality pronunciation voice regardless
of device. The costs are: a per-request fee, sending the lemma text to a
third-party API, a new public endpoint that spends a paid API key, and network
latency (1–3s time-to-first-audio vs instant on-device speech).

## Decision

Cloud speech is an **opt-in** enhancement. Off by default. When the learner
enables it on the About page and the device is online, the EndCard speak button
uses `voxtral-mini-tts-3-1` via a `/api/tts` Cloudflare Pages Function. On any
failure — toggle off, offline, API error, rate limited — the button silently
falls back to the existing on-device `speechSynthesis` path (ADR 0037).

1. **Opt-in only.** A `CloudSpeechCard` toggle on the About page, below the
   existing SoundCard. Stored in `localStorage` as `hiato.cloud-speech`,
   following the `hiato.sound` pattern. Off by default — no cost or data leaves
   the device until the learner explicitly enables it.
2. **Server-side proxy.** `POST /api/tts` (`functions/api/tts.ts`) holds the
   `MISTRAL_API_KEY` as a Cloudflare Pages secret. The key never reaches the
   client. The endpoint validates input (lemma: 1–20 chars, letters only;
   lang: one of the six pack languages), maps language to a curated Voxtral
   voice ID, and returns `audio/mpeg`.
3. **No authentication.** Hiato is a consumer PWA with no accounts. Rate
   limiting is the sole compensating control against abuse of the paid API
   key. Three layers, matching the bica project pattern:
   - **Burst:** 30 requests/minute per IP, in-memory counter (per-isolate,
     no Cloudflare binding needed). Stale entries are swept on each check
     so the counter map does not grow without bound.
   - **Daily per-IP:** 200 requests/day per IP, tracked in a `TtsBudget`
     Durable Object with key `tts:ip:${ip}`. Fails open when the DO is
     unavailable — availability of the feature takes priority over this
     layer.
   - **Daily global:** 10,000 requests/day across all IPs, tracked in the
     same `TtsBudget` Durable Object with key `tts:global`. This caps the
     Mistral bill at roughly $0.70/day. Fails closed when the DO is
     unavailable — the cost cap must hold even during a DO outage.
   The letters-only lemma validation also blocks Voxtral emotion/pace markup
   injection (`[pause]`, `[pace=slow]`). The Durable Object requires the
   Workers Paid plan (available on this account). All rate-limit logic lives
   in version control — no dashboard-only configuration. DO counters persist
   via `ctx.storage` so an eviction or deploy does not reset the daily cost
   cap.
4. **Curated voice per language.** One voice ID per pack language, chosen by
   us: en=`voice_478` (Sheila, US-F), de=`voice_481` (Heidi, F),
   es=`voice_483` (Elena, F), pt=`voice_480` (Gabriela, F),
   fr=`voice_592` (Marie, F), it=`voice_482` (Lorenzo, M). No user-facing
   voice picker (consistent with ADR 0037 decision 5).
5. **Lemma only.** The speak button speaks the lemma only, same contract as
   ADR 0037. The example sentence is not spoken.
6. **mp3 format.** Smaller payload than wav, universal browser support,
   adequate quality for single-word pronunciation on mobile networks.
7. **Silent fallback.** When cloud speech fails, the on-device voice is used
   without notification. If on-device also fails, the existing "Could not play
   the word" line shows. No new UI states.
8. **Activity indicator at fetch start.** The speaking indicator fires when
   the fetch starts, not when audio begins playing, so the button does not
   look dead during the 1–3s network latency.

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| **Opt-in cloud TTS with silent fallback (chosen)** | Consistent voice quality; no cost until enabled; existing UX preserved | New public endpoint; third-party data transfer; network latency |
| Cloud TTS on by default (opt-out) | Better quality out of the box | Cost and data transfer without explicit consent |
| User-selectable voice per language | Learner preference honored | Significant scope: UI, storage, i18n, testing across 6 languages |
| Speak lemma + example sentence | More learning value | Doubles cost per tap; changes interaction contract |
| wav format | Marginally better quality | Larger payload; unnecessary for short lemmas on mobile |
| Amend ADR 0037 in place | Fewer files | Contradictory history — the ADR would say both "No cloud TTS" and "cloud TTS" |

## Consequences

- ADR 0037 decision 1 ("No cloud TTS") is superseded. All other ADR 0037
  decisions (EndCard-only surface, lemma-only, hide when unsupported, iOS
  gesture requirements for the on-device path) remain in force.
- A new public endpoint `/api/tts` spends a paid API key. Rate limiting uses
  three layers: in-memory burst counter (30/min/IP), `TtsBudget` Durable
  Object for daily per-IP (200/day) and daily global (10,000/day) counters.
  The DO requires the Workers Paid plan. All rate-limit code and configuration
  (`wrangler.toml` binding, DO class) lives in version control.
- The `TtsBudget` Durable Object must be created and bound in `wrangler.toml`
  before the `/api/tts` endpoint ships. The migration tag and class name are
  part of the implementation plan.
- The `MISTRAL_API_KEY` Cloudflare Pages secret must be configured for both
  production and preview environments before this ships.
- Cloud speech adds 1–3s latency over on-device speech. The activity indicator
  covers this, but learners on slow connections may notice the difference.
- Cost at scale: $13 per million characters. At ~7 chars per lemma, one dollar
  covers roughly 140K pronunciations. The daily global cap of 10,000 requests
  limits spend to roughly $0.70/day. Opt-in only; monitor the Mistral usage
  dashboard after launch.
- The model is pinned to `voxtral-mini-tts-3-1` (not `-latest`) so a future
  model rotation does not silently change behavior. If Voxtral is retired,
  the silent fallback means learners never see a broken feature.
- GLOSSARY.md gains **Cloud speech** and **On-device voice** terms.
