/**
 * Typed ffmpeg command builder. Produces an argv array (never a shell string).
 * All inputs here come from the decision engine + validated library paths.
 */
import type { Decision, HdrFormat, ServerSettings } from '@opex/shared';
import { guardedInput } from './mediaTool';

export type EncoderPreset = ServerSettings['encoderPreset'];
export type ToneMapAlgo = ServerSettings['toneMapping'];

export interface HlsCommandSpec {
  input: string;
  /** Planned start time of the first segment produced by this run (seconds). */
  startS: number;
  /** Segment length used to force keyframes (transcode only). */
  segmentS: number;
  decision: Decision;
  /** Stream indexes in the source (ffprobe index). */
  videoIndex: number;
  sourceHdr: HdrFormat | null;
  sourceFps: number | null;
  /** Force CPU even if the decision says NVENC (GPU fallback path). */
  forceCpu?: boolean;
  preset: EncoderPreset;
  toneMap: ToneMapAlgo;
  /** Burn-in: embedded subtitle stream index or external file path. */
  burn?: { index: number } | { path: string } | null;
  /** Embedded text subtitles to write as WebVTT side outputs (same read of the file). */
  textSubtitles?: { index: number; out: string }[];
  /** Write one ordinary MP4 here (moov at the front, for downloads) instead of fMP4 to stdout. */
  toFile?: string;
}

/** Plain value object so tests can assert on structure, then `.argv()`. */
export class FfmpegCommand {
  private globalArgs: string[] = ['-hide_banner', '-nostdin', '-loglevel', 'warning'];
  private inputs: string[][] = [];
  private outputArgs: string[] = [];

  global(...a: string[]): this {
    this.globalArgs.push(...a);
    return this;
  }
  input(path: string, opts: string[] = []): this {
    if (path.startsWith('-')) throw new Error('refusing input path starting with "-"');
    this.inputs.push([...opts, ...guardedInput(path)]);
    return this;
  }
  out(...a: string[]): this {
    this.outputArgs.push(...a);
    return this;
  }
  argv(): string[] {
    return [...this.globalArgs, ...this.inputs.flat(), ...this.outputArgs];
  }
}

const NVENC_PRESET: Record<EncoderPreset, string> = { fast: 'p2', balanced: 'p4', quality: 'p6' };
const X264_PRESET: Record<EncoderPreset, string> = { fast: 'superfast', balanced: 'veryfast', quality: 'faster' };

function k(bits: number): string {
  return `${Math.max(1, Math.round(bits / 1000))}k`;
}

function transferFor(hdr: HdrFormat | null): string {
  return hdr === 'hlg' ? 'arib-std-b67' : 'smpte2084';
}

/**
 * ffmpeg seeks an input this much before what -ss asks when a stream has B-frames (and the
 * format doesn't seek by presentation time, as Matroska doesn't): 3/23 s, in ffmpeg_demux.
 */
const FFMPEG_DTS_HEURISTIC_S = 3 / 23;

/**
 * The input seek a run uses for a planned start. Copying the video, the demuxer must land on
 * the planned keyframe itself: asked for just that keyframe, ffmpeg's B-frame allowance took it
 * to the one before, so the run began a whole keyframe interval early, every segment of it held
 * the wrong part of the film, and where intervals differ a planned segment never came and
 * playback stopped (finding #53). So ask that much later, plus a margin (ffmpeg 7 needed a few ms
 * more than 8 did); the frames from the keyframe up to the asked time come out first, and the
 * run is anchored on the first.
 * Side-output subtitle times count from this.
 */
export function runSeekS(startS: number, transcodeVideo: boolean): number {
  if (startS <= 0) return 0;
  return Number((transcodeVideo ? startS : startS + FFMPEG_DTS_HEURISTIC_S + 0.05).toFixed(3));
}

export function buildHlsCommand(spec: HlsCommandSpec): FfmpegCommand {
  const { decision } = spec;
  const v = decision.video;
  const a = decision.audio;
  const cmd = new FfmpegCommand().global('-progress', 'pipe:2', '-stats_period', '1');
  const transcodeVideo = v?.action === 'transcode';
  const cpu = spec.forceCpu === true || !transcodeVideo || v.encoder.startsWith('lib');
  const hwDecode = transcodeVideo && !cpu && v.hwDecode;
  const burn = decision.subtitle.delivery === 'burn' ? spec.burn : null;

  // ── Input ────────────────────────────────────────────────────────────
  const inOpts: string[] = [];
  if (hwDecode) inOpts.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda');
  if (spec.startS > 0) inOpts.push('-ss', runSeekS(spec.startS, transcodeVideo).toFixed(3));
  inOpts.push('-analyzeduration', '20M', '-probesize', '20M');
  cmd.input(spec.input, inOpts);
  let burnInput: string | null = null;
  if (burn && 'path' in burn) {
    const subOpts = spec.startS > 0 ? ['-ss', spec.startS.toFixed(3)] : [];
    cmd.input(burn.path, subOpts);
    burnInput = '1:0';
  } else if (burn && 'index' in burn) {
    burnInput = `0:${burn.index}`;
  }

  // ── Mapping ──────────────────────────────────────────────────────────
  cmd.out('-map_metadata', '-1', '-map_chapters', '-1');

  if (v) {
    if (!transcodeVideo) {
      cmd.out('-map', `0:${spec.videoIndex}`, '-c:v', 'copy');
      if (v.tagHvc1) cmd.out('-tag:v', 'hvc1');
    } else {
      const W = v.width;
      const H = v.height;
      // HDR kept (not tone mapped): 10-bit all the way to a Main 10 encode.
      const keepHdr = v.hdr && !v.toneMap;
      const chain: string[] = [];
      // Interlaced source (D14): one frame out per frame in, so the frame rate and keyframe plan stay.
      // deint=interlaced leaves any frame the decoder marks progressive alone (mixed broadcasts).
      if (v.deinterlace) chain.push(`${hwDecode ? 'bwdif_cuda' : 'bwdif'}=mode=send_frame:parity=auto:deint=interlaced`);
      if (hwDecode) {
        if (v.toneMap) {
          chain.push(
            `setparams=color_primaries=bt2020:color_trc=${transferFor(spec.sourceHdr)}:colorspace=bt2020nc`,
            `scale_cuda=w=${W}:h=${H}:format=p010`,
            `tonemap_cuda=format=nv12:p=bt709:t=bt709:m=bt709:tonemap=${spec.toneMap}:peak=100:desat=0`,
          );
        } else {
          chain.push(`scale_cuda=w=${W}:h=${H}:format=${keepHdr ? 'p010' : 'nv12'}`);
        }
        if (burnInput) chain.push('hwdownload', `format=${keepHdr ? 'p010le' : 'nv12'}`);
      } else {
        if (v.toneMap) {
          chain.push(
            `setparams=color_primaries=bt2020:color_trc=${transferFor(spec.sourceHdr)}:colorspace=bt2020nc`,
            `scale=w=${W}:h=${H}`,
            `tonemapx=tonemap=${spec.toneMap}:desat=0:peak=100:t=bt709:m=bt709:p=bt709:format=yuv420p`,
          );
        } else {
          chain.push(`scale=w=${W}:h=${H}:flags=bicubic`, `format=${keepHdr ? 'yuv420p10le' : 'yuv420p'}`);
        }
      }
      if (burnInput) {
        const graph = `[0:${spec.videoIndex}]${chain.join(',')}[base];[${burnInput}]scale=${W}:${H}[sub];[base][sub]overlay=eof_action=pass:repeatlast=0${cpu ? `,format=${keepHdr ? 'yuv420p10le' : 'yuv420p'}` : keepHdr ? ',format=p010le' : ''}[vout]`;
        cmd.out('-filter_complex', graph, '-map', '[vout]');
      } else {
        cmd.out('-map', `0:${spec.videoIndex}`, '-vf', chain.join(','));
      }

      const br = v.bitrate ?? 8_000_000;
      const fps = spec.sourceFps && spec.sourceFps > 0 ? spec.sourceFps : 24;
      const gop = String(Math.max(48, Math.round(fps * spec.segmentS * 4)));
      const encoder = cpu ? (v.codec === 'hevc' ? 'libx265' : 'libx264') : v.encoder;
      switch (encoder) {
        case 'h264_nvenc':
        case 'hevc_nvenc':
          cmd.out(
            '-c:v',
            encoder,
            '-preset',
            NVENC_PRESET[spec.preset],
            '-tune',
            'hq',
            '-rc',
            'vbr',
            '-b:v',
            k(br),
            '-maxrate',
            k(br * 1.25),
            '-bufsize',
            k(br * 2),
            '-spatial-aq',
            '1',
            '-g',
            gop,
            '-no-scenecut',
            '1',
            '-forced-idr',
            '1',
            '-profile:v',
            encoder === 'hevc_nvenc' ? (keepHdr ? 'main10' : 'main') : 'high',
          );
          if (encoder === 'hevc_nvenc') cmd.out('-tag:v', 'hvc1');
          break;
        case 'libx265':
          cmd.out(
            '-c:v',
            'libx265',
            '-preset',
            'superfast',
            '-crf',
            '24',
            '-maxrate',
            k(br),
            '-bufsize',
            k(br * 2),
            '-x265-params',
            `keyint=${gop}:min-keyint=1:scenecut=0:open-gop=0:log-level=error`,
            '-tag:v',
            'hvc1',
            '-pix_fmt',
            keepHdr ? 'yuv420p10le' : 'yuv420p',
          );
          break;
        default:
          cmd.out(
            '-c:v',
            'libx264',
            '-preset',
            X264_PRESET[spec.preset],
            '-crf',
            '21',
            '-maxrate',
            k(br),
            '-bufsize',
            k(br * 2),
            '-profile:v',
            'high',
            '-x264-params',
            `keyint=${gop}:min-keyint=1:scenecut=0`,
            '-pix_fmt',
            'yuv420p',
          );
      }
      cmd.out('-force_key_frames', `expr:gte(t,n_forced*${spec.segmentS})`);
      // Colour metadata: SDR after tone mapping, else HDR (BT.2020 + PQ / HLG) when HDR is kept.
      if (v.toneMap) cmd.out('-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
      else if (keepHdr) cmd.out('-color_primaries', 'bt2020', '-color_trc', transferFor(spec.sourceHdr), '-colorspace', 'bt2020nc', '-color_range', 'tv');
    }
  }

  if (a) {
    cmd.out('-map', `0:${a.streamIndex}`);
    if (a.action === 'copy') {
      cmd.out('-c:a', 'copy');
    } else if (a.codec === 'eac3') {
      cmd.out('-c:a', 'eac3', '-ac', '6', '-b:a', k(a.bitrate ?? 640_000), '-ar', '48000');
    } else {
      cmd.out('-c:a', 'aac', '-ac', String(a.channels || 2), '-b:a', k(a.bitrate ?? 192_000), '-ar', '48000');
    }
    if (a.action === 'transcode') cmd.out('-af', 'aresample=async=1');
  }

  if (spec.toFile) {
    // A file to keep: moov at the front so a phone can start playing (and seek) straight away.
    return cmd.out('-max_muxing_queue_size', '4096', '-f', 'mp4', '-movflags', '+faststart', '-y', spec.toFile);
  }
  cmd.out(
    '-max_muxing_queue_size',
    '4096',
    '-f',
    'mp4',
    '-movflags',
    // delay_moov: AC-3 / E-AC-3 (copied or encoded) can't describe themselves in an
    // empty moov until a packet is parsed; without it ffmpeg refuses to write the header.
    'frag_keyframe+empty_moov+delay_moov+default_base_moof+negative_cts_offsets',
    'pipe:1',
  );
  // Subtitles ride along: ffmpeg already reads every byte, so pulling the text tracks out here
  // costs no extra disk reads (separately they meant re-reading the file). Cue times are
  // relative to this run's start (-ss).
  for (const t of spec.textSubtitles ?? []) {
    cmd.out('-map', `0:${t.index}`, '-c:s', 'webvtt', '-flush_packets', '1', '-f', 'webvtt', '-y', t.out);
  }
  return cmd;
}

/** Extract one or more subtitle streams to WebVTT files in a single pass. */
export function buildSubtitleExtractCommand(
  input: string,
  outputs: { index: number; out: string }[],
): FfmpegCommand {
  const cmd = new FfmpegCommand().input(input, ['-analyzeduration', '20M', '-probesize', '20M']);
  for (const o of outputs) cmd.out('-map', `0:${o.index}`, '-c:s', 'webvtt', '-f', 'webvtt', '-y', o.out);
  return cmd;
}

/** Convert an external subtitle file (srt/ass/ssa/vtt) to WebVTT. */
export function buildSidecarConvertCommand(input: string, out: string): FfmpegCommand {
  return new FfmpegCommand().input(input).out('-map', '0:s:0', '-c:s', 'webvtt', '-f', 'webvtt', '-y', out);
}
