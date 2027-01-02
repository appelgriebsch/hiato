# Spike: Semantic embeddings and forms (#415)

- **Date**: 2026-12-01
- **Base**: `4dc5768` (origin/main, #427). Rebuilt after that merge so the files match the packs CI checks.
- **Issue**: #415, gate for epic #414
- **Verdict**: **NO-GO**

S2 (#416) through S5 (#421) stay blocked. No Semantic ADR is written. ADR 0067 on this base is the grow-final parity gate. The next free ADR number, when a later note records GO, is 0068.

## What shipped in this spike

Guess universe: every Pack lemma, A1 through C2, in slot order, fold keys as in ADR 0058.

Vectors: lemma + Gloss (no IPA, no example sentences). Model `intfloat/multilingual-e5-small` (MIT, source dim 384), mean-pooled with the `query: ` prefix from the pinned Xenova `onnx/model_quantized.onnx` (revision and sha256 in `scripts/semantic-embed.py`), PCA to 128, one global int8 scale. File `public/semantic/<lang>.bin`, magic `HIATOSEM`, version 1. Header fields: version, lang, dims, count, scale, model, licence `MIT`, note `computed at build time`, pin, then the words, then row-major int8. The pin is the SHA-256 of `cefr:version:order:body` for A1–C2 from `scripts/data/pack-pin.json`, so a Gloss change fails `packs:check`.

Forms: `public/semantic/<lang>.forms.json`, front-coded, separate file so the CC-BY-SA surfaces stay out of the MIT blob. Source: the pinned wiktextract dumps in `scripts/data/wiktextract/sha256.json` (kaikki.org, CC-BY-SA 4.0). This worktree's copies match those SHA-256 values and byte sizes. Rules follow the #415 list: top-level `word` only, excluded tags, exact-lemma win, denylist drop without echoing the denied word, DE separable first token, FR subject-pronoun split, FR/IT elision. Front-coding is prefix length, suffix length, suffix bytes, comma-separated base36 indexes, then `;`. Lengths of 36 or more use `*` plus two base36 digits.

`potion-multilingual-128M` (MIT, model2vec, 256-d) was embedded as the second MIT candidate. fastText was not used. Both MIT models cleared the size and overlap gates; e5 with the Gloss is the one written into `public/semantic/`.

Build entry points (not runtime dependencies): `scripts/semantic-embed.py`, `scripts/semantic-build.ts`. `packs:check` checks word order, the pin, fold-uniqueness, forms indexes, identity keys, and denylisted forms keys. A size miss is logged with `OVER` and does not by itself fail the checker.

## Go / no-go

| Gate | Result |
| --- | --- |
| Vectors ≤ 1 MiB raw per language | Pass. Largest is ES at 818245 bytes. |
| Forms ≤ 512 KiB raw per language (524288 bytes, uncompressed) | Pass. Largest is ES at 470901 bytes. |
| Vectors + forms ≤ 1.5 MiB raw per language | Pass. Largest is ES at 1289146 bytes. |
| Int8 top-10 overlap with the post-PCA float ranking ≥ 80% | Pass. 97.9–98.5% over 200 queries, seed 415. |
| ≥ 70% of neighbours plausible, two raters, with agreement | Open. One rater worksheet is attached. A second rater has not scored it. |
| One full rank (6000 × 128 int8 dot + sort) ≤ 50 ms in Playwright at 4× CPU | Unmeasured here. Spec: `e2e/semantic-rank.spec.ts`. |
| Forms coverage per language | Reported below. |
| Licence note per artefact | In the file headers and in this note. |

The automatic size and overlap gates pass. The dual-rater gate is open, and the 4× timing was not recorded in this environment, so the spike is a NO-GO. The 16 ms line that would choose a Worker versus the main thread is also unmeasured. The spec runs the rank on the main thread with `Int8Array`.

Chromium is installed under the session Playwright path. Launch failed before any timing sample: `bootstrap_check_in org.chromium.Chromium.MachPortRendezvousServer` returned permission denied (1100), then SIGTRAP. A Bun loop is not a substitute for the Playwright 4× criterion.

Multi-SimLex Spearman for EN/ES/FR was not computed.

## Vectors

PCA target is 128 because a 6000 × 256 int8 matrix is 1.536 MiB before the header, which misses the 1 MiB cap. 64 was not required once 128 fit.

Overlap is int8 versus the float rows after PCA, the space that was quantised. Mean of `|top10 ∩ top10| / 10`. Ties break toward the lower index.

| Lang | Lemmas | Dims | Scale | Top-10 overlap | Bytes | Order hash (first 12) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| en | 4928 | 128 | 0.00511 | 98.5% | 669844 | `88ac49e63312` |
| pt | 6000 | 128 | 0.00548 | 97.9% | 817426 | `7f94f192d4a0` |
| de | 5931 | 128 | 0.00586 | 98.6% | 810149 | `35b92f45c50c` |
| es | 5999 | 128 | 0.00523 | 98.4% | 818245 | `3b9982a3e4cf` |
| fr | 5816 | 128 | 0.00502 | 98.5% | 792318 | `1b2573d7d7c9` |
| it | 5678 | 128 | 0.00544 | 98.6% | 775125 | `7312ece9c1b9` |

Model string in every bin: `intfloat/multilingual-e5-small`. Licence: `MIT`. Note: `computed at build time`.

## Model choice (EN ablation)

Chip hot rate below is the share of Synonym chips that are themselves Pack lemmas and land at rank ≤ 10. Warm-or-hot is rank ≤ 100. Ranks are 1-based and include the query lemma, so a neighbour at rank 2 is the nearest other word. Hot for the product bands is ranks 2–10.

The four-way ablation is the pre-PCA float space (e5 384-d, potion 256-d), EN only, 4021 pack-lemma chips out of 8323 chips:

| Input | Model | Chip hot | Chip warm-or-hot |
| --- | --- | ---: | ---: |
| Lemma + Gloss | e5 | 36.2% | 68.2% |
| Lemma only | e5 | 6.2% | 22.9% |
| Lemma + Gloss | potion | 19.0% | 47.6% |
| Lemma only | potion | 1.3% | 6.2% |

Lemma-only neighbours, same float probe:

- e5: OVEN → EVEN, ENVY, OWNER. KITCHEN → COOKING, CHICKEN.
- potion: OVEN → OPEN. KITCHEN → CATERING, CATCH. This is the #415 spelling-neighbour probe.

Shipped int8 (e5 + Gloss, PCA 128) nearest other words for the same probes:

- OVEN → ROAST, BAKE, FRY, COOK, COOKER, STOVE, FREEZER
- KITCHEN → BAKE, MICROWAVE, HAMBURGER, STOVE, BEAN, COOK, COOKING
- HOT → HEAT, WARM, BOIL, HEATING, FEVER, FREEZING, BOILED
- COLD → FREEZING, HEAVY, CLOSED, BAD, CHILLY, DIRTY, ILL
- HAPPY → GLAD, CHEERFUL, HAPPILY, BEAUTIFUL, FINE, FUN, CHEERFULLY
- BANK → CHECKOUT, HOTEL, BANKING, MINT, MARKET, CASHPOINT, BANKER

KITCHEN's Gloss is "Room where we cook food." BEAN sits in that cooking cluster. COLD's neighbours include HEAVY, CLOSED, BAD, DIRTY, ILL: Gloss wording of the shape "not X" pulls the contrasted word and other negated adjectives into the same region. That is a Gloss-quality risk for the 70% plausible-neighbour gate. The spike keeps lemma + Gloss as the input. It does not retune the text to chase the score.

## Shipped int8 chip rates and antonyms

These ranks are the shipped matrix: one GEMM of the int8 rows, same tie-break as `argsortDesc`. They are the numbers to read. The ablation table above is the pre-PCA float space and is slightly more optimistic on EN hot (36.2% there, 35.1% here).

`pack chips` counts Synonym chips whose fold key is a Pack lemma. `resolved` counts chips that are a Pack lemma or a forms key. `form only` is the second of those.

| Lang | Chips | Pack chips | Hot | Warm-or-hot | Resolved | Form only |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| en | 8323 | 4021 | 35.1% (1410) | 69.6% | 52.3% | 328 |
| pt | 7681 | 2006 | 26.5% (532) | 55.7% | 36.1% | 766 |
| de | 6943 | 2591 | 21.6% (560) | 49.0% | 43.0% | 392 |
| es | 8091 | 3903 | 28.6% (1115) | 57.4% | 54.2% | 485 |
| fr | 7325 | 3607 | 21.3% (770) | 49.8% | 54.4% | 379 |
| it | 6434 | 2619 | 28.1% (736) | 58.7% | 45.8% | 326 |

Antonym rank of the second lemma given the first, on the shipped int8 matrix. "Absent" means that spelling is not a Pack lemma, so the pair was not scored.

| Lang | Pairs |
| --- | --- |
| en | HOT→COLD #21, BIG→SMALL #18, GOOD→BAD #886, OPEN→CLOSE #3, HAPPY→SAD #183, BEGIN→END #102 |
| pt | QUENTE→FRIO #115. AMOR, ÓDIO's partner, GRANDE, BOM, DIA, NOITE are absent as a pair. |
| de | LIEBE→HASS #30, ANFANG→ENDE #10, HEIß→KALT #136, GROß→KLEIN #134, GUT→BÖSE #2177, TAG→NACHT #3 |
| es | AMOR→ODIO #114, CALIENTE→FRÍO #33, GRANDE→PEQUEÑO #2, DÍA→NOCHE #5. BUENO is absent. |
| fr | AMOUR→HAINE #218, CHAUD→FROID #8, GRAND→PETIT #2, BON→MAUVAIS #338, JOUR→NUIT #129 |
| it | CALDO→FREDDO #28, GRANDE→PICCOLO #18, BUONO→CATTIVO #397, GIORNO→NOTTE #20. ODIO is absent (ODI is a different lemma and was not substituted). |

Hot antonym leaks (rank 2–10): EN OPEN→CLOSE #3; DE ANFANG→ENDE #10 and TAG→NACHT #3; ES GRANDE→PEQUEÑO #2 and DÍA→NOCHE #5; FR CHAUD→FROID #8 and GRAND→PETIT #2. These are part of why the plausible-neighbour gate cannot be waved through on the automatic numbers.

## Neighbour worksheet

`docs/spikes/0306-semantic-neighbours.json` holds 45 queries per language, 15 from each of A1, B1, and C1, drawn with seed 415 from noun, verb, then adjective until the band is full. Each row is the query plus its 10 nearest other lemmas under the shipped int8 ranker. The file is unrated. A second human rater still has to score it against the rubric (gold / same situation / unrelated) before the 70% gate can pass.

## Forms

Coverage is the share of Pack lemmas that keep at least one form key. `exactLemmaSkips` counts surfaces that were dropped because they are a bare auxiliary, the lemma itself, or another Pack lemma. Denied surfaces are counted in `droppedDenied` and are not written into the file or this table's examples.

| Lang | Lemmas with a form | Coverage | Keys | Denied | Exact-lemma skips | Raw bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| en | 4306 / 4928 | 87.4% | 15331 | 19 | 3132 | 127427 |
| pt | 538 / 6000 | 9.0% | 21406 | 6 | 1857 | 166583 |
| de | 5284 / 5931 | 89.1% | 31823 | 241 | 23143 | 256225 |
| es | 5390 / 5999 | 89.8% | 61026 | 38 | 1490 | 470901 |
| fr | 5483 / 5816 | 94.3% | 32641 | 12 | 3067 | 269938 |
| it | 4530 / 5678 | 79.8% | 44540 | 23 | 1864 | 346261 |

EN keeps a form on 87.4% of lemmas (the #415 reference was about 86%) and writes 15331 form keys (the reference surface count was 10038). This note does not treat those two counts as the same unit.

Trailing `!` marks are stripped before the fold, so a DE imperative does not hide the stem from the denylist or the exact-lemma rule. An exact denylist entry is also matched after the FR `È`→`É` fold.

Skip split for the files in this rebuild (surface occurrences): EN identity 2544, cross-lemma 588. PT identity 1, cross-lemma 1856. DE identity 18434, cross-lemma 2985, bare auxiliary 1724. ES identity 19, cross-lemma 1471. FR identity 2220, cross-lemma 847. IT identity 2, cross-lemma 1862. Every PT skip is a surface whose fold equals a different Pack lemma. The dump itself only contains form rows for 548 of the 6000 PT lemmas. #415 expected on the order of 1240 cross-lemma collisions and about 9% coverage. Coverage matches. The 1856 figure counts surface occurrences, so it is not the same unit as a unique-key collision count.

PT stays out of the pilot. It needs a plural and finite-form source beyond this wiktextract `forms` list before coverage is in the band of the other five languages (about 80–94%). The exact-lemma rule stays: a form that fold-equals another Pack lemma is dropped.

## Licence

| Artefact | Terms |
| --- | --- |
| `public/semantic/<lang>.bin` | MIT. Model `intfloat/multilingual-e5-small`, graph Xenova `onnx/model_quantized.onnx` revision `761b726dd34fb83930e26aab4e9ac3899aa1fa78`. Vectors computed at build time. Weights are not shipped. |
| `public/semantic/<lang>.forms.json` | CC-BY-SA-4.0. Wiktextract forms, kaikki.org, Tatu Ylonen / wiktextract. Front-coded at build time. |
| `scripts/semantic-embed.py` | One-off builder. Wheel pins are in `scripts/semantic-embed.requirements.txt`. They stay outside `package.json`. |

## Tests

`bun test scripts/semantic-forms.test.ts scripts/semantic-quant.test.ts` — 16 pass. Covers the forms rules, a six-language front-code round trip, a prefix of length 40, int8 top-10 overlap ≥ 80% on a synthetic matrix, deterministic tie-break, and the bin header round trip.

`bun run packs:check` — passed, 36 packs. Semantic size lines are inside the caps. `scripts/data/hunspell-verdicts.json` and `scripts/data/lemma-extras-gate.json` were not rewritten.

`bunx oxlint --deny-warnings` on the new TypeScript files — 0 warnings.
