import { execSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { resolveBuildSha } from './src/deploy/build-sha.js'
import { socialImageOrigin } from './src/deploy/harden.js'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

// Staging/prod bake via GITHUB_SHA (GHA); branch previews via CF_PAGES_COMMIT_SHA.
const buildSha = resolveBuildSha(process.env, () =>
  execSync('git rev-parse --short=7 HEAD', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
)

export default defineConfig({
  define: {
    __HIATO_BUILD_SHA__: JSON.stringify(buildSha),
    // Baked at build time from the WEB_ANALYTICS_TOKEN Actions variable (ADR 0047).
    // Empty/unset keeps the beacon off on every environment.
    __HIATO_WEB_ANALYTICS_TOKEN__: JSON.stringify(process.env.WEB_ANALYTICS_TOKEN ?? ''),
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'hiato-social-origin',
      transformIndexHtml(html) {
        const origin = socialImageOrigin({
          pagesUrl: process.env.CF_PAGES_URL,
          branch: process.env.CF_PAGES_BRANCH,
        })
        return html.replaceAll('%HIATO_ORIGIN%', origin)
      },
    },
    VitePWA({
      registerType: 'prompt',
      // Precache favicon, brand SVG, self-hosted fonts, and PNG icons
      includeAssets: [
        'favicon.svg',
        'favicon.ico',
        'favicon-32.png',
        'hiato.svg',
        'brand/*',
        'fonts/*.woff2',
        'fonts/LICENSE.txt',
        'fonts/Jersey10-OFL.txt',
        'icons/*',
        // Packs are NOT precached at install (ADR 0006) — selected language
        // is cached at runtime; other langs fetch on demand.
      ],
      manifest: {
        name: 'Hiato',
        short_name: 'Hiato',
        description: 'Mobile-first offline language word-guess PWA',
        theme_color: '#f7f6f3',
        background_color: '#f7f6f3',
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-192-maskable.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: 'icons/icon-512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // Include woff2 so offline shell does not depend on CDN fonts
        // JSON packs are runtime-cached (ADR 0006), not precached.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,webmanifest,txt}'],
        // Crawlers fetch this; the installed PWA does not need it offline.
        globIgnores: ['**/node_modules/**/*', 'sw.js', 'workbox-*.js', '**/og-banner.png', '**/jersey-10-subset.txt'],
        navigateFallback: 'index.html',
        // NavigationRoute would otherwise serve index.html for /og-banner.png
        // (and other static files) when the tab is a document navigation.
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/packs\//,
          /^\/og-banner\.png/,
          /\/[^/?]+\.[^/]+$/,
        ],
        runtimeCaching: [
          {
            // Literal must match PACK_ASSET_PATH_RE / PACK_CEFR_LEVELS (Workbox serializes this fn).
            urlPattern: ({ url }) =>
              /\/packs\/(en|de|es|pt|fr|it)\/(a1|a2|b1|b2|c1|c2)\.json$/.test(
                url.pathname,
              ),
            // NetworkFirst so load.ts version checks see fresh packs under SW.
            // Cache fallback if offline or the network exceeds ~3s.
            handler: 'NetworkFirst',
            options: {
              cacheName: 'hiato-packs', // keep in sync with PACK_SW_CACHE
              networkTimeoutSeconds: 3,
              expiration: {
                // Six langs exist. maxEntries stays 30: one selected language
                // is 6 packs (ADR 0006). Do not raise this to cache every lang.
                maxEntries: 30,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              plugins: [
                {
                  cacheWillUpdate: async ({ response }) => {
                    if (!response || response.status !== 200) return null
                    const ct = response.headers.get('content-type') ?? ''
                    if (!ct.includes('application/json')) return null
                    return response
                  },
                  // Offline with no cached copy, NetworkFirst throws 'no-response', which
                  // surfaces as an uncaught rejection in the SW (#193). Answer 503 instead;
                  // load.ts and cache.add already treat a non-ok pack response as a miss.
                  handlerDidError: async () =>
                    new Response(null, { status: 503, statusText: 'pack offline' }),
                },
              ],
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(rootDir, './src'),
    },
  },
  server: {
    // Default to localhost. Set HIATO_DEV_HOST=0.0.0.0 to expose on all
    // interfaces (e.g. mobile testing on a local network). (#440)
    host: process.env.HIATO_DEV_HOST ?? 'localhost',
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: process.env.HIATO_DEV_HOST ?? 'localhost',
    port: 5173,
    strictPort: true,
  },
})
