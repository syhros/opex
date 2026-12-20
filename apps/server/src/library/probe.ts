/**
 * ffprobe runner + mapping to `media_files` / `media_streams` rows.
 */
import { normalizeLang, type Chapter, type HdrFormat } from '@opex/shared';
import type { SidecarInfo } from './parser';
import { guardedInput, type MediaToolError, runMediaTool } from '../playback/mediaTool';

// ── ffprobe JSON shapes (the subset we read) ─────────────────────────────

export interface FfprobeSideData {
  side_data_type?: string;
  dv_profile?: number;
  dv_level?: number;
  dv_bl_signal_compatibility_id?: number;
  rpu_present_flag?: number;
  el_present_flag?: number;
  bl_present_flag?: number;
  [k: string]: unknown;
}

export interface FfprobeStream {
  index: number;
  codec_name?: string;
  codec_long_name?: string;
  codec_type?: string;
  codec_tag_string?: string;
  profile?: string;
  level?: number;
  width?: number;
  height?: number;
  pix_fmt?: string;
  bits_per_raw_sample?: string;
  bits_per_sample?: number;
  color_transfer?: string;
  color_primaries?: string;
  color_space?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  field_order?: string;
  channels?: number;
  channel_layout?: string;
  sample_rate?: string;
  bit_rate?: string;
  disposition?: Record<string, number>;
  tags?: Record<string, string>;
  side_data_list?: FfprobeSideData[];
}

export interface FfprobeJson {
  streams?: FfprobeStream[];
  chapters?: { start_time?: string; end_time?: string; tags?: Record<string, string> }[];
  format?: { format_name?: string; duration?: string; bit_rate?: string; size?: string; tags?: Record<string, string> };
}

/** A media_streams row without ids. */
export interface StreamRow {
  idx: number;
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  codecTag: string | null;
  profile: string | null;
  level: number | null;
  bitDepth: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  /** Video only: true when ffprobe reports a field order (tt/bb/tb/bt), false when progressive, null when unknown. */
  interlaced: boolean | null;
  hdr: HdrFormat | null;
  dvProfile: number | null;
  dvBlCompat: number | null;
  channels: number | null;
  channelLayout: string | null;
  language: string | null;
  title: string | null;
  isDefault: boolean;
  isForced: boolean;
  isSdh: boolean;
  externalPath: string | null;
  bitrate: number | null;
}

export interface ProbeResult {
  container: string;
  durationS: number;
  bitrate: number | null;
  chapters: Chapter[];
  streams: StreamRow[];
}

// ── Runner ───────────────────────────────────────────────────────────────

export class ProbeError extends Error {}

/** Run ffprobe with a typed argv (no shell) and a hard timeout. */
export function runFfprobe(
  ffprobePath: string,
  file: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<FfprobeJson> {
  const args = [
    '-v', 'error',
    '-hide_banner',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    '-show_chapters',
    ...guardedInput(file),
  ];
  return runMediaTool(ffprobePath, args, {
    signal: opts.signal,
    timeoutMs: opts.timeoutMs ?? 60_000,
    background: true,
    maxStdoutBytes: 32 * 1024 * 1024,
  }).then(
    (out) => {
      try {
        return JSON.parse(out.toString('utf8')) as FfprobeJson;
      } catch {
        throw new ProbeError('ffprobe returned invalid JSON');
      }
    },
    (e: MediaToolError) => {
      throw new ProbeError(e.reason === 'exit' ? probeErrorLine(e.stderr) || e.message : e.message);
    },
  );
}

// ── Mapping ──────────────────────────────────────────────────────────────

const num = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '' || v === 'N/A') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

function parseRate(r: string | undefined): number | null {
  if (!r || r === '0/0') return null;
  const [a, b] = r.split('/').map(Number);
  if (!a || (b !== undefined && !b)) return null;
  const fps = b ? a / b : a;
  if (!Number.isFinite(fps) || fps <= 0 || fps > 1000) return null;
  return Math.round(fps * 1000) / 1000;
}

function tag(tags: Record<string, string> | undefined, key: string): string | null {
  if (!tags) return null;
  const k = Object.keys(tags).find((t) => t.toLowerCase() === key.toLowerCase());
  const v = k ? tags[k] : undefined;
  return v && v.trim() ? v.trim() : null;
}

function bitDepthOf(s: FfprobeStream): number | null {
  const raw = num(s.bits_per_raw_sample);
  if (raw && raw > 0) return raw;
  if (s.codec_type === 'video') {
    const pf = s.pix_fmt ?? '';
    const m = /(?:p|le|be)?(\d{2})(?:le|be)$/.exec(pf) ?? /^p0(\d{2})/.exec(pf);
    if (m) return Number(m[1]);
    if (/^p010/.test(pf)) return 10;
    if (pf) return 8;
    return null;
  }
  const bps = num(s.bits_per_sample);
  return bps && bps > 0 ? bps : null;
}

export function detectHdr(s: FfprobeStream): { hdr: HdrFormat; dvProfile: number | null; dvBlCompat: number | null } {
  const side = s.side_data_list ?? [];
  const dovi = side.find((d) => /dovi|dolby vision/i.test(d.side_data_type ?? ''));
  if (dovi) {
    return {
      hdr: 'dv',
      dvProfile: num(dovi.dv_profile),
      dvBlCompat: num(dovi.dv_bl_signal_compatibility_id),
    };
  }
  const transfer = (s.color_transfer ?? '').toLowerCase();
  if (transfer === 'smpte2084') {
    const plus = side.some((d) => /hdr10\+|smpte ?2094-40|hdr dynamic metadata/i.test(d.side_data_type ?? ''));
    return { hdr: plus ? 'hdr10plus' : 'hdr10', dvProfile: null, dvBlCompat: null };
  }
  if (transfer === 'arib-std-b67') return { hdr: 'hlg', dvProfile: null, dvBlCompat: null };
  return { hdr: 'sdr', dvProfile: null, dvBlCompat: null };
}

function streamBitrate(s: FfprobeStream): number | null {
  return num(s.bit_rate) ?? num(tag(s.tags, 'BPS')) ?? num(tag(s.tags, 'BPS-eng'));
}

const FORCED_TITLE = /\bforced\b|\bforeign\b/i;
const SDH_TITLE = /\bsdh\b|\bcc\b|hearing[ -]?impaired|\bhoh\b|closed caption/i;

export function mapStream(s: FfprobeStream): StreamRow | null {
  const type = s.codec_type;
  if (type !== 'video' && type !== 'audio' && type !== 'subtitle') return null;
  const disp = s.disposition ?? {};
  // Cover art / thumbnails embedded as video streams.
  if (type === 'video' && (disp.attached_pic === 1 || disp.timed_thumbnails === 1)) return null;
  const codec = (s.codec_name ?? 'unknown').toLowerCase();
  const title = tag(s.tags, 'title');
  const langTag = tag(s.tags, 'language');
  const hdrInfo = type === 'video' ? detectHdr(s) : null;
  const codecTag = s.codec_tag_string && !/^\[0\]/.test(s.codec_tag_string) && s.codec_tag_string !== '0x0000' ? s.codec_tag_string : null;
  return {
    idx: s.index,
    type,
    codec,
    codecTag,
    profile: s.profile && s.profile !== 'unknown' ? s.profile : null,
    level: type === 'video' ? (num(s.level) !== null && num(s.level)! > 0 ? num(s.level) : null) : null,
    bitDepth: type === 'subtitle' ? null : bitDepthOf(s),
    width: type === 'video' ? num(s.width) : null,
    height: type === 'video' ? num(s.height) : null,
    fps: type === 'video' ? (parseRate(s.avg_frame_rate) ?? parseRate(s.r_frame_rate)) : null,
    interlaced: type === 'video' ? fieldOrderInterlaced(s.field_order) : null,
    hdr: hdrInfo?.hdr ?? null,
    dvProfile: hdrInfo?.dvProfile ?? null,
    dvBlCompat: hdrInfo?.dvBlCompat ?? null,
    channels: type === 'audio' ? num(s.channels) : null,
    channelLayout: type === 'audio' ? (s.channel_layout ?? null) : null,
    language: langTag && langTag !== 'und' ? normalizeLang(langTag) : null,
    title,
    isDefault: disp.default === 1,
    isForced: disp.forced === 1 || (type === 'subtitle' && !!title && FORCED_TITLE.test(title)),
    isSdh: disp.hearing_impaired === 1 || (type !== 'video' && !!title && SDH_TITLE.test(title)),
    externalPath: null,
    bitrate: streamBitrate(s),
  };
}

/** ffprobe's field_order: tt/bb/tb/bt are interlaced, progressive isn't; anything else is unknown. */
export function fieldOrderInterlaced(f: string | undefined): boolean | null {
  if (!f) return null;
  if (f === 'progressive') return false;
  return /^(tt|bb|tb|bt)$/.test(f) ? true : null;
}

export function mapProbe(json: FfprobeJson): ProbeResult {
  const fmt = json.format ?? {};
  const streams = (json.streams ?? []).map(mapStream).filter((s): s is StreamRow => s !== null);
  const chapters: Chapter[] = (json.chapters ?? [])
    .map((c) => ({ start: num(c.start_time) ?? 0, end: num(c.end_time) ?? 0, title: tag(c.tags, 'title') }))
    .filter((c) => c.end >= c.start);
  let durationS = num(fmt.duration) ?? 0;
  if (!durationS) {
    // Some containers only report per-stream durations.
    const durs = (json.streams ?? []).map((s) => num((s as { duration?: string }).duration) ?? 0);
    durationS = Math.max(0, ...durs);
  }
  return {
    container: fmt.format_name ?? 'unknown',
    durationS,
    bitrate: num(fmt.bit_rate),
    chapters,
    streams,
  };
}

/** Sidecar subtitle files → external subtitle stream rows (idx -1). */
export function sidecarStreams(sidecars: SidecarInfo[]): StreamRow[] {
  return sidecars.map((sc) => ({
    idx: -1,
    type: 'subtitle' as const,
    codec: sc.codec,
    codecTag: null,
    profile: null,
    level: null,
    bitDepth: null,
    width: null,
    height: null,
    fps: null,
    interlaced: null,
    hdr: null,
    dvProfile: null,
    dvBlCompat: null,
    channels: null,
    channelLayout: null,
    language: sc.language,
    title: sc.title ?? (sc.forced ? 'Forced' : sc.sdh ? 'SDH' : null),
    isDefault: sc.isDefault,
    isForced: sc.forced,
    isSdh: sc.sdh,
    externalPath: sc.path,
    bitrate: null,
  }));
}

/** ffprobe a file and map it. */
export async function probeFile(
  ffprobePath: string,
  file: string,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ProbeResult> {
  return mapProbe(await runFfprobe(ffprobePath, file, opts));
}

/**
 * The line of ffprobe's stderr that says what went wrong. The last line is often just the
 * file name and a generic error; the cause ("moov atom not found", "Permission denied") is
 * usually a line or two above it.
 */
export function probeErrorLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  // A torrent client sets aside the whole file and fills it in as pieces arrive, so an unfinished
  // download starts with zeros. Matroska says so only in a line above the generic one.
  if (lines.some((l) => /0x00 at pos 0 \(0x0\)/i.test(l))) return 'the file starts with empty data (0x00 at pos 0)';
  const telling = /moov atom not found|invalid data found|permission denied|no such file|end of file|truncat|could not find codec|unsupported|corrupt|EBML|error reading/i;
  const line = [...lines].reverse().find((l) => telling.test(l)) ?? lines.at(-1)!;
  // Drop the "[mov,mp4,m4a @ 0x…]" prefix (Windows builds print the address without "0x") and the
  // file's own path, which the row already shows.
  return line
    .replace(/^\[[^\]]*@ (?:0x)?[0-9a-f]+\]\s*/i, '')
    .replace(/^(?:[a-z]:)?[\\/].*\.[a-z0-9]{2,4}:\s+/i, '')
    .slice(0, 500);
}

/**
 * A file whose size can't hold its own running time: a download cut short keeps the header (and so
 * the full duration) but not the picture, so it plays for a moment and stops. Below 100 kbit/s
 * across more than five minutes is far under any real video.
 */
export function looksIncomplete(f: { size: number | null; duration: number | null }): boolean {
  if (!f.size || !f.duration || f.duration < 300) return false;
  return (f.size * 8) / f.duration < 100_000;
}

export function describeIncomplete(f: { size: number | null; duration: number | null }): string {
  const mb = (f.size ?? 0) / 1e6;
  const size = mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round((f.size ?? 0) / 1e3)} kB`;
  return `The file looks incomplete: ${size} for ${Math.round((f.duration ?? 0) / 60)} minutes, so it will stop early. A download that didn’t finish?`;
}
