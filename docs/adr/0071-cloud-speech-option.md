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
   key. A single burst layer using the Cloudflare Cache API: 30 requests/minute
   per IP. The counter is a cache entry with a 60s TTL, shared across isolates
   within a data center. Eventually consistent across data centers — a
   distributed abuser could exceed the limit slightly. An in-memory per-isolate
   fallback takes over when the Cache API is unavailable, so a cache outage
   does not disable rate limiting entirely. Cloudflare Pages Functions cannot
   export Durable Object classes (the Pages bundler strips non-route exports
   from the worker bundle), so a DO-based daily cap is not possible on Pages.
   Cost control relies on the opt-in nature of the feature and monitoring the
   Mistral usage dashboard. The letters-only lemma validation also blocks
   Voxtral emotion/pace markup injection (`[pause]`, `[pace=slow]`). All
   rate-limit logic lives in version control — no dashboard-only configuration,
   no paid plan required.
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
  the Cloudflare Cache API (30/min/IP, 60s TTL, shared across isolates within
  a data center) with an in-memory per-isolate fallback for cache outages.
  There is no cross-data-center daily cap — Pages Functions cannot host
  Durable Object classes. Cost control relies on opt-in adoption and Mistral
  dashboard monitoring. All rate-limit code lives in version control; no
  dashboard configuration or paid plan is required.
- The `MISTRAL_API_KEY` Cloudflare Pages secret must be configured for both
  production and preview environments before this ships.
- Cloud speech adds 1–3s latency over on-device speech. The activity indicator
  covers this, but learners on slow connections may notice the difference.
- Cost at scale: $13 per million characters. At ~7 chars per lemma, one dollar
  covers roughly 140K pronunciations. Without a daily global cap, cost
  control depends on opt-in adoption being low and active monitoring of the
  Mistral usage dashboard. If abuse is observed, Cloudflare dashboard rate
  limiting rules can be added as a compensating control.
- The model is pinned to `voxtral-mini-tts-3-1` (not `-latest`) so a future
  model rotation does not silently change behavior. If Voxtral is retired,
  the silent fallback means learners never see a broken feature.
- GLOSSARY.md gains **Cloud speech** and **On-device voice** terms.

## Amendment (2026-12-29) — ADR 0072

The claim in decision 3 and the Consequences section that "a DO-based daily cap
is not possible on Pages" was **incorrect**. Pages Functions cannot *define*
Durable Object classes inside the Pages project, but they CAN *bind* to DO
classes defined in a **separate Worker** via `script_name` in `wrangler.toml`.
This is a documented, supported pattern
(`https://developers.cloudflare.com/pages/functions/bindings/`).

ADR 0072 records the decision to deploy a `TtsBudget` DO from a separate Worker
(`hiato-tts-budget`) and bind it to the Pages project. This adds strongly
consistent daily caps: 200 req/day per IP and 10,000 req/day global. The Cache
API burst layer (30 req/min/IP) remains as Layer 1. See ADR 0072 for the full
decision record and `docs/research/tts-rate-limit-do-migration/research.md` for
primary-source citations.

## Amendment (2026-12-30) — Serialized playback and iOS retry

- Identical in-flight Cloud speech calls share one promise. Calls for different
  lemmas serialize, so repeated taps do not create duplicate requests and
  different words do not overlap.
- Outside iOS, the silent one-tap fallback to the On-device voice is unchanged.
  On iOS, a failed Cloud speech attempt shows a localized instruction to tap
  again. The next tap calls `speakLemma` synchronously inside the click gesture
  and uses the On-device voice. This supersedes silent one-tap fallback on iOS
  only, because an awaited cloud failure cannot preserve that gesture.
- Physical iPhone verification remains required before Promote.
