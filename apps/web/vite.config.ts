import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// Node global (this file runs in Node; @types/node isn't part of the web tsconfig).
declare const process: { env: Record<string, string | undefined> };
/** Dev/preview proxy target for /api and /img (override with OPEX_API_TARGET). */
const API_TARGET = process.env.OPEX_API_TARGET ?? 'http://localhost:6739';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      // Registered lazily from src/lib/sw.ts so workbox-window stays out of the entry chunk.
      injectRegister: null,
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'fonts/*.woff2'],
      manifest: {
        id: '/',
        name: 'opex',
        short_name: 'opex',
        description: 'Your private film and TV library, streamed from home.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#0a0a0b',
        theme_color: '#0a0a0b',
        categories: ['entertainment'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        // Pages always come from the server, so they carry its current headers (a new CSP, say)
        // and the signed-in Home shell. The precached index.html only stands in when offline.
        navigateFallback: null,
        // Plays saved films from the phone's storage (public/offline-sw.js).
        importScripts: ['/offline-sw.js'],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
        // hls.js is only needed by desktop browsers; the styled-subtitle renderer (JASSUB + libass
        // WASM workers) only when an ASS track plays. Keep both out of the precache.
        globIgnores: ['**/hls-*.js', '**/jassub*.js', '**/worker-*.js', '**/default-*.woff2'],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) =>
              request.mode === 'navigate' && !/^\/(api|img)(\/|$)/.test(url.pathname),
            handler: 'NetworkOnly',
            options: { precacheFallback: { fallbackURL: 'index.html' } },
          },
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/img/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'opex-img',
              expiration: { maxEntries: 500, maxAgeSeconds: 30 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            urlPattern: ({ url, request }) =>
              request.method === 'GET' &&
              url.pathname.startsWith('/api/') &&
              // remote: a friend's server's answers, which only the signed-in account may see.
              !/^\/api\/(stream|events|direct|playback|auth|offline|admin\/backup|remote)(\/|$)/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              // Cleared on sign-in and sign-out (src/lib/userCache.ts): keyed by URL, not account.
              cacheName: 'opex-api',
              networkTimeoutSeconds: 5,
              expiration: { maxEntries: 300, maxAgeSeconds: 7 * 24 * 60 * 60 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: ({ url }) => url.pathname.includes('/hls-') && url.pathname.endsWith('.js'),
            handler: 'CacheFirst',
            options: { cacheName: 'opex-hls', expiration: { maxEntries: 4 } },
          },
        ],
      },
    }),
  ],
  // JASSUB starts a module worker that imports other chunks.
  worker: { format: 'es' },
  resolve: {
    // Root-relative alias: Vite resolves "/src/…" against the project root (mirrors tsconfig "@/*").
    alias: {
      '@': '/src',
      // JASSUB imports a GPL-3.0 requestVideoFrameCallback polyfill for its side effect; our own
      // MIT shim does the same job, so the MIT-licensed bundle carries no GPL code.
      'rvfc-polyfill': '/src/lib/rvfc-shim.ts',
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: false },
      '/img': { target: API_TARGET, changeOrigin: false },
    },
  },
  preview: {
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: false },
      '/img': { target: API_TARGET, changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    cssCodeSplit: true,
    // No manualChunks: hls.js and dnd-kit are only reached through dynamic imports, so Rollup
    // already splits them. Forcing named chunks dragged shared helpers (and a modulepreload of
    // the whole dnd chunk) into the entry.
  },
});
