# ADR 0048: Example sentence source and license — Tatoeba (CC-BY 2.0 FR) + original Mistral-generated fallback

- **Status**: Accepted
- **Date**: 2026-11-11
- **Deciders**: Andreas Gerlach
- **Supersedes**: none (ADR 0043 deferred this decision)
- **Related issues**: #225, #246, #247, #248

## Context

Issue #225 wants one example sentence per word on the EndCard, in the pack language, credited on About with its license. ADR 0043 deliberately avoided a pack schema change; #225 now pays that cost. The sentence source was unverified in the issue. Tatoeba (tatoeba.org) releases its textual sentences under CC-BY 2.0 FR: reuse is allowed with attribution — stating that sentences are from Tatoeba, linking https://tatoeba.org, and naming the license. This is the same model Clozemaster uses. The repo already generates original learner copy (glosses, synonym chips) with an LLM and treats it as original Hiato content, and already credits third-party data per pack (ADR 0029).

## Decision

Hybrid source, per the 2026-11-11 grill:

1. **Primary: Tatoeba sentences, CC-BY 2.0 FR.** A build-time script downloads the per-language Tatoeba dumps and selects one sentence per lemma (whole-word match, shortest/cleanest, profanity guard and denylist reuse). Every pack that ships a Tatoeba sentence credits Tatoeba in `attribution`/`license`, About shows one "Example sentences" card (Tatoeba, CC-BY 2.0 FR, link), and NOTICE/THIRD-PARTY.md carry the same line.
2. **Fallback: original Mistral-generated sentences** (Mistral AI, `mistral-small-latest` via `MISTRAL_API_KEY`, `MISTRAL_MODEL` to override; amended 2026-11-12 — `mistral-large-4-0` was still in preview and hung/502'd on every CI call in run 43222663925) when no Tatoeba sentence qualifies. These are original Hiato copy and need no external credit.
3. **Level gate: Mistral CEFR check per sentence.** Every candidate — Tatoeba or generated — must pass a Mistral check that the sentence stays within the pack's CEFR level (A1–B1 must stay within level, same standard as glosses per ADR 0030). Failures are rejected, not patched. `packs:check` enforces the gate log.

## Options Considered

| Option | Pros | Cons |
| --- | --- | --- |
| Tatoeba only | Real sentences, proven model | Gaps for rare lemmas; level fit unverified without a gate |
| Original Mistral-generated only (chosen fallback) | Zero licensing surface; level-promptable | Model quality risk at A1–B1; needs the CEFR gate anyway |
| **Hybrid Tatoeba + Mistral (chosen)** | Best sentence where one exists; original copy fills gaps; one gate covers both | Two source kinds to credit and maintain |
| Other corpora (OpenSubtitles, CEFRLex, Tatoeba audio) | — | OpenSubtitles text licensing murky; CEFRLex all-rights-reserved (already rejected in ADR 0029); audio out of scope |

## Grill decisions (2026-11-11, Andreas)

1. **Hybrid source.** Tatoeba and our own LLM.
2. **Pilot then widen.** EN + DE A1–B1 first, then all 36 packs. *Amended 2026-11-12 (Andreas): widen to the 24 A1–B2 packs only; C1/C2 ship no examples (ADR 0049 §3, #248).*
3. **LLM CEFR check per sentence** as the A1–B1 level gate.

## Amendment (2026-11-12, #247 reopen)

Staging verification of 248b588 found Tatoeba stock persona names (Tom, Mary, Sami, …) in 395 shipped A1–B2 examples, wrong-sense sentences (DE A1 `JACK` = "Jack stand früh auf.", FR A1 `PARTIE` = "Elle est partie."), and unsuitable content ("Tom è morto.", "Tom had an affair."). Changes:

1. **Stock-name guard.** `scripts/data/tatoeba-stock-names.txt` is a small curated list of Tatoeba stock persona names. A candidate sentence containing one of these as a capitalized token **at any position, including sentence-initial**, is rejected. The lemma itself is exempt, so a lemma that equals a stock name (e.g. `JACK`) can still receive an example. The big `lemma-names.txt` mid-sentence check is unchanged and is **not** applied to the first token (many common words, e.g. German nouns, are on it). `packs:check` applies the same deterministic rule to every shipped `example`.
2. **Stricter single gate call (gate version 2).** The one gate prompt now receives the lemma's `gloss` and answers PASS only if (a) the sentence is within the CEFR level, (b) it uses the word in the gloss sense (skipped when there is no gloss), and (c) it suits a general-audience learning app — no death, killing, crime or prison, violence or threats, sex or affairs, drugs, self-harm, or illness used for shock. The generate fallback prompt gets the same gloss and content rule. Failures are still rejected, not patched. The call goes through `mistralChat` (Mistral AI, `mistral-small-latest` via `MISTRAL_API_KEY`; the xAI experiment of #267/#268 did not work out and was reverted).
3. **Gate versioning.** Every gate-log entry carries `gate: 2`. `packs:check` treats an entry with no version or version 1 as stale for any shipped `example`, so every existing verdict re-runs once under the stricter gate and no old wrong-sense or dark sentence survives via the cache. Staleness uses the gate version and the verdict only; the logged source (`tatoeba` / `mistral` / hand-written `fixture`) does not affect it.

## Amendment (2026-11-13, #279)

The lemma exemption in the stock-name guard above no longer applies, except in German: nouns are capitalised, so a `de` lemma's own spelling stays allowed. Elsewhere a capitalised stock-name token is rejected even when it is the lemma (`Tom`, `Jack`). A lowercase use stays allowed. Lemmas listed in `scripts/data/example-skip.txt` ship no example: the pipeline does not search Tatoeba or call the model for them, and `packs:check` fails if one still has an `example`.

## Amendment (2026-12-24, #458)

The default `MISTRAL_MODEL` in `scripts/mistral-chat.ts` changes from
`mistral-small-latest` to `mistral-5-nano`. Reasons: `mistral-5-nano` is
cheaper ($0.105/$0.30 vs $0.15/$0.60 per M input/output tokens) and has a
larger context window (1M vs 256K tokens). `mistral-5-nano` is in Public
Preview (released 2026-12-17); the existing retry logic in `mistralChat`
(5 attempts, exponential backoff for 408/429/5xx) handles transient
instability, and the `MISTRAL_MODEL` environment variable override remains
as the rollback path to `mistral-small-latest` if preview instability
appears in CI runs.

## Consequences

- Pack JSON gains `example?: string` per lemma (ADR 0049); pack `version` bumps when examples land.
- Pack size grows roughly 30–60 bytes per lemma (~+25–35% per pack); selected-language precache only (ADR 0006), size delta reported in #248.
- About/NOTICE/THIRD-PARTY credit Tatoeba CC-BY 2.0 FR wherever a Tatoeba sentence ships.
- CC-BY attribution is aggregate (Tatoeba + license + link), the attribution model Tatoeba's own FAQ endorses.
