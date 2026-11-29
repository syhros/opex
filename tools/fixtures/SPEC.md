# Fixture media set (generated, never committed)

Output root: `<repo>/fixtures/media` (override with `FIXTURES_DIR`). The generator is idempotent (it skips files that exist unless `--force`).
ffmpeg: `FFMPEG_PATH`, else `/usr/lib/jellyfin-ffmpeg/ffmpeg`, else `C:\Program Files\Jellyfin\Server\ffmpeg.exe`, else `ffmpeg` on PATH.

Video is `testsrc2` with a burnt-in running clock (`drawtext` is unavailable without fonts, so use the testsrc2 counter). Audio is `sine` tones, with a different frequency per channel.

| # | Path (relative to media root) | Streams | Dur |
|---|---|---|---|
| 1 | `Movies/Big Buck Test (2008)/Big Buck Test (2008).mp4` | H.264 High 8-bit 1920×1080 24fps (`-movflags +faststart`, keyframe every 2s), AAC-LC stereo 48k (eng, default). Chapters: "Opening" 0, "Middle" 20, "Credits" 52 | 60s |
|   | sidecars: `Big Buck Test (2008).en.srt`, `Big Buck Test (2008).en.sdh.srt`, `Big Buck Test (2008).fr.ass` | cues every 5s ("Line N") | |
| 2 | `Movies/Chroma Peak (2021) {tmdb-900002}/Chroma Peak (2021).mkv` | HEVC **Main10** 3840×2160 24fps, **HDR10** (bt2020/smpte2084/bt2020nc, mastering display + MaxCLL via x265-params; `hevc_nvenc` main10 allowed when libx265 is absent), keyframe every 2s. Audio: a0 **TrueHD 7.1** eng default "TrueHD 7.1" (`-strict -2`); a1 AAC stereo eng "Stereo"; a2 AC-3 5.1 fre "Français". Subs: s0 SRT eng "English"; s1 ASS eng "English (Styled)"; s2 **PGS** eng "English (PGS)"; s3 SRT eng forced "English (Forced)" (disposition forced). Chapters: "Opening" 0, "Act II" 25, "Credits" 50 | 60s |
| 3 | `Movies/Orbit (2022)/Orbit (2022).mkv` | **AV1** (libsvtav1, else av1_nvenc) 1920×1080 8-bit 24fps, keyframe every 2s; **Opus 5.1** eng | 60s |
|   | sidecar: `Orbit (2022).en.forced.srt` | | |
| 4 | `Movies/Night Market (2019)/Night.Market.2019.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv` | H.264 1280×720, **E-AC-3 5.1** eng, embedded SRT eng | 60s |
| 5 | `Movies/Paper Lanterns (2015)/Paper Lanterns (2015).mp4` and `The Long Field (2018)`, `Saltwater (2020)`, `Glass Harbor (2017)`, `Quiet Engines (2023)`, `Ember & Ash (2024)`, `Tidewater (2012) [imdbid-tt0900010]` | H.264 640×360, AAC stereo, MP4 faststart | 12s |
| 6 | `Movies/Untitled Home Video/clip01.mp4` | H.264 640×360 AAC (intentionally unmatched) | 8s |
| 7 | `TV/Signal Lost (2019)/Season 01/Signal Lost - S01E01 - Pilot.mkv`, `Signal Lost - S01E02 - The Tower.mkv`, `Signal Lost - S01E03-E04 - Two Nights.mkv`; `Season 02/Signal Lost - S02E01 - Return.mkv`, `Signal Lost - S02E02 - Static.mkv`; `Season 00/Signal Lost - S00E01 - Behind the Scenes.mkv` | H.264 1280×720, AC-3 5.1 eng. Chapters: "Episode" 0, "Credits" 34 | 40s |
|   | sidecar: `Season 01/Signal Lost - S01E01 - Pilot.en.srt` | | |
| 8 | `TV/Harbour Lights/Season 1/Harbour Lights S01E01.mp4`, `Harbour Lights S01E02.mp4`, `Harbour Lights S01E03.mp4` | H.264 640×360, AAC stereo, MP4 | 30s |

The PGS track is written by `tools/fixtures/pgs.ts` (an HDMV `.sup` writer: PCS/WDS/PDS/ODS/END segments with RLE bitmaps, a display set every 5s showing "PGS N" as a bitmap, then a clear) and muxed with `-c:s copy`.

## Mock TMDB ids (tools/mock-tmdb)
Movies: Big Buck Test 900001, Chroma Peak 900002, Orbit 900003, Night Market 900004, Paper Lanterns 900005, The Long Field 900006, Saltwater 900007, Glass Harbor 900008, Quiet Engines 900009, Tidewater 900010 (imdb tt0900010), Ember & Ash 900011.
TV: Signal Lost 910001 (seasons 0,1,2; season 1 has episodes 1-4, season 2 has 1-2, season 0 has 1), Harbour Lights 910002 (first_air_date 2016; season 1 episodes 1-3).
People: 920001-920012 (cast/crew spread across titles so "Because you watched" and person pages have overlap).
"Untitled Home Video" / "clip01" must return no results.
