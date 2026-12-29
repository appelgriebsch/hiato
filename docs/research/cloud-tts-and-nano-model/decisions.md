# Decisions — mistral-5-nano switch + Voxtral cloud TTS option

Date: 2026-12-24. Grilling on the request to switch the build-time LLM from `mistral-small-latest` to `mistral-5-nano` and add an opt-in cloud TTS option via `voxtral-mini-tts-3-1` with local fallback. Facts are in [research.md](research.md).

## Q1 — Model switch: switch default now

**Chosen:** Change the default `MISTRAL_MODEL` in `scripts/mistral-chat.ts` from `'mistral-small-latest'` to `'mistral-5-nano'`. Amend ADR 0048 to record the switch.

**Why:** `mistral-5-nano` is cheaper ($0.105/$0.30 vs $0.15/$0.60 per M tokens) with a larger context window (1M vs 256K). The existing retry logic in `mistralChat` (5 attempts, exponential backoff for 408/429/5xx) already handles the transient instability risk of a Public Preview model. `MISTRAL_MODEL` env override remains as the rollback path.

**Rejected:** Keep `mistral-small-latest` as default — does not achieve the switch. Soak period first — unnecessary given the retry logic and env override rollback path.

## Q2 — Cloud TTS default: opt-in (off by default)

**Chosen:** Cloud TTS is off by default. The user enables it via a toggle on the About page, following the existing `SoundCard` pattern (`role="switch"`, stored in `localStorage`).

**Why:** Cloud TTS costs $13/1M chars and sends the lemma text to Mistral's API. The user must explicitly consent before any cost or data leaves the device. Aligns with the existing Sound effects toggle being off by default.

**Rejected:** Opt-out (on by default) — incurs cost and sends data to a third party without explicit consent.

## Q3 — Voice selection: curated default per language

**Chosen:** One Voxtral voice ID per pack language, chosen by us. No user-facing voice picker.

| Pack lang | Voice | Voice ID |
| --- | --- | --- |
| en | Sheila (US, F) | `voice_478` |
| de | Heidi (F) | `voice_481` |
| es | Elena (F) | `voice_483` |
| pt | Gabriela (F) | `voice_480` |
| fr | Marie (F) | `voice_592` |
| it | Lorenzo (M) | `voice_482` |

**Why:** A voice picker is significant scope (UI, storage, i18n, testing across 6 languages). ADR 0037 already declined a voice picker for local TTS ("No Settings voice picker"). One good default per language covers the use case.

**Rejected:** User picks per language — scope creep for v1.

## Q4 — Speak scope: lemma only

**Chosen:** The EndCard speak button speaks the lemma only, same contract as today (ADR 0037). Cloud TTS is a drop-in quality upgrade for the existing button.

**Why:** Keeps the interaction contract stable. Speaking the example sentence too would double API cost per tap and change the UI contract.

**Rejected:** Lemma + example sentence — changes the contract, doubles cost.

## Q5 — Audio format: mp3

**Chosen:** Request `response_format: "mp3"` from the Voxtral API.

**Why:** Smaller payload than wav, universal browser support, adequate quality for single-word pronunciation on mobile networks.

**Rejected:** wav — larger payload, marginal quality gain unnecessary for short lemmas.

## Q6 — Rate limiting: 30 req/min per IP

**Chosen:** Cloudflare native rate limiting on `/api/tts`: 30 requests per minute per IP address.

**Why:** Generous enough for normal use (one tap per round, even repeated taps), tight enough to prevent scripted draining of the paid Mistral API key. Cloudflare Pages/Workers provides this natively.

**Rejected:** 10 req/min — may frustrate users re-tapping to hear pronunciation. No rate limit — unacceptable abuse risk on a public endpoint spending a paid key.

## Q7 — ADR approach: new ADR 0071 + amend ADR 0048

**Chosen:** Write a new ADR (0071) for the cloud TTS option that explicitly supersedes the "No cloud TTS" decision in ADR 0037. Amend ADR 0048 to record the `mistral-5-nano` model switch.

**Why:** ADR 0037's "No cloud TTS" is being reversed. A new ADR that supersedes that specific decision is cleaner history than editing an accepted ADR to contradict itself. ADR 0048 amendment follows the existing pattern (it already has two amendments).

**Rejected:** Amending ADR 0037 in place — contradictory history (the ADR would say "No cloud TTS" and "cloud TTS" in different sections).

## Q8 — Fallback UX: silent fallback

**Chosen:** When cloud TTS is enabled but the request fails (offline, API error, rate limited), silently fall back to the browser `speechSynthesis` path. If local TTS also fails, show the existing "Could not play the word" line. No new UI states.

**Why:** The user asked for cloud TTS as a quality upgrade, not a different interaction. Silent fallback preserves the existing UX contract. Adding a "using device voice" notification adds UI complexity and i18n keys for a transient condition.

**Rejected:** Notify on fallback — adds UI states and i18n burden for a transient condition the user did not ask about.
