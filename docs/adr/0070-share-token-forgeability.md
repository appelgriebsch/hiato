# ADR 0070: Share URL tokens are forgeable — accepted risk

- **Status**: Accepted
- **Date**: 2026-12-27
- **Deciders**: Andreas Gerlach
- **Amends**: ADR 0036
- **Supersedes**: none
- **Related issues**: #78 (original share tokens), #440 (code review finding)

## Context

Share URL tokens (`/share?p=…`) encode a `ShareCardPayload` as base64url
JSON. The payload contains only non-spoiler fields: `lang`, `cefr`,
`streak`, `dateKey`, `wordLength`, `won`, `mode`. The lemma, Gloss, and
answer are never encoded (ADR 0036).

A code review (#440) noted that tokens are forgeable: anyone can craft a
token with an arbitrary streak count, date, or win/loss status, since
there is no HMAC or server-side validation.

## Decision

The forgeability is an **accepted risk**. The impact is low:

- A forged token only affects a share card image and text. It does not
  grant access to any user data, modify any state, or affect the
  learner's actual streak or progress.
- All state (streaks, Pocket, history, prefs) lives in the learner's
  own localStorage. A forged share link cannot inject into it.
- The share card is a social artifact, not an authoritative record.

Adding HMAC would require a server-held key (Cloudflare Worker or
similar), which is architectural overhead disproportionate to the risk.
The app has no server-side component for share validation today.

## Consequences

- Anyone can craft a share link showing any streak/date/result.
- This is cosmetically misleading but has no security or privacy impact.
- If result integrity ever matters (e.g. leaderboards, competitions),
  revisit this ADR and add HMAC with a server-held key.
- The `FORBIDDEN_TOKEN_KEYS` stripping in `share-url.ts` remains the
  defense against spoiler leaks — that boundary is not affected by
  forgeability.
