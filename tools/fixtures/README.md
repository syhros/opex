# Fixture media and mock TMDB

Synthetic test media for opex (see [ADR 0005](../../docs/adr/0005-testing-and-fixtures.md)). Nothing here is real media, and nothing generated is committed. `fixtures/media/` is gitignored.

## Fixture media

```sh
pnpm fixtures                                  # from the repo root (= pnpm --filter @opex/tools fixtures)
pnpm --filter @opex/tools fixtures --force     # rebuild every file
pnpm --filter @opex/tools fixtures --verify    # only run the ffprobe verification
pnpm --filter @opex/tools fixtures --jobs 2    # limit parallel ffmpeg jobs (default 2-4)
```

| Env | Default |
|---|---|
| `FIXTURES_DIR` | `<repo>/fixtures/media` |
| `FFMPEG_PATH` | `/usr/lib/jellyfin-ffmpeg/ffmpeg`, then `C:\Program Files\Jellyfin\Server\ffmpeg.exe`, then `ffmpeg` on `PATH` |
| `FFPROBE_PATH` | the `ffprobe` next to the chosen ffmpeg, else `ffprobe` on `PATH` |

The output is exactly the file list in [SPEC.md](SPEC.md): 21 media files and 5 sidecar subtitle files, about 315 MB. A full build takes about 75 s on an 8-core desktop. Most of that is the 4K HEVC encode.

The generator is **idempotent**. It skips files that already exist, writes to `*.partial.<ext>` and renames on success, and on startup it removes partial files left by an interrupted run. Jobs run in parallel, slowest first. Every ffmpeg call uses an argv array through `child_process.spawn`, never a shell string.

After generating, it **always verifies** every file with ffprobe and prints a table. The checks are container, duration, video codec/profile/pix_fmt/size, a keyframe every 2 s, HDR10 colour tags plus the mastering-display and MaxCLL SEI, each audio stream's codec, channel count, sample rate, language, title and default flag, each subtitle stream's codec, language, title and forced flag, cue counts, the number of PGS bitmaps decoded, and chapter titles and times. Any deviation from SPEC.md exits non-zero with a list of the problems.

### Layout of the code

| File | Purpose |
|---|---|
| `manifest.ts` | SPEC.md as data. Both the generator and the verifier read it, so they cannot drift apart. |
| `generate.ts` | CLI: builds the ffmpeg argv per fixture, runs the job pool, then verifies |
| `verify.ts` | ffprobe checks and the table |
| `pgs.ts` | HDMV PGS (`.sup`) writer |
| `truehd.ts` | lossless TrueHD 7.1 writer (see below) |
| `text.ts` | SRT / ASS / ffmetadata (chapters) writers |
| `ffmpeg.ts` | binary discovery, `spawn` wrapper, encoder listing |

### Rationale and the non-obvious bits

- **Video** is `testsrc2`, whose built-in frame counter acts as the running clock (`drawtext` needs fonts). It runs at 24 fps with a keyframe every 48 frames (`-g 48 -keyint_min 48`, plus `-sc_threshold 0` for x264 and `keyint/min-keyint/scenecut=0` for x265), so HLS segmenting and seeking tests get predictable 2 s GOPs.
- **HDR10** uses libx265 `-preset ultrafast`, `yuv420p10le`, Main 10, and `-x265-params hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400`, with the same tags set at container level. If libx265 is missing, it falls back to `hevc_nvenc` main10 (no SEI), and the verifier then skips the SEI check.
- **AV1** uses libsvtav1 preset 10, else `av1_nvenc`, else libaom.
- **Audio** comes from `aevalsrc` sine tones with a different frequency per channel (the LFE gets a low tone), so channel mapping bugs are audible. Each track of a file is shifted by two semitones.
- **TrueHD 7.1.** ffmpeg's `truehd` encoder tops out at 5.1(side), so `truehd.ts` writes the stream itself, structured like a Blu-ray track. It has three substreams carrying the 2ch, 5.1 and 7.1 presentations, a major sync and restart header every 16 access units, and an 8-sample raw block after each restart. After that it uses a fixed 2nd-order FIR predictor with raw residual bits. All checksums are included: the major-sync CRC, the restart-header CRC, the lossless check, substream parity/CRC and the AU check nibble. The unit tests decode it with ffmpeg **bit-exactly**, for all three presentations and also when starting mid-stream (after a seek). It then muxes as `-f truehd -c:a copy`. It is about 4 Mbit/s, roughly 31 MB for the 60 s track.
- **PGS.** ffmpeg has no PGS encoder, so `pgs.ts` writes the HDMV segments: `PG` magic, 90 kHz PTS, DTS = 0, then PCS 0x16, WDS 0x17, PDS 0x14, ODS 0x15 (HDMV RLE, fragmented above 64 KiB) and END 0x80. A built-in 5×7 pixel font is scaled ×8 into a 1-bit bitmap on a 1920×1080 canvas, bottom-centre. Each cue is an epoch-start display set showing "PGS n" at 0.5 s, 5.5 s, … for 4 s, followed by an empty "clear" display set. It is muxed with `-c:s copy`.
- **Chapters** come from an ffmetadata file passed as `-map_chapters N -map_metadata N`. `-map_metadata -1` would silently drop the chapter titles.
- **Subtitles.** Text cues use the same timing as PGS (every 5 s, 4 s long, "Line N"). Forced tracks have one cue every 20 s, and the SDH sidecar has `[BEEPING]` tags. ASS files alternate a plain style with a styled, italic "Sign" style.
- **MP4 + chapters**: ffmpeg writes the chapters as a QuickTime text track too, so ffprobe shows an extra `bin_data` data stream in `Big Buck Test (2008).mp4`, as it does for iTunes files.

### Gotcha for PGS burn-in

When burning in with `[0:v][1:s]overlay` from a separate `.sup` input, the ffmpeg CLI shifts **each input** so it starts at 0. The first cue (PTS 0.5 s) would then appear at 0 s. Use `-copyts` (or an embedded track) to keep subtitle timing. The PGS overlay test does this.

## Mock TMDB

```sh
pnpm --filter @opex/tools mock-tmdb            # PORT=3999 HOST=0.0.0.0 by default
TMDB_API_BASE=http://localhost:3999/3 TMDB_IMAGE_BASE=http://localhost:3999/t/p ...
```

This is a plain `node:http` server, fully deterministic. It uses the real TMDB v3 response shapes for `configuration`, `authentication`, `search/movie`, `search/tv`, `movie/:id`, `tv/:id` (plus `/credits`, `/images`, `/release_dates`, `/content_ratings` and `/external_ids` on both, as sub-paths or via `append_to_response`, including `season/N`), `tv/:id/season/:n[/episode/:e]`, `find/:id?external_source=imdb_id|tvdb_id`, `person/:id` (with `combined_credits`, `movie_credits`, `tv_credits`, `images` and `external_ids`), `genre/{movie,tv}/list`, plus `/t/p/:size/:file` images and `GET /__health`.

- **Auth**: any key (`?api_key=` or `Authorization: Bearer`) works except `invalid`. That key, or a missing one, returns 401 with TMDB's `status_code: 7` body.
- **Rate limits**: every `/3` response carries `X-RateLimit-Limit/Remaining/Reset`. Set `MOCK_TMDB_RATE_LIMIT=<n per 10 s>` to get real 429s with `Retry-After` and TMDB's `status_code: 25` body.
- **Search** is case-insensitive and ignores punctuation, accents and "the", and treats `&` as "and". Results are ranked by score (exact > prefix > all words > some words), then popularity. `year`/`primary_release_year`/`first_air_date_year` filter strictly, as on TMDB. Decoys: *Orbit* (1997, more popular than the 2022 fixture, so it comes first without a year), *Night Market* (2003), *Saltwater* (2009), *Tidewater* (1988), *Glass Harbor: Undertow*, *Big Buck Test Returns*, *Ember*, and TV *Harbour Lights* (1999), *Lost Signal* and *Signal*. "Untitled Home Video" and "clip01" return nothing.
- **Image language filtering behaves like TMDB**: appended `images` are filtered by `include_image_language`, else by `language` (default `en`). Null-language backdrops therefore only appear with `include_image_language=en,null`. A standalone `/images` call without either parameter returns everything.
- **Artwork** is generated with sharp from seeded SVG (gradient sky, sun and glow, one of five geometric styles, vignette, no text). Sizes: posters 500×750, backdrops 1280×720, stills 640×360, profiles 300×450, and logos are 800×240 transparent PNG "wordmarks". `wNNN`/`hNNN`/`original` sizes are resized on demand and cached in memory. Unknown files or sizes return 404.
- `configuration.images.base_url` points back at the mock using the request `Host` header. Override it with `MOCK_TMDB_PUBLIC_URL` when the server is reached under another name, for example from another container.

### Docker / Linux

The mock needs only Node 22 and the `@opex/tools` deps. sharp ships prebuilt linux-x64/arm64 binaries, and no fonts are required. In Compose:

```yaml
mock-tmdb:
  image: node:22-slim
  working_dir: /repo
  volumes: [".:/repo", "/repo/node_modules", "/repo/tools/node_modules"] # don't reuse host (win32) native modules
  command: ["sh", "-c", "corepack enable && pnpm install --frozen-lockfile --filter @opex/tools && pnpm --filter @opex/tools mock-tmdb"]
  environment: { PORT: "3999", MOCK_TMDB_PUBLIC_URL: "http://mock-tmdb:3999" }
  healthcheck: { test: ["CMD", "node", "-e", "fetch('http://localhost:3999/__health').then(r=>process.exit(r.ok?0:1))"] }
```

Set `TMDB_API_BASE=http://mock-tmdb:3999/3` and `TMDB_IMAGE_BASE=http://mock-tmdb:3999/t/p` on the opex server. Fixtures on Linux are generated by the same command with `/usr/lib/jellyfin-ffmpeg/ffmpeg`, which is found automatically.
