# ADR 0002: Server-owned HLS segmentation (fMP4 splitter) instead of ffmpeg's HLS muxer

**Status:** accepted

## Context
iOS Safari plays HLS natively and is strict: `EXTINF` durations must match the media, and HEVC must be in fMP4. To seek anywhere instantly, we need a **VOD playlist for the whole file up front** and on-demand segment generation. ffmpeg's `hls` muxer decides cut points itself. Its cuts are anchored to multiples of `hls_time` *from where that ffmpeg process started*, so after a restart at an arbitrary keyframe (a seek), its boundaries no longer match a playlist planned from t=0. That is fine for transcodes with forced keyframes, but wrong for remux (`-c:v copy`), where cuts can only land on source keyframes.

## Decision
- ffmpeg always writes **fragmented MP4 to stdout** (`-movflags frag_keyframe+empty_moov+delay_moov+default_base_moof`, `-copyts`). For transcodes, keyframes are forced at the planned boundaries (`-force_key_frames` with exact times).
- A streaming MP4 box parser in the server reads `ftyp+moov` (→ `init.mp4`) and then `moof+mdat` fragments. It reads each fragment's video `tfdt` decode time and appends fragments to segment *n* until a fragment starts at or after the next planned boundary. Completed segments go to `/cache/<session>/<n>.m4s`, and waiting HTTP requests are resolved through an in-process event, with no filesystem polling.
- **Segment plan**: for transcodes, fixed 4s. For remux, segments are grouped from the source **keyframe index** (MKV Cues / MP4 `stss`+`stts` parsed by a few hundred lines of TS at probe time, with an ffprobe packet scan as fallback for small files), cutting at the first keyframe ≥ 4s after the previous cut.
- **Seeking**: a request for a segment outside `[produced, produced + 3]` restarts ffmpeg at that segment's planned start (`-ss <start> -copyts`). Because it starts on a planned boundary, its fragments realign with the plan.

## Consequences
- Exact playlists for Safari and hls.js, and identical code for remux and transcode.
- We own a small MP4 parser (unit-tested against ffmpeg output).
- Remux needs a keyframe index. Files without one fall back to transcode, and the reason is shown.
