# ADR 0004: React 19 PWA with TanStack Router/Query, Tailwind v4 tokens

**Status:** accepted

## Decision
- **React 19 + Vite 6.** Code-based TanStack Router routes with `lazyRouteComponent` give route-level code splitting without a codegen step. TanStack Query handles server state, and SSE events invalidate or patch queries.
- **Tailwind v4.** Design tokens live once, as CSS variables in `src/styles/tokens.css`, and are exposed to Tailwind through `@theme`. Dark is the default, light is opt-in, and the accent is configurable at runtime.
- **Radix primitives** for dialogs, sheets, menus, tabs, sliders, switches and toasts. **dnd-kit** handles touch-friendly reordering with a grab handle. **motion** is used sparingly, and `prefers-reduced-motion` turns it off.
- **Playback**: native HLS when `video.canPlayType('application/vnd.apple.mpegurl')` (Safari/iOS), else **hls.js** (dynamically imported, so it isn't in the main bundle). Capabilities are probed with `MediaSource.isTypeSupported`/`canPlayType`. The UA-matched iOS profile is used only as a hint, never instead of probing.
- **PWA**: vite-plugin-pwa (Workbox `generateSW`). It precaches the app shell, uses network-first for the API, cache-first for `/img`, and never caches `/api/stream`. The manifest uses `display: standalone`, and `viewport-fit=cover` with `env(safe-area-inset-*)` padding.
- **Typography**: Inter Variable, self-hosted via @fontsource. There are no third-party requests, so it works on a tailnet with no internet.

## Consequences
- The dynamic hls.js import keeps first paint small on iPhone, which never loads it.
