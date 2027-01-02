# Third-party bill of materials

Direct dependencies declared by this repository. Rows returned by the PR #40 review were checked against public advisories on 2026-09-22. Rows no matched expert returned are marked `unknown` / `not checked`. The PR #128 review re-checked `bun` 1.4.2 on 2026-10-04 (MIT, no critical update, no CVE in 1.4.2). The PR #177 review re-checked `dictionary-it` 2.0.0 and `nspell` 2.1.5 on 2026-10-11 (no critical update, no CVE). The PR #213 review checked `@playwright/test` 1.64.1 on 2026-10-18 (Apache-2.0, no known vulnerabilities; CVE-2025-59288 was fixed in 1.55.1). The PR #217 review checked `bun` 1.4.4, `license-checker-rseidelsohn` 4.4.2, `oxlint` 1.90.0 and `wrangler` 4.136.2 against OSV on 2026-10-27 (no advisories); `undici`/`sharp` are overridden under wrangler to clear miniflare's pinned versions. The #368 dependency bump re-checked `vite` 8.3.8, `wrangler` 4.166.0 and the `undici` override 7.30.2 against OSV on 2026-11-25 via `bun audit` (no advisories at or above high; the vite bump clears GHSA-p4f5-76q4-ffq7). The #368 follow-up made CI gate on the full non-`--prod` `bun audit --audit-level=high`, so devDependencies are scanned too. The 2026-12-30 review updated transitive `glob` to 14.0.9, `minimatch` to 11.0.31, `semver` to 6.3.2 / 7.8.6, and `terser` to 5.51.3. This clears GHSA-3g3m-2fjr-6pw4, GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-rfgr-cjwv-66j6, GHSA-6jpm-p5cq-9q44, GHSA-qxr8-q827-836c, and GHSA-c6wh-w8c3-cv3g. Full `bun audit` reports no vulnerabilities, and CI now gates on it without an audit-level threshold. The 2027-01-01 review updated transitive `glob` to 15.0.21, `ws` to 8.23.4, `minimatch` to 11.0.33, and `path-scurry` to 4.1.8 (dropping `minipass` and the `path-scurry` `lru-cache`). This clears GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3, GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w, and GHSA-25qv-j4h4-x525. Full `bun audit` reports no vulnerabilities. Other rows were not re-checked.

| Name | Version | License | Critical update | CVEs |
| --- | --- | --- | --- | --- |
| @playwright/test | 1.64.1 | Apache-2.0 | | none found |
| @tailwindcss/vite | 4.3.3 | MIT | | none found |
| @types/node | 24.13.6 | unknown | | not checked |
| @types/react | 19.3.0 | unknown | | not checked |
| @types/react-dom | 19.3.0 | unknown | | not checked |
| @vitejs/plugin-react | 6.1.1 | MIT | | none found |
| bun | 1.4.4 | MIT | | none found |
| class-variance-authority | 0.7.1 | Apache-2.0 | | none found |
| clsx | 2.1.1 | MIT | | none found |
| dictionary-de | 3.0.0 | unknown | | not checked |
| dictionary-en | 4.0.0 | unknown | | not checked |
| dictionary-en-gb | 3.0.0 | MIT AND BSD | | not checked |
| dictionary-es | 4.0.0 | unknown | | not checked |
| dictionary-fr | 3.0.0 | MPL-2.0 | | not checked |
| dictionary-it | 2.0.0 | GPL-3.0 | | none found |
| dictionary-pt | 4.0.0 | unknown | | not checked |
| dictionary-pt-pt | 2.0.0 | unknown | | not checked |
| license-checker-rseidelsohn | 4.4.2 | BSD-3-Clause | | no direct advisory; transitive glob/minimatch/semver advisories cleared by glob 15.0.21, minimatch 11.0.33, and semver 6.3.2 / 7.8.6 |
| nspell | 2.1.5 | MIT | | none found |
| oxlint | 1.90.0 | MIT | | none found |
| react | 19.3.0 | MIT | | none found |
| react-dom | 19.3.0 | MIT | | none found |
| react-router-dom | 7.18.7 | MIT | | none found |
| tailwind-merge | 3.7.0 | MIT | | none found |
| tailwindcss | 4.3.3 | MIT | | none found |
| Tatoeba sentences (per-language dumps, data not a package) | downloaded dump | CC-BY 2.0 FR — https://tatoeba.org | | n/a — data, not a package; used under CC-BY 2.0 FR attribution (ADR 0048) |
| Wiktionary via wiktextract (kaikki.org per-language extracts, data not a package) | downloaded dump | CC-BY-SA-4.0 — https://creativecommons.org/licenses/by-sa/4.0/ | | n/a — data, not a package; aggregate attribution in NOTICE/About (ADR 0055, #316) |
| Semantic inflection forms (`public/semantic/<lang>.forms.json`, derived from the wiktextract dumps above) | build-time extract | CC-BY-SA-4.0 — same dumps | | n/a — data, not a package; separate from the MIT vector file (#415) |
| multilingual-e5-small vectors (`public/semantic/<lang>.bin`, intfloat) | build-time PCA-128 int8 via Xenova onnx/model_quantized.onnx revision 761b726dd34fb83930e26aab4e9ac3899aa1fa78 | MIT — https://huggingface.co/intfloat/multilingual-e5-small | | n/a — vectors computed at build time; weights are not shipped (#415) |
| Jersey 10 font (self-hosted woff2 in public/fonts, not an npm package) | v5.3.0 files from @fontsource/jersey-10 | OFL-1.1 — https://openfontlicense.org | | n/a — font files, not a package; © 2023 The Soft Type Project Authors, https://github.com/scfried/soft-type-jersey (ADR 0052) |
| typescript | 6.0.3 | unknown | | not checked |
| vite | 8.3.8 | MIT | | GHSA-p4f5-76q4-ffq7 cleared in 8.3.8; optional-peer terser 5.51.3 clears GHSA-6jpm-p5cq-9q44 |
| vite-plugin-pwa | 1.3.0 | MIT | | no direct advisory; transitive glob/minimatch/semver/terser advisories cleared by glob 15.0.21, minimatch 11.0.33, semver 6.3.2, and terser 5.51.3 |
| wrangler | 4.166.0 | MIT OR Apache-2.0 | | none found; wrangler 4.166.0 and its miniflare 5.20261119.0-beta pin undici 7.30.2 / sharp 0.35.5 themselves, so the package.json overrides to undici 7.30.2 / sharp 0.35.5 now match the pins instead of lifting them; transitive semver 7.8.6 clears GHSA-rfgr-cjwv-66j6 |
| zustand | 5.0.15 | MIT | | none found |
