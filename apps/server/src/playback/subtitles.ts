/**
 * Text subtitles → WebVTT, cached under <dataDir>/subtitles/<fileId>/<streamId>.vtt.
 * Embedded text tracks of one file are extracted in a single ffmpeg pass.
 */
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { isAssCodec, isTextSubtitle } from '@opex/shared';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { mediaFiles, mediaStreams, type MediaStream } from '../db/schema';
import { subtitleCharset } from '../library/subtitleCharset';
import { buildSidecarConvertCommand, buildSubtitleExtractCommand } from './ffmpeg';
import { guardedInput, MediaToolError, runMediaTool } from './mediaTool';

const inflight = new Map<string, Promise<void>>();

function cacheDir(ctx: Ctx, fileId: number): string {
  return path.join(ctx.config.dataDir, 'subtitles', String(fileId));
}

export function vttPath(ctx: Ctx, fileId: number, streamId: number): string {
  return path.join(cacheDir(ctx, fileId), `${streamId}.vtt`);
}

function olderThan(a: string, b: string): boolean {
  try {
    return fs.statSync(a).mtimeMs < fs.statSync(b).mtimeMs;
  } catch {
    return false;
  }
}

/**
 * A subtitle file next to the video, as UTF-8: the file itself when it already is, else a copy
 * decoded from its code page (ffmpeg and the ASS renderer drop lines that aren't UTF-8).
 */
export function utf8Sidecar(ctx: Ctx, stream: MediaStream): string {
  const src = stream.externalPath!;
  if (!isTextSubtitle(stream.codec)) return src;
  const buf = fs.readFileSync(src);
  const charset = subtitleCharset(buf, stream.language);
  if (!charset) return src;
  const out = path.join(cacheDir(ctx, stream.fileId), `${stream.id}.utf8${path.extname(src).toLowerCase()}`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, new TextDecoder(charset).decode(buf));
  return out;
}

async function runFfmpeg(ctx: Ctx, argv: string[], timeoutMs: number): Promise<void> {
  try {
    await runMediaTool(ctx.config.ffmpegPath, argv, { timeoutMs });
  } catch (err) {
    const stderr = err instanceof MediaToolError ? err.stderr : '';
    ctx.log.error({ cmd: [ctx.config.ffmpegPath, ...argv].join(' '), stderr: stderr.slice(-1500) }, 'subtitle extraction failed');
    throw err;
  }
}

/** Ensure a WebVTT file exists for a text subtitle stream; returns its path. */
export async function ensureVtt(ctx: Ctx, stream: MediaStream): Promise<string> {
  if (!isTextSubtitle(stream.codec)) throw new Error(`not a text subtitle: ${stream.codec}`);
  // A file next to the video gets its own name: converted ones made before code pages were read
  // lost lines, and are made again. So is one older than its subtitle file (replaced since).
  const out = stream.externalPath ? path.join(cacheDir(ctx, stream.fileId), `${stream.id}.sidecar.vtt`) : vttPath(ctx, stream.fileId, stream.id);
  if (fs.existsSync(out) && fs.statSync(out).size > 0 && !(stream.externalPath && olderThan(out, stream.externalPath))) return out;
  const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, stream.fileId)).get();
  if (!file) throw new Error('file not found');
  fs.mkdirSync(cacheDir(ctx, stream.fileId), { recursive: true });

  if (stream.externalPath) {
    const key = `ext:${stream.id}`;
    let p = inflight.get(key);
    if (!p) {
      const tmp = `${out}.tmp.vtt`;
      p = runFfmpeg(ctx, buildSidecarConvertCommand(utf8Sidecar(ctx, stream), tmp).argv(), 60_000)
        .then(() => fs.renameSync(tmp, out))
        .finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    await p;
    return out;
  }

  // Embedded: extract every text track of this file in one pass (one demux of the file).
  const key = `file:${file.id}`;
  let p = inflight.get(key);
  if (!p) {
    const streams = ctx.db
      .select()
      .from(mediaStreams)
      .where(and(eq(mediaStreams.fileId, file.id), eq(mediaStreams.type, 'subtitle')))
      .all()
      .filter((s) => !s.externalPath && isTextSubtitle(s.codec))
      .filter((s) => !fs.existsSync(vttPath(ctx, file.id, s.id)));
    const outputs = streams.map((s) => ({ index: s.idx, out: `${vttPath(ctx, file.id, s.id)}.tmp.vtt`, id: s.id }));
    // A whole-file pass can't run on a file that is still downloading (the chunked VTTs can).
    if (ctx.downloads?.isPartial(file.path)) throw new HttpError(409, 'still_downloading', 'Subtitles become available once the download finishes');
    p = (outputs.length
      ? runFfmpeg(ctx, buildSubtitleExtractCommand(file.path, outputs).argv(), 30 * 60_000).then(() => {
          for (const o of outputs) if (fs.existsSync(o.out)) fs.renameSync(o.out, vttPath(ctx, file.id, o.id));
        })
      : Promise.resolve()
    ).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  await p;
  if (!fs.existsSync(out)) throw new Error('subtitle extraction produced no output');
  return out;
}

/** WebVTT body for HLS: add the timestamp map header (our media timeline starts at 0). */
export function withTimestampMap(vtt: string): string {
  const text = vtt.charCodeAt(0) === 0xfeff ? vtt.slice(1) : vtt;
  const lines = text.split(/\r?\n/);
  if (!lines[0]?.startsWith('WEBVTT')) return `WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n\n${text}`;
  if (lines.some((l) => l.startsWith('X-TIMESTAMP-MAP'))) return text;
  lines.splice(1, 0, 'X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000');
  return lines.join('\n');
}

/** Subtitle HLS rendition chunk length (seconds). */
export const SUB_CHUNK_S = 10;

/**
 * Subtitle rendition as SUB_CHUNK_S-second WebVTT chunks (`<streamId>/<n>.vtt`). One file
 * for the whole film needed the subtitle track pulled out of the entire file first: minutes
 * for a large remux on a slow disk, so players gave up waiting. Chunks only read their part.
 */
export function subtitlePlaylist(durationS: number, streamId: number): string {
  const total = Math.max(1, durationS);
  const n = Math.ceil(total / SUB_CHUNK_S);
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${SUB_CHUNK_S}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD'];
  for (let i = 0; i < n; i++) {
    const d = Math.min(SUB_CHUNK_S, total - i * SUB_CHUNK_S);
    lines.push(`#EXTINF:${d.toFixed(3)},`, `${streamId}/${i}.vtt`);
  }
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

const TIME_RE = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})\s+-->/;

function vttSeconds(t: string): number {
  const parts = t.replace(',', '.').split(':').map(Number);
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function vttTime(s: number): string {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const sec = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(sec)}.${pad(ms % 1000, 3)}`;
}

const TIMING_LINE_RE = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})(.*)$/;

/**
 * Cues of a WebVTT document that start in [from, to). `offset` is added to every cue time
 * first (side-output files count from their run's start).
 */
export function sliceVtt(vtt: string, from: number, to: number, offset = 0): string {
  const text = vtt.charCodeAt(0) === 0xfeff ? vtt.slice(1) : vtt;
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const kept: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => TIME_RE.test(l));
    if (i < 0) continue; // header, NOTE, STYLE
    const m = TIMING_LINE_RE.exec(lines[i]!);
    const start = vttSeconds(TIME_RE.exec(lines[i]!)![1]!) + offset;
    if (start < from || start >= to) continue;
    if (offset && m) lines[i] = `${vttTime(start)} --> ${vttTime(vttSeconds(m[2]!) + offset)}${m[3] ?? ''}`;
    kept.push(lines.join('\n').trim());
  }
  return `WEBVTT\n\n${kept.join('\n\n')}${kept.length ? '\n' : ''}`;
}

/**
 * A WebVTT document with every cue moved to `original × speed + offset` (the stored timing, for a
 * copy that plays where the player can't apply it, such as an offline download). Cues that end
 * before 0 are dropped; one that straddles 0 starts at 0.
 */
export function retimeVtt(vtt: string, offsetS: number, speed = 1): string {
  if (!offsetS && speed === 1) return vtt;
  const text = vtt.charCodeAt(0) === 0xfeff ? vtt.slice(1) : vtt;
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const out: string[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => TIME_RE.test(l));
    const m = i < 0 ? null : TIMING_LINE_RE.exec(lines[i]!);
    if (!m) {
      out.push(block.trim()); // header, NOTE, STYLE
      continue;
    }
    const end = vttSeconds(m[2]!) * speed + offsetS;
    if (end <= 0) continue;
    const start = Math.max(0, vttSeconds(m[1]!) * speed + offsetS);
    lines[i] = `${vttTime(start)} --> ${vttTime(end)}${m[3] ?? ''}`;
    out.push(lines.join('\n').trim());
  }
  return `${out.filter(Boolean).join('\n\n')}\n`;
}

function chunkPath(ctx: Ctx, stream: MediaStream, n: number): string {
  return path.join(cacheDir(ctx, stream.fileId), `${stream.id}.chunks`, `${n}.vtt`);
}

async function extractChunk(ctx: Ctx, stream: MediaStream, n: number): Promise<string> {
  const out = chunkPath(ctx, stream, n);
  if (fs.existsSync(out)) return out;
  const key = `chunk:${stream.id}:${n}`;
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, stream.fileId)).get();
      if (!file) throw new Error('file not found');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const from = n * SUB_CHUNK_S;
      const to = from + SUB_CHUNK_S;
      const tmp = `${out}.tmp.vtt`;
      // Input seek + copyts keeps cue times absolute; only this stretch of the file is read.
      const argv = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(from), '-copyts', ...guardedInput(ctx.downloads?.inputFor(file.path) ?? file.path), '-map', `0:${stream.idx}`, '-c:s', 'webvtt', '-f', 'webvtt', '-to', String(to + 1), tmp];
      await runFfmpeg(ctx, argv, 120_000);
      fs.writeFileSync(out, sliceVtt(fs.readFileSync(tmp, 'utf8'), from, to));
      fs.rmSync(tmp, { force: true });
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  await p;
  return out;
}

const AHEAD = 6;
const prefetching = new Set<number>();

/** Make the next few chunks in the background so they're ready before the player asks. */
function prefetch(ctx: Ctx, stream: MediaStream, after: number, last: number): void {
  if (prefetching.has(stream.id)) return;
  prefetching.add(stream.id);
  void (async () => {
    for (let k = after + 1; k <= Math.min(last, after + AHEAD); k++) {
      if (!fs.existsSync(chunkPath(ctx, stream, k))) await extractChunk(ctx, stream, k).catch(() => undefined);
    }
  })().finally(() => prefetching.delete(stream.id));
}

/** A whole-file WebVTT for this stream is already cached (extracted earlier). */
export function hasFullVtt(ctx: Ctx, stream: MediaStream): boolean {
  const full = vttPath(ctx, stream.fileId, stream.id);
  return fs.existsSync(full) && fs.statSync(full).size > 0;
}

/** WebVTT for chunk `n` of a text subtitle stream (sliced from a whole-file VTT when one exists). */
export async function ensureVttChunk(ctx: Ctx, stream: MediaStream, n: number, durationS: number): Promise<string> {
  if (!isTextSubtitle(stream.codec)) throw new Error(`not a text subtitle: ${stream.codec}`);
  const from = n * SUB_CHUNK_S;
  const to = from + SUB_CHUNK_S;
  if (stream.externalPath || hasFullVtt(ctx, stream)) {
    // Sidecars convert in a moment; an embedded track extracted earlier is reused.
    return sliceVtt(fs.readFileSync(await ensureVtt(ctx, stream), 'utf8'), from, to);
  }
  const p = await extractChunk(ctx, stream, n);
  prefetch(ctx, stream, n, Math.max(0, Math.ceil(durationS / SUB_CHUNK_S) - 1));
  return fs.readFileSync(p, 'utf8');
}

// ── Styled ASS (JASSUB) ──────────────────────────────────────────────────

/** The original ASS/SSA script for a stream: sidecar as-is, embedded copied out once. */
export async function ensureAss(ctx: Ctx, stream: MediaStream): Promise<string> {
  if (!isAssCodec(stream.codec)) throw new Error(`not an ASS subtitle: ${stream.codec}`);
  if (stream.externalPath) return utf8Sidecar(ctx, stream);
  const out = path.join(cacheDir(ctx, stream.fileId), `${stream.id}.ass`);
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return out;
  const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, stream.fileId)).get();
  if (!file) throw new Error('file not found');
  fs.mkdirSync(cacheDir(ctx, stream.fileId), { recursive: true });
  const key = `ass:${stream.id}`;
  let p = inflight.get(key);
  if (!p) {
    if (ctx.downloads?.isPartial(file.path)) throw new HttpError(409, 'still_downloading', 'Styled subtitles become available once the download finishes');
    const tmp = `${out}.tmp.ass`;
    const argv = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...guardedInput(file.path), '-map', `0:${stream.idx}`, '-c:s', 'copy', '-f', 'ass', tmp];
    p = runFfmpeg(ctx, argv, 10 * 60_000)
      .then(() => fs.renameSync(tmp, out))
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  await p;
  return out;
}

const FONT_EXT = /\.(ttf|otf|ttc|woff2?)$/i;
const FONT_MIME = /font|truetype|opentype|sfnt/i;

export function fontsDir(ctx: Ctx, fileId: number): string {
  return path.join(cacheDir(ctx, fileId), 'fonts');
}

interface Attachment {
  index: number;
  filename: string;
  mimetype: string;
}

/** Attachment streams of a file (ffprobe, killed after 30 s so a stuck probe can't hang font requests). */
async function listAttachments(ctx: Ctx, file: string): Promise<Attachment[]> {
  const args = ['-v', 'error', '-select_streams', 't', '-show_entries', 'stream=index:stream_tags=filename,mimetype', '-of', 'json', ...guardedInput(file)];
  try {
    const stdout = (await runMediaTool(ctx.config.ffprobePath, args, { timeoutMs: 30_000 })).toString('utf8');
    const json = JSON.parse(stdout) as { streams?: { index: number; tags?: { filename?: string; mimetype?: string } }[] };
    return (json.streams ?? []).map((s) => ({ index: s.index, filename: s.tags?.filename ?? '', mimetype: s.tags?.mimetype ?? '' }));
  } catch {
    return [];
  }
}

/**
 * Font attachments of a file (MKV), extracted once to <dataDir>/subtitles/<fileId>/fonts/
 * under safe generated names (attachment file names are never used as paths).
 */
export async function ensureFonts(ctx: Ctx, fileId: number): Promise<string[]> {
  const dir = fontsDir(ctx, fileId);
  const marker = path.join(dir, '.done');
  const list = () => fs.readdirSync(dir).filter((n) => FONT_EXT.test(n)).sort();
  if (fs.existsSync(marker)) return list();
  const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  if (!file || !fs.existsSync(file.path)) return [];
  const key = `fonts:${fileId}`;
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      fs.mkdirSync(dir, { recursive: true });
      const fonts = (await listAttachments(ctx, ctx.downloads?.inputFor(file.path) ?? file.path)).filter((a) => FONT_EXT.test(a.filename) || FONT_MIME.test(a.mimetype));
      if (fonts.length) {
        const argv = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'];
        fonts.forEach((a, i) => {
          const ext = (FONT_EXT.exec(a.filename)?.[1] ?? (/otf|opentype/i.test(a.mimetype) ? 'otf' : 'ttf')).toLowerCase();
          argv.push(`-dump_attachment:${a.index}`, path.join(dir, `${String(i).padStart(3, '0')}.${ext}`));
        });
        // ffmpeg dumps attachments while opening the input; the null output may still complain.
        argv.push(...guardedInput(ctx.downloads?.inputFor(file.path) ?? file.path), '-t', '0', '-map', '0:v:0?', '-f', 'null', '-');
        await runFfmpeg(ctx, argv, 5 * 60_000).catch((err: unknown) => ctx.log.debug({ fileId, err: (err as Error).message }, 'font dump finished with an error'));
      }
      fs.writeFileSync(marker, '');
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  await p;
  return list();
}
