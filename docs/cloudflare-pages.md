# Cloudflare Pages — Bun ceremony

Do **not** rely on Cloudflare’s `bun.lock` autodetection. Pin Bun explicitly.

## Build settings

| Setting | Value |
|--------|--------|
| Build command | `bun install --frozen-lockfile && bun run packs:check && bun run build` |
| Build output directory | `dist` |
| Root directory | `/` (repo root) |

The build command lives in the Cloudflare Pages dashboard (it is not applied by merging this file). Edit **Production and Preview** on merge so both environments run `packs:check`. GitHub CI `build-test` also runs `packs:check`; a Pages-only rebuild would not. Do **not** run `scripts/expand-packs.ts` or call Mistral AI on Pages.

## What publishes a push to `main`

A push to `main` runs the `CI` workflow. When that run succeeds for a push to `main` of this repository, Deploy starts (`workflow_run`, ADR 0042). Deploy checks out `github.event.workflow_run.head_sha` (the commit CI tested), builds once with `HIATO_BUILD_SHA` set to that sha, and uploads `dist` plus `functions/_generated` with a sha256. It does not run `bun test`. Staging downloads that artifact, checks the digest against the build output and the `.sha256` file, restores `functions/_generated` into the checkout, and runs `pages deploy dist --branch staging --commit-hash <sha>` only while that sha is still the tip of `origin/main` (checked again after install). Promote is the `production` job in that same workflow. It uploads the same artifact to Pages branch `main` only after `appelgriebsch` approves that run. It does not rebuild. Reject does not upload. If `main` has moved, that job fails before Wrangler and Production stays unchanged. The dashboard build is not what publishes that push. Automatic production branch deployments stay off. Preview builds for other branches stay as they are. Rollback stays `hiato-production`.

Wrangler is the lockfile devDependency (`bun install --frozen-lockfile --ignore-scripts`) and runs as `node node_modules/wrangler/bin/wrangler.js`. Do not run `bunx wrangler`; it rewrites `package.json` and `bun.lock`.

`CLOUDFLARE_API_TOKEN` (Cloudflare Pages Edit / Pages Write **plus Workers Scripts Edit** — the TTS budget Worker deploy in ADR 0072 requires Worker deployment permissions) and `CLOUDFLARE_ACCOUNT_ID` are GitHub environment secrets on `staging` and `production`. They are not repository secrets. The deploy steps are the only steps that receive them.

## Environment variables

Set on **Production** and **Preview**:

| Name | Value |
|------|--------|
| `BUN_VERSION` | `1.4.4` |
| `SKIP_DEPENDENCY_INSTALL` | `true` |

`SKIP_DEPENDENCY_INSTALL=true` skips CF’s default install so the build command owns `bun install --frozen-lockfile`.

`packs:check` is the Hunspell / name / synonym / same-language-gloss gate (ADR 0030). The command lives in the Cloudflare Pages dashboard — edit **Production and Preview** on merge so a main deploy cannot publish packs that skipped GitHub `build-test`. Do **not** run `scripts/expand-packs.ts` or call Mistral AI on Pages.

Cloudflare Pages injects `CI=true` into every build ([build configuration docs](https://developers.cloudflare.com/pages/configuration/build-configuration/#environment-variables)), so `packs:check` there fails closed on a Hunspell verdict cache miss and never loads dictionaries, the same as GitHub CI.

Build-time Actions variables (not Pages dashboard vars): `WEB_ANALYTICS_TOKEN` is baked into the bundle by the Vite `define` in `vite.config.ts` (ADR 0047). Set it as a repository Actions variable; unset/empty keeps the cookieless Web Analytics beacon off on every environment. The token is public by design, so a variable (not a secret) is enough.

Learner pack JSON is revalidated (`Cache-Control: public, max-age=0, must-revalidate` on `/packs/*` in `public/_headers`).

## Lockfile

- Commit a single **`bun.lock`** (text format).
- Do **not** commit `package-lock.json` or `pnpm-lock.yaml`.
- Pin via `packageManager` in `package.json` and `.tool-versions`.

## Headers

`public/_headers` ships with the build. Tests in `src/deploy/harden.test.ts` lock the rules.

Cache:

- no-cache for `/`, `/index.html`, `sw.js`, `workbox-*.js`, `manifest.webmanifest`
- `public, max-age=0, must-revalidate` for `/packs/*`
- immutable long-cache for `/assets/*`

Security on `/*` (more specific cache rules still win for `Cache-Control`):

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-Frame-Options: DENY`
- `Permissions-Policy` with camera, microphone, geolocation, and payment disabled
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `Content-Security-Policy` locked to `'self'` plus the two Web Analytics hosts: `script-src https://static.cloudflareinsights.com` and `connect-src https://cloudflareinsights.com` (ADR 0047; the beacon is only injected on Production, so staging loads nothing cross-origin). Same-origin scripts, styles, fonts, workers; `frame-ancestors 'none'`; no `unsafe-inline` or `unsafe-eval`

## Bindings

`wrangler.toml` is the Pages Functions binding source (ADR 0021). Top-level `[vars]` are production. `[env.preview.vars]` must override them. Pages only has Production and Preview environments; the preview env's `HIATO_STAGE` value is `staging`.

| Binding | Production | Preview |
| --- | --- | --- |
| `HIATO_STAGE` | `production` | `staging` |

Those two values are not equal. Deploy runs `node node_modules/wrangler/bin/wrangler.js`. Do not run `bunx wrangler` inside this checkout; it rewrites `package.json` and `bun.lock`.

## Health

`functions/api/health.ts` → `GET /api/health`

- `200 {"ok":true,"stage":"production"|"staging","sha":"<40-char sha>"}` when `HIATO_STAGE` is that environment's binding. The sha is `HIATO_BUILD_SHA`, then `CF_PAGES_COMMIT_SHA`, then `GITHUB_SHA`, then git, else `"dev"`.
- `503 {"ok":false}` when the binding is missing or any other value. The body has no `sha`.

## Rollback (`hiato-production`)

Name: `hiato-production`. Project: `hiato`. This is the native Pages rollback. Do not redeploy an old artifact from GitHub.

Cloudflare Pages rolls production back only to an earlier successful production deployment. Preview deployments are not valid rollback targets. The target is the newest successful production deployment older than the one currently serving (`selectRollbackTarget` in `src/deploy/harden.ts`). A newer production deployment is not a target. If no deployment is marked current, there is no target. Pick that deployment in the list, and read its commit sha before you roll back.

Dashboard: Pages project `hiato` → Deployments → previous successful production deployment → **Rollback to this deployment**.

API: `POST /accounts/{account_id}/pages/projects/hiato/deployments/{deployment_id}/rollback` with that deployment id. The caller needs the account id and a token with Cloudflare Pages Write (Pages Edit), the same permission as the `staging` and `production` environment secrets. The token does not need account-wide admin.

After rollback, `GET /api/health` must be `{"ok":true,"stage":"production","sha":"<sha of the deployment you selected>"}`. Check the deployment URL first. A custom domain can lag; a lagging alias is not a failed rollback.

## Pack URLs

`functions/packs/[[path]].ts` is the **only** Pages guarantee that a missing `/packs/*` URL is **404** (not HTML). Cloudflare documents 404 rewrites in `_redirects` as unsupported; Functions skip `_redirects`, and the SPA rule `/* /index.html 200` would otherwise poison `hiato-packs`.

Do not exclude `/packs/*` from Functions. Existing `/packs/{lang}/{cefr}.json` files are still static assets when present. The Workbox runtime cache also refuses non-JSON 200s (`cacheWillUpdate`).

Assert on preview: `/packs/en/a1.json` → 200 JSON; a missing pack → 404 non-HTML.

## Functions vs SPA (`public/_routes.json` + no `404.html`)

Two layers must both be correct for cold client-route opens (`/share`, `/play`, …):

1. **`public/_routes.json`** — Pages Functions **skip** `_redirects`. With a `functions/` directory, the platform defaults to invoking Functions for unmatched paths; those requests then miss the SPA `/* /index.html 200` rewrite. Limit include to Function routes only:

```json
{
  "version": 1,
  "include": ["/api/*", "/packs/*"],
  "exclude": []
}
```

Do **not** use `"include": ["/*"]`. Client routes (`/`, `/play`, `/share`, `/language`, `/about`) must stay on the static asset path so `_redirects` can serve the SPA shell.

2. **No top-level `404.html`** — Cloudflare Pages Serving Pages: if a top-level `404.html` exists in the build output, Pages serves that file with **404** for unmatched paths and does **not** apply the SPA `_redirects` rewrite. **Do not** ship `public/404.html` (and the build must not emit `dist/404.html`). Pack missing-URL **404** responses are **Function-only** via `functions/packs/[[path]].ts` (plain text / non-HTML) — never a static HTML 404 page.

## Stable share URLs (`/share?p=…`) — offline smoke (ADR 0036 / #110)

Client-only share deep links use the existing SPA shell. **No CSP change** and **no SW rewrite** beyond confirming the denylist does not block `/share`.

Smoke checklist (preview or local `vite preview` + installed PWA):

1. `public/_routes.json` includes **only** `/api/*` and `/packs/*` (so `/share` is not a Functions request).
2. **No** `public/404.html` (and no `dist/404.html` after build) — a top-level `404.html` disables SPA fallback.
3. `public/_redirects` has `/* /index.html 200` — cold `/share?p=…` returns the app shell (**200** HTML), not a Pages “Not Found” HTML body.
4. VitePWA `workbox.navigateFallback` is `index.html`; `navigateFallbackDenylist` lists `/api/`, `/packs/`, `og-banner.png`, and extensioned static files only. **Do not denylist `/share`.**
5. Installed PWA: open `/share?p=<valid-token>` offline after a prior visit — Share card hydrates; corrupt `p=` soft-fails to “This share link can’t be opened.” (bare `/share` still says “Nothing to share yet.”)
6. Confirm `/share` is **not** treated as invite-to-play and does **not** force the Language wall.

Unit coverage: `src/lib/share-url.test.ts` (“SUR-sw-pages”).
