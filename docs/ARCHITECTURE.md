# opex architecture

opex is a self-hosted film and TV streaming server: a Node server that scans your folders, matches titles with TMDB and streams to a web app (PWA) on phones and desktops, with direct play, remux or GPU/CPU transcoding as each device needs. This document describes how it fits together.

## 1. Architecture

```
┌──────────────────────────── Docker host (Linux / WSL2) ────────────────────────────┐
│                                                                                    │
│  opex container (node:22-bookworm-slim + jellyfin-ffmpeg7, NVIDIA runtime)         │
│  ┌──────────────────────────────────────────────────────────────────────────────┐  │
│  │ Fastify (apps/server)                                                        │  │
│  │  ├─ /api/*        REST + zod validation, cookie sessions                     │  │
│  │  ├─ /api/events   SSE (progress, watch state, scans, jobs)                   │  │
│  │  ├─ /api/stream/* HLS master / media playlists, fMP4 segments, WebVTT        │  │
│  │  ├─ /api/direct/* range-request direct play                                  │  │
│  │  ├─ /img/*        sharp-resized artwork (webp/avif, cached on disk)          │  │
│  │  └─ /*            built PWA (apps/web/dist) + SPA fallback                   │  │
│  │                                                                              │  │
│  │ Job queue (SQLite-backed, in-process): scan, probe, match, artwork, trickplay│  │
│  │ Playback: decision engine (pure, packages/shared) → ffmpeg builder (typed)   │  │
│  │           → transcoder (spawn) → fMP4 splitter → segment store (/cache)      │  │
│  │ Library watcher (chokidar, polling fallback) + nightly scheduled scan        │  │
│  └──────────────────────────────────────────────────────────────────────────────┘  │
│   volumes: /data (SQLite WAL, artwork, subtitles, trickplay; named volume)         │
│            /cache (transcode segments; named volume)                               │
│            /media/* (library folders, read-only bind mounts)                       │
│   port:    127.0.0.1:6739 → container 6739 (loopback only)                          │
└──────────────────────────────┬─────────────────────────────────────────────────────┘
                               │ tailscale serve --bg 6739  (HTTPS, tailnet only)
                               ▼
          https://opex.<tailnet>.ts.net  ← iPhone PWA (Safari, native HLS) / desktop (hls.js)
```

**Monorepo (pnpm workspaces, TypeScript everywhere)**

| Package | Purpose |
|---|---|
| `packages/shared` | API types and zod schemas, client capability profiles, the **pure playback decision engine**, quality ladder, filename-free domain helpers |
| `apps/server` | Fastify API, Drizzle/SQLite, scanner, ffprobe, TMDB client, artwork, job queue, playback/transcoding, SSE |
| `apps/web` | React 19 + Vite PWA: TanStack Router/Query, Tailwind v4 tokens, Radix, dnd-kit, hls.js |
| `tools` | Fixture media generator (ffmpeg `testsrc2`/`sine` + a hand-written PGS encoder) and a mock TMDB server for deterministic tests |
| `e2e` | Playwright suites (Chromium desktop + WebKit/iPhone 15), screenshot capture, Lighthouse runner |

**Key flows**

- *Scan*: walk the library roots → parse the path (Plex/Jellyfin conventions, scene names, `{tmdb-}`/`[imdbid-]` hints) → upsert `media_files` (mtime+size short-circuit) → enqueue `probe` (ffprobe → streams, chapters, keyframe index) → enqueue `match` (TMDB) → enqueue `artwork` (download, blurhash) → optional `trickplay`.
- *Play*: client sends its capability profile + quality → `POST /api/playback/sessions` → decision engine → `direct` (range URL + VTT tracks) or `hls` (master playlist with an fMP4 video rendition + WebVTT subtitle renditions). The response carries the human-readable reasons.
- *Watch state*: the client reports progress every 10s and on pause/seek/close. The server persists it and broadcasts `progress` over SSE to the user's other devices, which update Continue Watching via TanStack Query cache invalidation.

## 2. Data model (SQLite, WAL, Drizzle)

Every user-specific table carries `user_id` from day one.

| Table | Key columns |
|---|---|
| `users` | id, username (unique), password_hash (argon2id), is_admin, created_at |
| `auth_sessions` | id (sha256 of token), user_id, created_at, last_seen_at, expires_at, user_agent |
| `settings` | key (PK), value (JSON) for server settings, setup state and the TMDB key |
| `libraries` | id, name, type (`movies`/`shows`), paths (JSON array), created_at, last_scanned_at |
| `items` | id, library_id, kind (`movie`/`show`/`season`/`episode`), parent_id, show_id, season_number, episode_number, episode_end, title, sort_title, original_title, year, overview, tagline, release_date, runtime_min, rating, certification, genres (JSON), studios (JSON), tmdb_id, imdb_id, poster_id, backdrop_id, logo_id, still_id, match_state (`matched`/`unmatched`/`locked`/`pending`), match_confidence, folder_key, added_at, updated_at |
| `media_files` | id, item_id, library_id, path (unique), size, mtime, container, duration, bitrate, chapters (JSON), keyframes (JSON, compact), probe_state, probe_error, trickplay (JSON), missing_since, added_at |
| `media_streams` | id, file_id, idx, type (`video`/`audio`/`subtitle`), codec, codec_tag, profile, level, bit_depth, width, height, fps, hdr (`sdr`/`hdr10`/`hdr10plus`/`hlg`/`dv`), channels, channel_layout, language, title, is_default, is_forced, is_sdh, external_path (sidecar), bitrate |
| `people` | id, tmdb_id, name, profile_image_id, biography, birthday, place_of_birth, known_for |
| `item_people` | item_id, person_id, kind (`cast`/`crew`), character, job, ord |
| `images` | id, item_id/person_id, type (`poster`/`backdrop`/`logo`/`still`/`profile`), source_path (TMDB), local_path, width, height, blurhash, language |
| `user_item_state` | user_id, item_id, position_s, duration_s, watched, watched_at, play_count, last_played_at, hidden_from_continue, updated_at |
| `watchlist` | user_id, item_id, added_at |
| `playlists` | id, user_id, name, description, cover_image_id, resume_entry_id, resume_episode_id, created_at, updated_at |
| `playlist_entries` | id, playlist_id, item_id, position (REAL, fractional for cheap reorders), collapsed, added_at |
| `user_prefs` | user_id, prefs (JSON: audio/subtitle language, subtitle mode, quality, autoplay, subtitle style, theme, accent) |
| `search_history` | user_id, query, searched_at |
| `jobs` | id, type, payload (JSON), status, priority, attempts, run_after, progress, error, created_at, started_at, finished_at |
| `search_fts` | FTS5 (trigram tokenizer) over title / original title / people / genres for kinds movie, show, episode, person |

Watch history survives a file upgrade: user state hangs off `items` (keyed by TMDB id + season/episode), not off files. A replaced file attaches to the existing item. A missing file is only flagged (`missing_since`) and is pruned after a grace period if nothing replaced it.

## 3. API outline (all JSON under `/api`, cookie auth)

- **Setup/auth**: `GET /setup/status`, `POST /setup/admin`, `POST /setup/tmdb`, `POST /setup/libraries`, `POST /setup/transcoding`, `POST /setup/complete`, `POST /auth/login` (rate-limited), `POST /auth/logout`, `GET /auth/me`. Optionally, Tailscale identity headers can be trusted.
- **Libraries**: `GET/POST /libraries`, `PATCH/DELETE /libraries/:id`, `POST /libraries/:id/scan {mode: full|incremental}`, `GET /fs/browse?path=` (admin folder picker, limited to `MEDIA_ROOTS`).
- **Browse**: `GET /home`, `GET /libraries/:id/items?sort&order&genre&decade&watched&resolution&hdr&channels&letter&cursor&limit`, `GET /items/:id`, `GET /items/:id/seasons`, `GET /items/:id/episodes?season=`, `GET /people/:id`, `GET /search?q&type`, `GET/POST/DELETE /search/recent`.
- **State**: `POST /progress`, `POST /items/:id/watched {watched}` (recurses into a show or season), `GET /continue`, `DELETE /continue/:itemId`, `GET /items/:id/next` (Up Next).
- **Watchlist**: `GET /watchlist?filter&sort`, `PUT/DELETE /watchlist/:itemId`.
- **Playlists**: `GET/POST /playlists`, `GET/PATCH/DELETE /playlists/:id`, `POST /playlists/:id/entries`, `POST /playlists/:id/entries/reorder`, `POST /playlists/:id/entries/remove`, `PATCH /playlists/:id/entries/:entryId {collapsed}`, `GET /playlists/:id/queue`, `POST /playlists/:id/cover`, `PUT /playlists/:id/resume`.
- **Metadata (admin)**: `GET /items/:id/match/search?q&year`, `POST /items/:id/match {tmdbId, lock}`, `POST /items/:id/refresh`, `POST /libraries/:id/refresh`, `PATCH /items/:id`, `GET /items/:id/artwork?type`, `PUT /items/:id/artwork`, `GET /admin/attention`.
- **Playback**: `POST /playback/sessions`, `GET /playback/sessions/:id`, `DELETE /playback/sessions/:id`, `POST /playback/sessions/:id/ping`, `GET /playback/bandwidth` (throughput probe), `GET /stream/:sid/master.m3u8`, `/stream/:sid/video.m3u8`, `/stream/:sid/init.mp4`, `/stream/:sid/seg/:n.m4s`, `/stream/:sid/subs/:track.m3u8`, `/stream/:sid/subs/:track.vtt`, `GET /direct/:fileId` (range), `GET /subtitles/:streamId.vtt`, `GET /files/:id/trickplay` (+ sprite images).
- **Admin**: `GET /admin/dashboard`, `GET /admin/streams`, `DELETE /admin/streams/:sid`, `GET /admin/jobs`, `GET /admin/logs`, `GET/PUT /settings`, `GET /admin/hw` (detect), `POST /admin/hw/benchmark`, `GET /admin/backup`.
- **Prefs**: `GET/PUT /me/prefs`.
- **Events**: `GET /events` (SSE, per-user channel, 25s heartbeat).

## 4. Playback decision engine

`decidePlayback(file, profile, request) → Decision` is a pure function in `packages/shared/src/playback/`. Inputs are the probed streams, the client capability profile and the request (quality, audio track, subtitle, hardware availability). The output is:

```ts
{ mode: 'direct' | 'remux' | 'transcode',
  reasons: Reason[],                 // machine code + human text, e.g. audio_codec "TrueHD isn't supported by this device"
  video: { action: 'copy'|'transcode', codec, width, height, bitrate, toneMap, hdrOut, fps },
  audio: { action: 'copy'|'transcode', codec, channels, bitrate, streamIndex } | null,
  subtitle: { delivery: 'none'|'hls'|'sidecar'|'burn', streamId, codec } ,
  container: 'source' | 'fmp4-hls',
  targetBitrate }
```

Decision order:

1. **Resolve quality**: Original / 20 / 12 / 8 / 4 / 2 / 1 Mbps (Auto is resolved on the client from measured throughput before the request). Each step maps to a maximum height: 20/12/8 Mbps → 1080p (2160p when HEVC is out), 4 → 720p, 2 → 480p, 1 → 360p.
2. **Subtitle**: an image codec (PGS/VobSub/DVB) means `burn`, which forces a transcode. Text on an HLS path goes into an HLS WebVTT rendition. Text on direct play becomes a sidecar `<track>`. **The iOS profile never direct-plays with subtitles on**, because native fullscreen only shows HLS renditions, so it uses remux instead.
3. **Video compatible?** The codec must be in the profile (H.264 8-bit; HEVC needs `hevc` support and an `hvc1` tag for MP4 direct play; AV1 needs `av1`; VP9 is MSE-only). Width/height must be within the profile and the step's cap. The bitrate must be ≤ the quality cap. HDR sources (HDR10/HLG/DV) need `profile.hdr` *and* an HDR-capable codec path, or they get tone-mapped. DV profile 5 (no HDR10 fallback layer) always needs a transcode on non-DV clients.
4. **Audio compatible?** The chosen track's codec must be in the profile and its channels ≤ `maxAudioChannels`. TrueHD, DTS, DTS-HD and PCM → AAC stereo, or E-AC3 5.1 when the client supports E-AC3 and the source is multichannel.
5. **Container**: direct play needs a container the client plays natively (Safari: mp4/m4v/mov; Chrome/Firefox: mp4/webm), plus compatible video, audio and no burn-in. Otherwise remux to fMP4 HLS if the video is compatible and a keyframe index exists (an MKV Cues / MP4 `stss` parse, with an ffprobe fallback). Otherwise transcode.
6. **Transcode target**: H.264 by default, and HEVC when the client supports it and the target is above 1080p. Encoder `h264_nvenc`/`hevc_nvenc` when the hardware probe passed, else `libx264`/`libx265`. Decode with `-hwaccel cuda` when NVDEC supports the source codec. Tone mapping uses `tonemap_cuda` on GPU and `tonemapx` on CPU.

**HLS pipeline**: one ffmpeg process writes fragmented MP4 to stdout (`frag_keyframe+empty_moov+delay_moov+default_base_moof`). A streaming MP4 box parser splits fragments into HLS segments at the *planned* boundaries. For transcode, the plan is fixed 4s segments with keyframes forced on those boundaries. For remux, segments are grouped from the source keyframe index. Because the server, not the HLS muxer, owns the cut points, the playlist is exact (VOD, full duration known up front), so Safari's native player gets accurate `EXTINF`s. Seeking outside the generated window restarts ffmpeg at the segment's start time with `-ss` + `-copyts`. Sessions are killed on `DELETE`, after 60s with no segment requests (ffmpeg only, restarted on demand) and after 30 min idle (whole session plus the segment cache). A configurable cap limits concurrent transcodes (GeForce NVENC session cap). If the GPU command fails before its first segment, it is rebuilt for CPU and the reason is recorded.
