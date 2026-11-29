/**
 * ffprobe-based verification of the generated fixture set against manifest.ts.
 * Every deviation is collected; the caller fails loudly if any are found.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { run } from './ffmpeg';
import { CHANNELS, type Fixture, type MediaFixture, type SidecarFixture } from './manifest';

interface ProbeStream {
  index: number;
  codec_type: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  color_transfer?: string;
  color_primaries?: string;
  color_space?: string;
  channels?: number;
  channel_layout?: string;
  sample_rate?: string;
  disposition?: Record<string, number>;
  tags?: Record<string, string>;
}

interface ProbeChapter {
  start_time: string;
  tags?: Record<string, string>;
}

interface Probe {
  streams: ProbeStream[];
  chapters: ProbeChapter[];
  format: { format_name: string; duration?: string; size?: string };
}

export interface VerifyResult {
  rel: string;
  cells: string[][];
  problems: string[];
  size: number;
}

export interface VerifyOptions {
  /** Require the HDR10 SEI (mastering display + MaxCLL). False when hevc_nvenc was used. */
  requireHdrSei: boolean;
}

const VIDEO_PROFILE = { h264: 'High', hevc: 'Main 10', av1: 'Main' } as const;
const VIDEO_PIXFMT = { h264: 'yuv420p', hevc: 'yuv420p10le', av1: 'yuv420p' } as const;

async function probeJson<T>(ffprobe: string, args: string[]): Promise<T> {
  const r = await run(ffprobe, ['-v', 'error', '-of', 'json', ...args]);
  if (r.code !== 0) throw new Error(`ffprobe failed (${r.code}): ${r.stderr.trim()}`);
  return JSON.parse(r.stdout.toString('utf8')) as T;
}

async function probeCsv(ffprobe: string, args: string[]): Promise<string[]> {
  const r = await run(ffprobe, ['-v', 'error', '-of', 'csv=p=0', ...args]);
  if (r.code !== 0) throw new Error(`ffprobe failed (${r.code}): ${r.stderr.trim()}`);
  return r.stdout
    .toString('utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '');
}

function tag(s: ProbeStream | ProbeChapter, key: string): string | undefined {
  const tags = s.tags ?? {};
  return tags[key] ?? tags[key.toUpperCase()];
}

async function verifyMedia(
  root: string,
  fx: MediaFixture,
  ffprobe: string,
  opts: VerifyOptions,
): Promise<VerifyResult> {
  const file = path.join(root, fx.rel);
  const problems: string[] = [];
  const bad = (msg: string) => problems.push(msg);
  if (!existsSync(file)) {
    return { rel: fx.rel, cells: [['MISSING'], [], [], []], problems: ['file missing'], size: 0 };
  }
  const probe = await probeJson<Probe>(ffprobe, [
    '-show_format',
    '-show_streams',
    '-show_chapters',
    file,
  ]);

  const fmt = probe.format.format_name;
  if (fx.container === 'mkv' && !fmt.includes('matroska')) bad(`container ${fmt}, expected mkv`);
  if (fx.container === 'mp4' && !fmt.includes('mp4')) bad(`container ${fmt}, expected mp4`);
  const duration = Number(probe.format.duration ?? 0);
  if (Math.abs(duration - fx.duration) > 0.6)
    bad(`duration ${duration}s, expected ${fx.duration}s`);

  const videos = probe.streams.filter((s) => s.codec_type === 'video');
  const audios = probe.streams.filter((s) => s.codec_type === 'audio');
  const subs = probe.streams.filter((s) => s.codec_type === 'subtitle');

  // Video
  const v = videos[0];
  let videoCell = ['none'];
  if (videos.length !== 1 || !v) {
    bad(`${videos.length} video streams, expected 1`);
  } else {
    const want = fx.video;
    if (v.codec_name !== want.codec) bad(`video codec ${v.codec_name}, expected ${want.codec}`);
    if (v.profile !== VIDEO_PROFILE[want.codec]) {
      bad(`video profile ${v.profile}, expected ${VIDEO_PROFILE[want.codec]}`);
    }
    if (v.pix_fmt !== VIDEO_PIXFMT[want.codec]) {
      bad(`pix_fmt ${v.pix_fmt}, expected ${VIDEO_PIXFMT[want.codec]}`);
    }
    if (v.width !== want.width || v.height !== want.height) {
      bad(`video ${v.width}x${v.height}, expected ${want.width}x${want.height}`);
    }
    if (want.hdr10) {
      if (v.color_transfer !== 'smpte2084')
        bad(`color_transfer ${v.color_transfer}, expected smpte2084`);
      if (v.color_primaries !== 'bt2020')
        bad(`color_primaries ${v.color_primaries}, expected bt2020`);
      if (v.color_space !== 'bt2020nc') bad(`color_space ${v.color_space}, expected bt2020nc`);
    }
    videoCell = [
      `${v.codec_name} ${v.profile ?? '?'} ${v.width}x${v.height}`,
      `${v.pix_fmt} ${v.color_transfer ?? '-'}`,
    ];

    // Keyframe every 2 s.
    const pkts = await probeCsv(ffprobe, [
      '-select_streams',
      'v:0',
      '-show_entries',
      'packet=pts_time,flags',
      file,
    ]);
    const keys = pkts
      .map((l) => l.split(','))
      .filter(([, flags]) => flags?.startsWith('K'))
      .map(([t]) => Number(t))
      .sort((a, b) => a - b);
    const gaps = keys.slice(1).map((t, i) => t - keys[i]!);
    const maxGap = Math.max(0, ...gaps);
    if (keys.length < Math.floor(fx.duration / 2) || maxGap > 2.05) {
      bad(`keyframes: ${keys.length} with max gap ${maxGap.toFixed(2)}s, expected every 2s`);
    }

    if (want.hdr10 && opts.requireHdrSei) {
      const frames = await probeJson<{
        frames?: {
          side_data_list?: { side_data_type: string; max_content?: number; max_average?: number }[];
        }[];
      }>(ffprobe, ['-select_streams', 'v:0', '-read_intervals', '%+#1', '-show_frames', file]);
      const side = frames.frames?.[0]?.side_data_list ?? [];
      const md = side.find((s) => s.side_data_type === 'Mastering display metadata');
      const cll = side.find((s) => s.side_data_type === 'Content light level metadata');
      if (!md) bad('HDR10 mastering display metadata missing');
      if (!cll || cll.max_content !== 1000 || cll.max_average !== 400) {
        bad(
          `HDR10 MaxCLL/MaxFALL ${cll ? `${cll.max_content}/${cll.max_average}` : 'missing'}, expected 1000/400`,
        );
      }
      if (md && cll) videoCell.push('HDR10 SEI ok');
    }
  }

  // Audio
  if (audios.length !== fx.audio.length)
    bad(`${audios.length} audio streams, expected ${fx.audio.length}`);
  const audioCell = audios.map((a) => {
    const flags = a.disposition?.default ? ' default' : '';
    const title = tag(a, 'title');
    return `${a.codec_name} ${a.channels}ch ${tag(a, 'language') ?? '-'}${flags}${title ? ` "${title}"` : ''}`;
  });
  fx.audio.forEach((want, i) => {
    const a = audios[i];
    if (!a) return;
    const n = `a${i}`;
    if (a.codec_name !== want.codec) bad(`${n} codec ${a.codec_name}, expected ${want.codec}`);
    if (a.channels !== CHANNELS[want.layout]) {
      bad(`${n} ${want.codec} has ${a.channels} channels, expected ${CHANNELS[want.layout]}`);
    }
    if (a.sample_rate !== '48000') bad(`${n} sample rate ${a.sample_rate}, expected 48000`);
    if (want.codec === 'aac' && a.profile !== 'LC')
      bad(`${n} AAC profile ${a.profile}, expected LC`);
    if (tag(a, 'language') !== want.lang)
      bad(`${n} language ${tag(a, 'language')}, expected ${want.lang}`);
    if (want.title !== undefined && tag(a, 'title') !== want.title) {
      bad(`${n} title "${tag(a, 'title')}", expected "${want.title}"`);
    }
    if (Boolean(a.disposition?.default) !== Boolean(want.default)) {
      bad(`${n} default disposition ${a.disposition?.default}, expected ${want.default ? 1 : 0}`);
    }
  });

  // Subtitles
  if (subs.length !== fx.subs.length)
    bad(`${subs.length} subtitle streams, expected ${fx.subs.length}`);
  const subCell = subs.map((s) => {
    const flags = [s.disposition?.default ? 'default' : '', s.disposition?.forced ? 'forced' : '']
      .filter(Boolean)
      .join(',');
    return `${s.codec_name} ${tag(s, 'language') ?? '-'}${flags ? ` [${flags}]` : ''}`;
  });
  if (fx.subs.length > 0) {
    const packets = await probeCsv(ffprobe, [
      '-select_streams',
      's',
      '-show_entries',
      'packet=stream_index',
      file,
    ]);
    const perStream = new Map<number, number>();
    for (const p of packets) perStream.set(Number(p), (perStream.get(Number(p)) ?? 0) + 1);
    for (const [i, want] of fx.subs.entries()) {
      const s = subs[i];
      if (!s) continue;
      const n = `s${i}`;
      if (s.codec_name !== want.codec) bad(`${n} codec ${s.codec_name}, expected ${want.codec}`);
      if (tag(s, 'language') !== want.lang)
        bad(`${n} language ${tag(s, 'language')}, expected ${want.lang}`);
      if (want.title !== undefined && tag(s, 'title') !== want.title) {
        bad(`${n} title "${tag(s, 'title')}", expected "${want.title}"`);
      }
      if (Boolean(s.disposition?.forced) !== Boolean(want.forced)) {
        bad(`${n} forced disposition ${s.disposition?.forced}, expected ${want.forced ? 1 : 0}`);
      }
      if (s.disposition?.default) bad(`${n} unexpectedly has the default disposition`);
      if (want.codec === 'hdmv_pgs_subtitle') {
        const frames = await probeJson<{ frames?: { num_rects?: number }[] }>(ffprobe, [
          '-select_streams',
          `s:${i}`,
          '-show_frames',
          '-show_entries',
          'frame=num_rects',
          file,
        ]);
        const shown = (frames.frames ?? []).filter((f) => (f.num_rects ?? 0) > 0).length;
        if (shown !== want.cues.length)
          bad(`${n} PGS decodes ${shown} bitmaps, expected ${want.cues.length}`);
        subCell[i] += ` ${shown} bitmaps`;
      } else {
        const count = perStream.get(s.index) ?? 0;
        if (count !== want.cues.length) bad(`${n} has ${count} cues, expected ${want.cues.length}`);
        subCell[i] += ` ${count} cues`;
      }
    }
  }

  // Chapters
  const chapterCell = probe.chapters.map(
    (c) => `${Number(c.start_time).toFixed(0)}s ${tag(c, 'title') ?? '?'}`,
  );
  if (probe.chapters.length !== fx.chapters.length) {
    bad(`${probe.chapters.length} chapters, expected ${fx.chapters.length}`);
  } else {
    fx.chapters.forEach((want, i) => {
      const c = probe.chapters[i]!;
      if (tag(c, 'title') !== want.title || Math.abs(Number(c.start_time) - want.start) > 0.05) {
        bad(
          `chapter ${i} is ${c.start_time}s "${tag(c, 'title')}", expected ${want.start}s "${want.title}"`,
        );
      }
    });
  }

  return {
    rel: fx.rel,
    cells: [videoCell, audioCell, subCell, chapterCell],
    problems,
    size: Number(probe.format.size ?? 0),
  };
}

async function verifySidecar(
  root: string,
  fx: SidecarFixture,
  ffprobe: string,
): Promise<VerifyResult> {
  const file = path.join(root, fx.rel);
  if (!existsSync(file)) {
    return { rel: fx.rel, cells: [['MISSING'], [], [], []], problems: ['file missing'], size: 0 };
  }
  const problems: string[] = [];
  const probe = await probeJson<Probe>(ffprobe, ['-show_format', '-show_streams', file]);
  const s = probe.streams[0];
  if (probe.streams.length !== 1 || s?.codec_name !== fx.codec) {
    problems.push(`sidecar codec ${s?.codec_name}, expected ${fx.codec}`);
  }
  const packets = await probeCsv(ffprobe, ['-show_entries', 'packet=pts_time', file]);
  if (packets.length !== fx.cues.length) {
    problems.push(`sidecar has ${packets.length} cues, expected ${fx.cues.length}`);
  }
  return {
    rel: fx.rel,
    cells: [['(sidecar)'], [], [`${s?.codec_name ?? '?'} ${packets.length} cues`], []],
    problems,
    size: Number(probe.format.size ?? 0),
  };
}

export async function verifyFixtures(
  root: string,
  fixtures: readonly Fixture[],
  ffprobe: string,
  opts: VerifyOptions,
): Promise<VerifyResult[]> {
  return Promise.all(
    fixtures.map((fx) =>
      fx.kind === 'media' ? verifyMedia(root, fx, ffprobe, opts) : verifySidecar(root, fx, ffprobe),
    ),
  );
}

/** Render results as a plain-text table with multi-line cells. */
export function formatTable(results: readonly VerifyResult[]): string {
  const header = ['File', 'Video', 'Audio', 'Subtitles', 'Chapters', 'Result'];
  const rows = results.map((r) => {
    const name = r.rel.split('/').slice(-1)[0]!;
    return [[name], ...r.cells, [r.problems.length ? 'FAIL' : 'ok']];
  });
  const widths = header.map((h, c) =>
    Math.min(
      c === 0 ? 46 : 60,
      Math.max(h.length, ...rows.flatMap((row) => row[c]!.map((l) => l.length))),
    ),
  );
  const fit = (s: string, w: number) => (s.length > w ? `${s.slice(0, w - 1)}…` : s.padEnd(w));
  const line = (cells: string[]) => cells.map((s, c) => fit(s, widths[c]!)).join(' | ');
  const sep = widths.map((w) => '-'.repeat(w)).join('-+-');
  const out = [line(header), sep];
  for (const row of rows) {
    const height = Math.max(...row.map((cell) => cell.length), 1);
    for (let i = 0; i < height; i++) out.push(line(row.map((cell) => cell[i] ?? '')));
    out.push(sep);
  }
  return out.join('\n');
}
