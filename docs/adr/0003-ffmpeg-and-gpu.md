# ADR 0003: jellyfin-ffmpeg, NVENC/NVDEC with automatic CPU fallback

**Status:** accepted

## Decision
- The container installs **jellyfin-ffmpeg7** from Jellyfin's apt repository (`/usr/lib/jellyfin-ffmpeg/ffmpeg`). It ships NVENC/NVDEC, `scale_cuda`, `tonemap_cuda`, the SIMD `tonemapx` CPU tone-mapper, libplacebo/zscale and SVT-AV1.
- GPU access comes from the NVIDIA Container Toolkit (`runtime: nvidia` plus `deploy.resources.reservations.devices`, with `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility`).
- At boot (and on demand from the admin page) a **hardware probe** encodes a one-second `testsrc2` clip with `h264_nvenc` and `hevc_nvenc` and decodes with `-hwaccel cuda`. The result decides which encoders the decision engine may choose.
- Every ffmpeg command is built by a **typed builder** (`FfmpegCommand` → `string[]` argv, never a shell string). Paths are validated against library roots before they reach the builder.
- GPU pipeline: `-hwaccel cuda -hwaccel_output_format cuda` → `scale_cuda` → (`tonemap_cuda` for HDR→SDR) → `h264_nvenc`/`hevc_nvenc` (`-preset p4 -tune ll`, VBV-capped). Burn-in of image subtitles downloads frames (`hwdownload`) and uses the CPU `overlay`. NVENC accepts system-memory frames.
- **CPU fallback**: if the GPU process exits non-zero before producing its first fragment, the same decision is rebuilt with `libx264` (`-preset veryfast`) and `tonemapx`. The session records `hwFallback: "<stderr tail>"` for the stats panel and logs.

## Consequences
- The host needs a recent NVIDIA driver and the container toolkit. On Windows, Docker Engine inside WSL2 with the toolkit works the same, because the driver is exposed through `/usr/lib/wsl/lib`. On WSL2, `nvidia-smi` cannot list per-process usage, so encoder usage is verified with `nvidia-smi --query-gpu=encoder.stats.sessionCount,utilization.encoder`.
- A max-concurrent-transcodes setting (default 3) protects the GeForce NVENC session cap.
