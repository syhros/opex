# syntax=docker/dockerfile:1.7
# ── Build stage: full workspace, builds web + server ─────────────────────────
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
# Build tools for native modules (better-sqlite3) when no prebuilt binary can be downloaded.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/desktop/package.json apps/desktop/
COPY packages/shared/package.json packages/shared/
COPY tools/package.json tools/
COPY e2e/package.json e2e/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter '!@opex/e2e' --filter '!@opex/desktop'
COPY . .
RUN pnpm --filter @opex/web build && pnpm --filter @opex/server build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @opex/server deploy --prod /out

# ── Tools stage (mock TMDB for e2e) ─────────────────────────────────────────
FROM build AS tools
WORKDIR /app
EXPOSE 3999
CMD ["pnpm", "--filter", "@opex/tools", "mock-tmdb"]

# ── Runtime: node + jellyfin-ffmpeg (NVENC/NVDEC, tonemap_cuda, tonemapx) ───
FROM node:22-bookworm-slim AS runtime
ARG OPEX_VERSION=dev
LABEL org.opencontainers.image.title="opex" \
      org.opencontainers.image.description="Home film and TV streaming server" \
      org.opencontainers.image.source="https://github.com/syhros/opex" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${OPEX_VERSION}"
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg tini \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/jellyfin.gpg] https://repo.jellyfin.org/debian bookworm main" > /etc/apt/sources.list.d/jellyfin.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends jellyfin-ffmpeg8 \
 && apt-get purge -y gnupg && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    OPEX_HOST=docker \
    PORT=6739 \
    DATA_DIR=/data \
    CACHE_DIR=/cache \
    MEDIA_ROOTS=/media \
    SHARE_HOST=0.0.0.0 \
    WEB_DIST=/app/web \
    MIGRATIONS_DIR=/app/server/drizzle \
    FFMPEG_PATH=/usr/lib/jellyfin-ffmpeg/ffmpeg \
    FFPROBE_PATH=/usr/lib/jellyfin-ffmpeg/ffprobe \
    NVIDIA_VISIBLE_DEVICES=all \
    NVIDIA_DRIVER_CAPABILITIES=compute,video,utility

WORKDIR /app/server
COPY --from=build /out /app/server
COPY --from=build /app/apps/server/drizzle /app/server/drizzle
COPY --from=build /app/apps/web/dist /app/web
RUN mkdir -p /data /cache /media && chown -R node:node /data /cache /app

# The node user needs the video group for /dev/dri (VA-API) on some hosts; NVIDIA works via the runtime.
USER node
EXPOSE 6739 6740
VOLUME ["/data", "/cache"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD curl -fsS http://127.0.0.1:6739/api/health || exit 1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
