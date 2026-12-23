/**
 * Offline copies for phones: one ordinary MP4 per item + quality + audio track, made on request
 * and kept in the cache for a few days while the phone downloads it.
 *
 * The phone plays the file from its own storage, so it has to be something every phone plays
 * from a file: H.264 and stereo AAC in MP4 with the index at the front. A source that already
 * is that is handed over as it is; one with the right codecs in another container is
 * repackaged (seconds); anything else is converted, one copy at a time. "Original video" keeps
 * the picture for a device that says it plays it (HEVC, usually), converting only the sound if
 * it must. Repackaging doesn't wait behind a conversion.
 */
import crypto from 'node:crypto';
import { execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import {
  chooseAudioTrack,
  decidePlayback,
  isTextSubtitle,
  ORIGINAL_FALLBACK,
  ORIGINAL_MAX_BITRATE,
  originalProfile,
  pickAudioStream,
  pickVideoStream,
  normalizeLang,
  offlineProfile,
  offlineQuality,
  type Decision,
  type OfflineDevice,
  type OfflineJob,
  type OfflinePlan,
  type OfflineQuality,
  type OfflineStepId,
  type OfflineSubtitle,
  type OriginalWhy,
  type ProbedFile,
} from '@opex/shared';
import { HttpError, type AuthUser } from '../auth/auth';
import type { Ctx } from '../context';
import { items, mediaStreams, type MediaFile, type MediaStream } from '../db/schema';
import { streamToProbed, trackLabel } from '../playback/manager';
import { buildHlsCommand } from '../playback/ffmpeg';
import { ensureVtt, retimeVtt } from '../playback/subtitles';
import { timingsFor } from '../services/subtitleTiming';
import { prefsForItem } from '../services/prefs';
import { cacheRoot } from '../services/storage';
import { startMediaTool } from '../playback/mediaTool';
import { viewerOf } from '../access/viewer';

/** Copies nobody has fetched for this long are deleted. */
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_SUBTITLES = 6;

/** Copies that convert the picture run one at a time; the quick ones have their own line. */
type Lane = 'convert' | 'repackage';

interface Job {
  key: string;
  itemId: number;
  quality: OfflineQuality;
  madeAs: OfflineQuality;
  file: MediaFile;
  streams: MediaStream[];
  decision: Decision;
  durationS: number;
  state: OfflineJob['state'];
  progress: number;
  error: string | null;
  /** Users allowed to fetch it (anyone who asked for it and can see the item). */
  users: Set<number>;
  subtitles: MediaStream[];
  proc: ChildProcess | null;
}

const COPY_FAILED = 'The copy couldn’t be made: the file on the server may be damaged, or in a form opex can’t convert.';

/** How long a media file plays (s), or null if ffprobe can't tell. */
export function mediaDuration(ffprobe: string, file: string): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 30_000, windowsHide: true }, (err, out) => {
      const d = Number(String(out).trim());
      resolve(err || !Number.isFinite(d) || d <= 0 ? null : d);
    });
  });
}

/**
 * Why a finished copy can't be used: it plays for well under the source's length (the source is
 * damaged part-way, so ffmpeg stopped at the damage). Null when it's fine or can't be told.
 */
export function shortCopy(sourceS: number, copyS: number | null): string | null {
  if (!sourceS || sourceS < 120 || copyS === null || copyS >= sourceS * 0.9) return null;
  const min = (s: number) => Math.max(1, Math.round(s / 60));
  return `Only the first ${min(copyS)} of ${min(sourceS)} minutes could be copied: the file on the server looks damaged from there on.`;
}

export class OfflineService {
  private jobs = new Map<string, Job>();
  private queue: string[] = [];
  private running: Record<Lane, string | null> = { convert: null, repackage: null };
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly ctx: Ctx) {}

  dir(): string {
    return path.join(cacheRoot(this.ctx), 'offline');
  }

  private outPath(key: string): string {
    return path.join(this.dir(), `${key}.mp4`);
  }

  start(): void {
    this.sweep();
    this.timer = setInterval(() => this.sweep(), 60 * 60 * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const j of this.jobs.values()) j.proc?.kill('SIGKILL');
  }

  /** An item's file and the sound to keep, for this person. */
  private source(user: AuthUser, itemId: number) {
    const item = this.ctx.db.select().from(items).where(eq(items.id, itemId)).get();
    if (!item || !viewerOf(this.ctx, user.id).canSee({ item: item.id })) throw new HttpError(404, 'not_found', 'Item not found');
    if (item.kind !== 'movie' && item.kind !== 'episode') throw new HttpError(400, 'not_playable', 'Pick a film or an episode');
    const file = this.ctx.playback.pickFile(item);
    this.ctx.playback.assertInLibrary(file);
    const streams = this.ctx.db.select().from(mediaStreams).where(eq(mediaStreams.fileId, file.id)).all();
    const probedStreams = streams.map(streamToProbed);
    const probed: ProbedFile = {
      id: file.id,
      container: file.container ?? '',
      durationS: file.duration ?? 0,
      bitrate: file.bitrate ?? (file.size && file.duration ? Math.round((file.size * 8) / file.duration) : null),
      streams: probedStreams,
      hasKeyframeIndex: true,
      path: file.path,
    };
    const prefs = prefsForItem(this.ctx, user.id, item.kind === 'episode' ? item.showId : null);
    const audio = chooseAudioTrack(probedStreams, prefs.audioLanguage);
    return { item, file, streams, probed, prefs, audio };
  }

  /** What each quality would make of these titles (those this person can see). Starts nothing. */
  async plan(user: AuthUser, itemIds: number[], device: OfflineDevice): Promise<OfflinePlan[]> {
    await this.ctx.hw.ready();
    const hw = { hw: this.ctx.hw.caps(), hwEnabled: this.ctx.settings.get().hardwareAcceleration };
    const out: OfflinePlan[] = [];
    for (const itemId of new Set(itemIds)) {
      let src: ReturnType<OfflineService['source']>;
      try {
        src = this.source(user, itemId);
      } catch {
        continue; // hidden, or its file isn't known yet: Download says why
      }
      const { probed, audio, file } = src;
      const size = (d: Decision) => copySize(probed, d, file.size);
      const original = planOriginal(probed, audio?.id ?? null, hw, device);
      const step = (q: OfflineStepId) => size(planCopy(probed, q, audio?.id ?? null, hw));
      out.push({
        itemId,
        sizes: { original: size(original.decision), high: step('high'), standard: step('standard'), saver: step('saver') },
        original: { kept: original.why === null, convertsAudio: original.decision.audio?.action === 'transcode', why: original.why, bitrate: original.bitrate },
      });
    }
    return out;
  }

  /** Make (or find) the copy for an item. Returns straight away; poll `get` for progress. */
  async prepare(user: AuthUser, itemId: number, quality: OfflineQuality, device?: OfflineDevice): Promise<OfflineJob> {
    const { item, file, streams, probed, prefs, audio } = this.source(user, itemId);
    if (!fs.existsSync(file.path)) throw new HttpError(410, 'file_missing', 'The media file is missing on disk');
    if (this.ctx.downloads?.isPartial(file.path)) throw new HttpError(409, 'still_downloading', 'This can be saved once its download finishes');
    await this.ctx.hw.ready();
    const settings = this.ctx.settings.get();
    const hw = { hw: this.ctx.hw.caps(), hwEnabled: settings.hardwareAcceleration };
    const original = quality === 'original' ? planOriginal(probed, audio?.id ?? null, hw, device ?? ANY_PHONE) : null;
    const decision = original?.decision ?? planCopy(probed, quality as OfflineStepId, audio?.id ?? null, hw);
    // A phone resumes a half-fetched copy from its byte count, even after this server made the
    // copy again (it keeps copies 3 days). So the key names everything that shapes the bytes:
    // made another way (the encoder, its preset, tone mapping, another ffmpeg with an update),
    // the copy gets a new key and the phone starts it over, instead of joining two encodes into
    // one broken file without a word (finding #55). "Original video" depends on the device as
    // well (one keeps the E-AC-3, another needs AAC), so what's kept and converted is in there too.
    const encodes = decision.video?.action === 'transcode';
    const maker =
      (decision.mode === 'direct' ? '' : `:${this.ctx.config.version}${encodes ? `:${decision.summary}:${settings.encoderPreset}:${settings.toneMapping}` : ''}`) +
      (original ? `:${decision.mode}:${decision.video?.action}:${decision.audio?.action}:${decision.audio?.codec}` : '');
    const key = crypto.createHash('sha1').update(`${file.id}:${file.mtime}:${file.size}:${quality}:${audio?.id ?? 0}${maker}`).digest('hex').slice(0, 20);

    const existing = this.jobs.get(key);
    if (existing && existing.state !== 'failed') {
      existing.users.add(user.id);
      return this.describe(existing);
    }
    const job: Job = {
      key,
      itemId: item.id,
      quality,
      madeAs: original?.why ? ORIGINAL_FALLBACK : quality,
      file,
      streams,
      decision,
      durationS: file.duration ?? 0,
      state: 'queued',
      progress: 0,
      error: null,
      users: new Set([user.id]),
      subtitles: pickSubtitles(streams, [prefs.subtitleLanguage, prefs.audioLanguage, 'eng']),
      proc: null,
    };
    this.jobs.set(key, job);
    if (decision.mode === 'direct' || fs.existsSync(this.outPath(key))) {
      void this.finish(job);
    } else {
      this.queue.push(key);
      this.pump();
    }
    return this.describe(job);
  }

  get(user: AuthUser, key: string): OfflineJob {
    return this.describe(this.jobFor(user, key));
  }

  /** Several at once; ones this server doesn't know (it restarted) are left out. */
  list(user: AuthUser, keys: string[]): OfflineJob[] {
    return keys.flatMap((key) => {
      try {
        return [this.get(user, key)];
      } catch {
        return [];
      }
    });
  }

  /** The finished MP4 to send (the source itself when it needed no changes). */
  fileFor(user: AuthUser, key: string): string {
    const job = this.jobFor(user, key);
    if (job.state !== 'ready') throw new HttpError(409, 'not_ready', 'This copy is still being made');
    const p = job.decision.mode === 'direct' ? job.file.path : this.outPath(key);
    if (job.decision.mode !== 'direct') this.touch(p);
    return p;
  }

  /**
   * A subtitle as WebVTT, with the timing stored for it (set by hand, by auto sync, or applied from
   * Needs attention) built in: the offline player plays the file as it is.
   */
  async subtitleFor(user: AuthUser, key: string, streamId: number): Promise<string> {
    const job = this.jobFor(user, key);
    const stream = job.subtitles.find((s) => s.id === streamId);
    if (!stream) throw new HttpError(404, 'not_found', 'Subtitle not found');
    const vtt = fs.readFileSync(await ensureVtt(this.ctx, stream), 'utf8');
    const t = timingsFor(this.ctx, job.file.id, [stream])[stream.id];
    return t ? retimeVtt(vtt, t.offsetS, t.speed) : vtt;
  }

  /**
   * This person is done with the copy: they have it, or don't want it any more. Once nobody who
   * asked for it still wants it, one being made stops, and a finished one goes within the hour
   * instead of after three days (a fetch still going keeps it, as every fetch does).
   */
  cancel(user: AuthUser, key: string): void {
    const job = this.jobFor(user, key);
    job.users.delete(user.id);
    if (job.users.size > 0) return;
    if (job.state === 'ready') {
      if (job.decision.mode !== 'direct') this.expireSoon(this.outPath(key));
      return;
    }
    this.queue = this.queue.filter((k) => k !== key);
    job.proc?.kill('SIGKILL');
    this.jobs.delete(key);
  }

  private jobFor(user: AuthUser, key: string): Job {
    const job = this.jobs.get(key);
    if (!job || !job.users.has(user.id)) throw new HttpError(404, 'not_found', 'No such offline copy');
    const item = this.ctx.db.select().from(items).where(eq(items.id, job.itemId)).get();
    if (!item || !viewerOf(this.ctx, user.id).canSee({ item: item.id })) throw new HttpError(404, 'not_found', 'No such offline copy');
    return job;
  }

  private describe(job: Job): OfflineJob {
    const ready = job.state === 'ready';
    let size: number | null = null;
    if (ready) {
      try {
        size = fs.statSync(job.decision.mode === 'direct' ? job.file.path : this.outPath(job.key)).size;
      } catch {
        size = null;
      }
    }
    const subtitles: OfflineSubtitle[] = job.subtitles.map((s) => ({
      streamId: s.id,
      label: trackLabel(s),
      language: s.language,
      forced: s.isForced,
      url: `/api/offline/${job.key}/subs/${s.id}.vtt`,
    }));
    return {
      key: job.key,
      itemId: job.itemId,
      quality: job.quality,
      madeAs: job.madeAs,
      state: job.state,
      progress: ready ? 1 : job.progress,
      size,
      url: ready ? `/api/offline/${job.key}/file.mp4` : null,
      durationS: job.durationS,
      summary: job.decision.mode === 'direct' ? 'As it is' : job.decision.mode === 'remux' ? 'Repackaged' : job.decision.summary,
      subtitles: ready ? subtitles : [],
      error: job.error,
    };
  }

  private pump(): void {
    this.queue = this.queue.filter((k) => this.jobs.has(k));
    for (const lane of ['repackage', 'convert'] as const) {
      if (this.running[lane]) continue;
      const job = this.queue.map((k) => this.jobs.get(k)!).find((j) => laneOf(j.decision) === lane);
      if (!job) continue;
      this.queue = this.queue.filter((k) => k !== job.key);
      this.running[lane] = job.key;
      void this.make(job, false).finally(() => {
        this.running[lane] = null;
        this.pump();
      });
    }
  }

  private async make(job: Job, forceCpu: boolean): Promise<void> {
    job.state = 'preparing';
    fs.mkdirSync(this.dir(), { recursive: true });
    const out = this.outPath(job.key);
    const tmp = `${out}.part.mp4`;
    const video = job.streams.find((s) => s.type === 'video' && !s.externalPath);
    const settings = this.ctx.settings.get();
    const argv = buildHlsCommand({
      input: job.file.path,
      startS: 0,
      segmentS: 2,
      decision: job.decision,
      videoIndex: video?.idx ?? 0,
      sourceHdr: (video?.hdr as never) ?? null,
      sourceFps: video?.fps ?? null,
      forceCpu,
      preset: settings.encoderPreset,
      toneMap: settings.toneMapping,
      burn: null,
      toFile: tmp,
    }).argv();
    const log = this.ctx.log.child({ mod: 'offline', key: job.key });
    log.info({ item: job.itemId, file: job.file.path, mode: job.decision.mode, summary: job.decision.summary }, 'making offline copy');
    const ok = await new Promise<boolean>((resolve) => {
      const proc = startMediaTool(this.ctx.config.ffmpegPath, argv);
      proc.stdout.resume(); // writes to a file; nothing comes out here
      job.proc = proc;
      let tail = '';
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk: string) => {
        tail = (tail + chunk).slice(-4000);
        const m = /out_time_us=(\d+)/g;
        let last: RegExpExecArray | null = null;
        for (let r = m.exec(chunk); r; r = m.exec(chunk)) last = r;
        if (last && job.durationS > 0) job.progress = Math.min(0.99, Number(last[1]) / 1e6 / job.durationS);
      });
      proc.on('error', (err) => {
        job.error = err.message;
        resolve(false);
      });
      proc.on('close', (code) => {
        job.proc = null;
        if (code !== 0 && !job.error) {
          job.error = COPY_FAILED;
          log.warn({ code, stderr: tail.slice(-1500) }, 'offline copy failed');
        }
        resolve(code === 0);
      });
    });
    if (!this.jobs.has(job.key)) {
      fs.rmSync(tmp, { force: true });
      return; // cancelled
    }
    if (!ok) {
      fs.rmSync(tmp, { force: true });
      const gpu = job.decision.video?.action === 'transcode' && job.decision.video.encoder.includes('nvenc');
      if (gpu && !forceCpu) {
        job.error = null;
        job.progress = 0;
        return this.make(job, true);
      }
      job.state = 'failed';
      job.error = job.error ?? 'The copy could not be made';
      return;
    }
    // A damaged file can convert "fine" and just stop early: don't hand over a film that ends at minute 3.
    const short = shortCopy(job.durationS, await mediaDuration(this.ctx.config.ffprobePath, tmp));
    if (short) {
      fs.rmSync(tmp, { force: true });
      log.warn({ durationS: job.durationS }, short);
      job.state = 'failed';
      job.error = short;
      return;
    }
    fs.renameSync(tmp, out);
    await this.finish(job);
  }

  /** Ready: get the subtitles out too (one pass over the file for all of them). */
  private async finish(job: Job): Promise<void> {
    job.state = 'preparing';
    job.progress = Math.max(job.progress, 0.99);
    const first = job.subtitles[0];
    if (first) {
      try {
        await ensureVtt(this.ctx, first);
      } catch (err) {
        this.ctx.log.warn({ err, key: job.key }, 'offline subtitles failed; saving without them');
        job.subtitles = [];
      }
    }
    for (const s of job.subtitles.slice(1)) {
      try {
        await ensureVtt(this.ctx, s);
      } catch {
        job.subtitles = job.subtitles.filter((x) => x.id !== s.id);
      }
    }
    job.state = 'ready';
    job.progress = 1;
  }

  /** Let the hourly sweep take a copy within the hour. */
  private expireSoon(p: string, now = Date.now()): void {
    const t = new Date(now - KEEP_MS + 60 * 60 * 1000 - 1000);
    try {
      fs.utimesSync(p, t, t);
    } catch {
      /* gone */
    }
  }

  private touch(p: string): void {
    const now = new Date();
    try {
      fs.utimesSync(p, now, now);
    } catch {
      /* gone */
    }
  }

  /** Delete copies nobody has fetched for a few days, and leftovers from a crash. */
  sweep(now = Date.now()): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir());
    } catch {
      return;
    }
    for (const name of names) {
      const p = path.join(this.dir(), name);
      const key = name.replace(/\.part\.mp4$|\.mp4$/, '');
      const job = this.jobs.get(key);
      if (job && (job.state === 'queued' || job.state === 'preparing')) continue;
      try {
        const st = fs.statSync(p);
        if (name.endsWith('.part.mp4') || now - st.mtimeMs > KEEP_MS) {
          fs.rmSync(p, { force: true });
          this.jobs.delete(key);
        }
      } catch {
        /* raced */
      }
    }
  }
}

type Hw = { hw: Parameters<typeof decidePlayback>[2]['hw']; hwEnabled: boolean };

const laneOf = (d: Decision): Lane => (d.video?.action === 'transcode' ? 'convert' : 'repackage');

/** What every phone plays, for a request that doesn't say what the device can do. */
const ANY_PHONE: OfflineDevice = { hevc: false, hevcTenBit: false, av1: false, hdr: false, fourK: false, audio: ['aac'] };

const ORIGINAL_AAC = 192_000;

/** Bits per second of the picture alone. Without a figure for it, the file's less its sound. */
function videoBitrate(file: ProbedFile): number | null {
  const v = pickVideoStream(file);
  const total = file.bitrate || null;
  if (v?.bitrate) return total ? Math.min(v.bitrate, total) : v.bitrate;
  if (!total) return null;
  const sound = file.streams.reduce((t, s) => t + (s.type === 'audio' && !s.external ? (s.bitrate ?? 0) : 0), 0);
  return Math.max(total - sound, total * 0.2);
}

/** Bits per second a copy will have; null when the file says too little to tell. */
export function copyBitrate(file: ProbedFile, d: Decision): number | null {
  if (d.mode === 'direct') return file.bitrate || null;
  const video = d.video?.action === 'copy' ? videoBitrate(file) : (d.video?.bitrate ?? null);
  return video === null ? null : video + (d.audio?.bitrate ?? 0);
}

/** Estimated size of a copy, bytes (the file's own size when it's handed over as it is). */
export function copySize(file: ProbedFile, d: Decision, fileSize: number): number {
  if (d.mode === 'direct') return fileSize;
  return Math.round(((copyBitrate(file, d) ?? 0) / 8) * file.durationS);
}

/** The picture needs work on any device, so it's not this one's fault that it's converted. */
const FORMAT_REASONS = new Set(['video_interlaced', 'dolby_vision', 'no_video']);

/**
 * The plan for "Original video": the picture is copied when the device plays it and the copy
 * stays under ORIGINAL_MAX_BITRATE; the sound is copied too when the device plays it from an MP4,
 * else converted to stereo AAC. Otherwise the title is converted as ORIGINAL_FALLBACK, and
 * `why` says what stood in the way.
 */
export function planOriginal(probed: ProbedFile, audioStreamId: number | null, hw: Hw, device: OfflineDevice): { decision: Decision; why: OriginalWhy | null; bitrate: number | null } {
  const file = { ...probed, hasKeyframeIndex: true };
  let d = decidePlayback(file, originalProfile(device), { maxBitrate: null, audioStreamId, subtitleStreamId: null, hw: hw.hw, hwEnabled: hw.hwEnabled });
  if (d.audio?.action === 'transcode') d = { ...d, audio: { ...d.audio, codec: 'aac', channels: 2, bitrate: ORIGINAL_AAC }, summary: 'Video kept, audio → AAC' };
  const converted = (why: OriginalWhy, bitrate: number | null) => ({ decision: planCopy(probed, ORIGINAL_FALLBACK, audioStreamId, hw), why, bitrate });
  if (d.video?.action !== 'copy') {
    const kept = pickAudioStream(file, audioStreamId)?.bitrate ?? 0;
    const video = videoBitrate(file);
    const blocking = d.reasons.filter((r) => r.affects === 'video');
    return converted(blocking.every((r) => FORMAT_REASONS.has(r.code)) ? 'format' : 'device', video === null ? null : video + kept);
  }
  // Handed over as it is only when that's right for the device: HEVC must be tagged hvc1 (Apple
  // plays nothing else from a file), and other sound tracks mustn't push it over the limit.
  const v = pickVideoStream(file)!;
  const mustTag = v.codec === 'hevc' && (v.codecTag ?? '').toLowerCase() !== 'hvc1';
  if (d.mode === 'direct' && (mustTag || (file.bitrate ?? 0) > ORIGINAL_MAX_BITRATE)) {
    d = { ...d, mode: 'remux', container: 'fmp4-hls', video: { ...d.video, tagHvc1: v.codec === 'hevc' }, summary: 'Direct stream (repackaged)' };
  }
  const bitrate = copyBitrate(file, d);
  if (bitrate !== null && bitrate > ORIGINAL_MAX_BITRATE) return converted('size', bitrate);
  return { decision: d, why: null, bitrate };
}

/**
 * The plan for a copy. Video is copied when it already fits (H.264 within the quality's bitrate);
 * otherwise it's converted to the quality's height and bitrate.
 */
export function planCopy(probed: ProbedFile, quality: OfflineStepId, audioStreamId: number | null, hw: Hw): Decision {
  const step = offlineQuality(quality);
  // One file, so no segment plan: the keyframe index doesn't matter.
  const file = { ...probed, hasKeyframeIndex: true };
  const decide = (maxBitrate: number) =>
    decidePlayback(file, offlineProfile(quality), { maxBitrate, audioStreamId, subtitleStreamId: null, hw: hw.hw, hwEnabled: hw.hwEnabled });
  // The streaming ladder step for this height decides what may be copied; a copy far above the
  // quality's own bitrate is converted after all (it would be a much bigger download).
  let d = decide(LADDER_FOR_HEIGHT[quality]);
  if (d.video?.action === 'copy' && probed.bitrate && probed.bitrate > step.bitrate * 1.3) d = decide(step.bitrate);
  const audioBitrate = quality === 'high' ? 160_000 : quality === 'standard' ? 128_000 : 96_000;
  const audio = d.audio && d.audio.action === 'transcode' ? { ...d.audio, codec: 'aac', channels: 2, bitrate: audioBitrate } : d.audio;
  if (d.video?.action !== 'transcode') return { ...d, audio };
  const src = probed.streams.find((s) => s.type === 'video' && !s.external);
  const srcW = src?.width ?? 1920;
  const srcH = src?.height ?? 1080;
  const maxW = Math.round((step.maxHeight * 16) / 9);
  let h = Math.min(srcH, step.maxHeight);
  let w = even((srcW * h) / srcH);
  if (w > maxW) {
    w = maxW;
    h = even((srcH * w) / srcW);
  }
  h = even(h);
  const video = { ...d.video, codec: 'h264', width: w, height: h, bitrate: step.bitrate - (audio?.bitrate ?? 0) };
  return { ...d, video, audio };
}

/** Streaming ladder bitrates whose height cap matches each quality (1080p, 720p, 480p). */
const LADDER_FOR_HEIGHT: Record<OfflineStepId, number> = { high: 8_000_000, standard: 4_000_000, saver: 2_000_000 };

function even(n: number): number {
  const r = Math.round(n);
  return r % 2 === 0 ? r : r - 1;
}

/** The subtitles worth keeping: the viewer's languages and forced tracks first, a few at most. */
export function pickSubtitles(streams: MediaStream[], langs: string[]): MediaStream[] {
  const text = streams.filter((s) => s.type === 'subtitle' && isTextSubtitle(s.codec));
  const norm = (l: string | null | undefined) => (l ? normalizeLang(l) : '');
  const want = new Set(langs.map(norm).filter(Boolean));
  const preferred = text.filter((s) => s.isForced || want.has(norm(s.language)));
  const chosen = preferred.length > 0 ? preferred : text.slice(0, 3);
  return chosen.slice(0, MAX_SUBTITLES);
}

