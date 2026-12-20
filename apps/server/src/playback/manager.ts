/**
 * Playback session manager: runs the decision engine, owns transcoders,
 * builds playlists, enforces limits and cleans up idle sessions.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  autoQuality,
  buildMediaPlaylist,
  chooseAudioTrack,
  chooseSubtitleTrack,
  channelLabel,
  decidePlayback,
  friendlyCodec,
  isImageSubtitle,
  isAssCodec,
  isTextSubtitle,
  languageName,
  normalizeContainer,
  planFixedSegments,
  planKeyframeSegments,
  qualityBitrate,
  resolutionLabel,
  TARGET_SEGMENT_S,
  toBcp47,
  type Chapter,
  type CreateSessionInput,
  type Decision,
  type ItemSummary,
  type PlaybackSession,
  type ProbedFile,
  type ProbedStream,
  type QualityId,
  type SegmentPlan,
  type StreamStats,
  type SubtitleDelivery,
  type TrackOption,
  type TrickplayInfo,
} from '@opex/shared';
import { HttpError, type AuthUser } from '../auth/auth';
import type { Ctx } from '../context';
import { items, libraries, mediaFiles, mediaStreams, userItemState, type Item, type MediaFile, type MediaStream } from '../db/schema';
import { looksIncomplete } from '../library/probe';
import { isInsideRoots } from '../library/paths';
import { loadItemSummaries, nextEpisodeId, nextFilmId } from '../dto/items';
import { prefsForItem } from '../services/prefs';
import { resumePositionFor } from '../services/watch';
import { DISK_HEAVY_JOBS } from '../services/jobs';
import { buildHlsCommand, runSeekS } from './ffmpeg';
import { sliceVtt, utf8Sidecar } from './subtitles';
import { extractKeyframes } from './keyframes';
import { Transcoder } from './transcoder';
import { playlistResumePosition } from '../services/playlists';
import { cacheRoot } from '../services/storage';
import { timingsFor } from '../services/subtitleTiming';
import { viewerOf } from '../access/viewer';

export interface Session {
  id: string;
  userId: number;
  username: string;
  itemId: number;
  file: MediaFile;
  streams: MediaStream[];
  probed: ProbedFile;
  decision: Decision;
  quality: QualityId;
  resolvedQuality: Exclude<QualityId, 'auto'>;
  plan: SegmentPlan | null;
  dir: string;
  transcoder: Transcoder | null;
  createdAt: number;
  lastActivity: number;
  positionS: number;
  client: string;
  deviceId: string | null;
  hwFallback: string | null;
  /** Start time of each transcoder run, by its first segment (subtitle side-output offsets). */
  subRuns: Map<number, number>;
}

const IDLE_KILL_MS = 60_000;
const SESSION_TTL_MS = 30 * 60_000;
/**
 * A transcode holds its slot while its player is still there: an open player pings every 30 s,
 * paused or not. A tab closed without saying so stops pinging, and after this its slot is free
 * again (the session itself stays for SESSION_TTL_MS, so a phone that wakes up can carry on).
 */
const SLOT_HOLD_MS = 2 * 60_000;

export function streamToProbed(s: MediaStream): ProbedStream {
  return {
    id: s.id,
    index: s.idx,
    type: s.type,
    codec: s.codec,
    codecTag: s.codecTag,
    profile: s.profile,
    level: s.level,
    bitDepth: s.bitDepth,
    width: s.width,
    height: s.height,
    fps: s.fps,
    interlaced: s.interlaced,
    hdr: s.hdr,
    dvProfile: s.dvProfile,
    dvBlCompat: s.dvBlCompat,
    channels: s.channels,
    channelLayout: s.channelLayout,
    language: s.language,
    title: s.title,
    isDefault: s.isDefault,
    isForced: s.isForced,
    isSdh: s.isSdh,
    external: s.externalPath != null,
    bitrate: s.bitrate,
  };
}

export function trackLabel(s: MediaStream): string {
  const lang = languageName(s.language);
  const bits: string[] = [];
  if (s.type === 'audio') {
    bits.push(lang);
    const ch = channelLabel(s.channels);
    bits.push([friendlyCodec(s.codec, s.profile), ch].filter(Boolean).join(' '));
    const extra = audioTitleExtra(s.title, lang, s.language);
    if (extra) bits.push(extra);
  } else {
    let l = lang;
    if (s.isForced) l += ' (Forced)';
    else if (s.isSdh) l += ' (SDH)';
    bits.push(l, friendlyCodec(s.codec));
    const extra = subtitleTitleExtra(s.title, lang);
    if (extra) bits.push(extra);
    if (s.externalPath) bits.push('External');
  }
  return bits.join(' · ');
}

/**
 * What a subtitle track's own title says beyond its language and SDH/forced flags, so two
 * English SDH tracks ("SDH | Positional", "SDH | Tonemapped") don't look the same.
 */
export function subtitleTitleExtra(title: string | null | undefined, lang: string): string | null {
  const words = new Set(['sdh', 'cc', 'hi', 'forced', 'full', 'subtitles', 'subs', 'srt', 'ass', 'ssa', 'pgs', 'vobsub', lang.toLowerCase()]);
  return titleExtra(title, (w) => words.has(w));
}

const AUDIO_WORDS = new Set(
  'ac3 ac-3 eac3 e-ac3 e-ac-3 dd dd+ ddp dolby digital plus truehd true-hd dts dts-hd dts-x hd ma hra es ex flac aac opus mp3 lpcm pcm audio stereo mono surround with @'.split(' '),
);

/**
 * What an audio track's own title adds to "English · Dolby TrueHD 7.1": "Atmos", "Commentary",
 * "Compatibility Track". Codec names, channel layouts, sample rates and bitrates, and the
 * language (as a name or a code) are already said, so they go.
 */
export function audioTitleExtra(title: string | null | undefined, lang: string, code: string | null | undefined): string | null {
  const own = new Set([lang.toLowerCase(), ...(code ? [code.toLowerCase()] : [])]);
  return titleExtra(
    title,
    (w) =>
      AUDIO_WORDS.has(w) ||
      own.has(w) ||
      // 5.1, 7.1-EX, DD+5.1, DDP5.1, 48, 640kbps, 24-bit (but not a year like 2015)
      /^(dd\+?|ddp|dts|ac-?3|e-?ac-?3)?\d\.\d(-ex)?$/.test(w) ||
      /^\d+(khz|kbps|kbs|k|-bit|bit)?$/.test(w) && !/^(19|20)\d\d$/.test(w) ||
      /^(khz|kbps|kbs|-bit|bit)$/.test(w),
  );
}

/** A title's parts ("SDH | Positional", "Dolby TrueHD / 7.1 / 48 kHz") without the words `drop` says are already shown. */
function titleExtra(title: string | null | undefined, drop: (lowerWord: string) => boolean): string | null {
  if (!title) return null;
  const rest = title
    .split(/\s*[|/,;()[\]]\s*|\s+-\s+/)
    .map((p) => p.trim().split(/\s+/).filter((w) => w && !drop(w.toLowerCase())).join(' '))
    .filter(Boolean);
  const out = rest.join(', ');
  return out && out.length <= 40 ? out : null;
}

function codecString(decision: Decision, video: MediaStream | undefined): string {
  const out: string[] = [];
  const v = decision.video;
  if (v) {
    if (v.action === 'transcode') {
      if (v.codec === 'hevc') out.push(v.hdr ? `hvc1.2.4.L${v.height > 1080 ? 153 : 123}.B0` : 'hvc1.1.6.L123.B0');
      else out.push(v.height > 1080 ? 'avc1.640033' : 'avc1.640029');
    } else if (v.codec === 'h264') {
      const prof = /high/i.test(video?.profile ?? '') ? 0x64 : /main/i.test(video?.profile ?? '') ? 0x4d : 0x42;
      const level = video?.level && video.level > 0 ? video.level : 41;
      out.push(`avc1.${prof.toString(16).padStart(2, '0')}00${level.toString(16).padStart(2, '0')}`);
    } else if (v.codec === 'hevc') {
      const ten = (video?.bitDepth ?? 8) > 8 || /main ?10/i.test(video?.profile ?? '');
      const level = video?.level && video.level > 0 ? video.level : 153;
      out.push(`hvc1.${ten ? 2 : 1}.${ten ? 4 : 6}.L${level}.B0`);
    } else if (v.codec === 'av1') {
      out.push(`av01.0.08M.${(video?.bitDepth ?? 8) > 8 ? '10' : '08'}`);
    } else if (v.codec === 'vp9') {
      out.push('vp09.00.40.08');
    }
  }
  const a = decision.audio;
  if (a) {
    const map: Record<string, string> = {
      aac: 'mp4a.40.2',
      ac3: 'ac-3',
      eac3: 'ec-3',
      opus: 'Opus',
      flac: 'fLaC',
      mp3: 'mp4a.40.34',
      alac: 'alac',
    };
    out.push(map[String(a.codec)] ?? 'mp4a.40.2');
  }
  return out.join(',');
}

export class PlaybackManager {
  private sessions = new Map<string, Session>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly ctx: Ctx) {}

  private get root(): string {
    return path.join(cacheRoot(this.ctx), 'transcode');
  }

  start(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
    fs.mkdirSync(this.root, { recursive: true });
    this.timer = setInterval(() => this.sweep(), 10_000);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const s of this.sessions.values()) this.destroy(s, 'shutdown');
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  touch(s: Session): void {
    s.lastActivity = Date.now();
  }

  /** How many are watching now (a session fetched video in the last minute). */
  watchingCount(now = Date.now()): number {
    let n = 0;
    for (const s of this.sessions.values()) if (now - s.lastActivity < 60_000) n++;
    return n;
  }

  /** Someone is watching: a session fetched video in the last minute. */
  isBusy(now = Date.now()): boolean {
    for (const s of this.sessions.values()) if (now - s.lastActivity < 60_000) return true;
    return false;
  }

  cacheBytes(): number {
    let n = 0;
    for (const s of this.sessions.values()) n += s.transcoder?.dirSize() ?? 0;
    return n;
  }

  activeTranscodes(excluding?: string | ((s: Session) => boolean), now = Date.now()): number {
    const skip = typeof excluding === 'function' ? excluding : (s: Session) => s.id === excluding;
    let n = 0;
    for (const s of this.sessions.values()) {
      if (skip(s) || s.decision.mode !== 'transcode') continue;
      const heardFrom = Math.max(s.lastActivity, s.transcoder?.lastRequestAt ?? 0);
      if (s.transcoder?.running || now - heardFrom < SLOT_HOLD_MS) n++;
    }
    return n;
  }

  /**
   * Sessions a new request from this user/device replaces: the explicit replaceSessionId,
   * plus anything else still open on the same device. One device plays one stream at a
   * time, so a closed tab, a killed PWA or a track switch never strands a transcode slot.
   */
  private supersededBy(userId: number, deviceId: string | null | undefined, replaceSessionId: string | undefined): Session[] {
    const out: Session[] = [];
    for (const s of this.sessions.values()) {
      if (s.userId !== userId) continue;
      if (s.id === replaceSessionId || (deviceId && s.deviceId === deviceId)) out.push(s);
    }
    return out;
  }

  /** Validate that a file lies within one of its library's roots, following links (as the scanner does). */
  assertInLibrary(file: MediaFile): void {
    const lib = this.ctx.db.select().from(libraries).where(eq(libraries.id, file.libraryId)).get();
    if (!lib || !isInsideRoots(lib.paths, file.path)) throw new HttpError(403, 'forbidden_path', 'File is outside the library roots');
  }

  pickFile(item: Item, fileId?: number): MediaFile {
    const files = this.ctx.db
      .select()
      .from(mediaFiles)
      .where(and(eq(mediaFiles.itemId, item.id), isNull(mediaFiles.missingSince)))
      .all();
    // Multi-episode files are attached to the first episode of the range.
    let candidates = files;
    if (candidates.length === 0 && item.kind === 'episode' && item.showId != null) {
      const siblings = this.ctx.db
        .select()
        .from(items)
        .where(and(eq(items.showId, item.showId), eq(items.seasonNumber, item.seasonNumber ?? -1)))
        .all()
        .filter((e) => e.episodeEnd != null && (e.episodeNumber ?? 0) <= (item.episodeNumber ?? 0) && (e.episodeEnd ?? 0) >= (item.episodeNumber ?? 0));
      if (siblings.length) {
        candidates = this.ctx.db
          .select()
          .from(mediaFiles)
          .where(and(inArray(mediaFiles.itemId, siblings.map((s) => s.id)), isNull(mediaFiles.missingSince)))
          .all();
      }
    }
    // The biggest copy that has been read. A bigger copy that couldn't be read (often an unfinished
    // download, all zeros) or hasn't been read yet must not hide a good one next to it, and a copy
    // too small for its running time (cut short) comes after a whole one.
    const readable = (f: MediaFile) => (f.probeState === 'done' ? (looksIncomplete(f) ? 1 : 0) : f.probeState === 'pending' ? 2 : 3);
    const chosen = fileId
      ? candidates.find((f) => f.id === fileId)
      : candidates.sort((a, b) => readable(a) - readable(b) || (b.size ?? 0) - (a.size ?? 0))[0];
    if (!chosen) throw new HttpError(404, 'no_file', 'No playable file for this item');
    if (chosen.probeState === 'failed') throw new HttpError(409, 'unreadable', 'This file could not be read: it may be damaged or an unfinished download');
    if (chosen.probeState !== 'done') throw new HttpError(409, 'not_probed', 'This file has not been analysed yet');
    return chosen;
  }

  /**
   * `opts.viewer` is who Now Playing shows (a linked friend's name and server); `opts.localNetwork`
   * makes Auto quality mean Original for viewers at home or on the tailnet.
   */
  async createSession(
    user: AuthUser,
    input: CreateSessionInput,
    client: string,
    opts: { viewer?: string; localNetwork?: boolean } = {},
  ): Promise<PlaybackSession> {
    const item = this.ctx.db.select().from(items).where(eq(items.id, input.itemId)).get();
    if (!item || !viewerOf(this.ctx, user.id).canSee({ item: item.id })) throw new HttpError(404, 'not_found', 'Item not found');
    if (item.kind !== 'movie' && item.kind !== 'episode') throw new HttpError(400, 'not_playable', 'Pick a film or an episode');
    const file = this.pickFile(item, input.fileId);
    this.assertInLibrary(file);
    if (!fs.existsSync(file.path)) throw new HttpError(410, 'file_missing', 'The media file is missing on disk');
    // Still downloading: only once the rest will arrive before playback catches up.
    const downloading = this.ctx.downloads?.watchCheck(file.path) ?? null;
    if (downloading && !downloading.canWatch) throw new HttpError(409, 'still_downloading', downloading.note ?? 'This is still downloading');
    const streams = this.ctx.db.select().from(mediaStreams).where(eq(mediaStreams.fileId, file.id)).all();

    let keyframes = file.keyframes;
    const container = normalizeContainer(file.container ?? '', streams.map(streamToProbed));
    if (!downloading && (!keyframes || keyframes.length < 2) && (container === 'mkv' || container === 'mp4' || container === 'webm' || container === 'mov')) {
      keyframes = await extractKeyframes(file.path, file.duration ?? 0, this.ctx.config.ffprobePath);
      if (keyframes) this.ctx.db.update(mediaFiles).set({ keyframes }).where(eq(mediaFiles.id, file.id)).run();
    }
    const probed: ProbedFile = {
      id: file.id,
      container: file.container ?? '',
      durationS: file.duration ?? 0,
      bitrate: file.bitrate,
      streams: streams.map(streamToProbed),
      hasKeyframeIndex: (keyframes?.length ?? 0) >= 2,
      path: file.path,
    };

    // A series choice ("subtitles on for this show") beats the user's default for its episodes.
    const prefs = prefsForItem(this.ctx, user.id, item.kind === 'episode' ? item.showId : null);
    const settings = this.ctx.settings.get();
    // No explicit start (Continue Watching, Resume, Up Next): carry on from the saved position.
    const saved = this.ctx.db.select().from(userItemState).where(and(eq(userItemState.userId, user.id), eq(userItemState.itemId, item.id))).get();
    // From a playlist, the playlist's own progress decides where it carries on.
    const requestedStartS =
      input.startS ??
      (input.playlistId ? playlistResumePosition(this.ctx, user.id, input.playlistId, item.id) : resumePositionFor(saved, probed.durationS, settings.markWatchedPercent));
    const audio =
      input.audioStreamId != null
        ? (probed.streams.find((s) => s.id === input.audioStreamId && s.type === 'audio') ?? null)
        : chooseAudioTrack(probed.streams, prefs.audioLanguage);
    const subtitle =
      input.subtitleStreamId === undefined
        ? chooseSubtitleTrack(probed.streams, audio, prefs.subtitleMode, prefs.subtitleLanguage, prefs.audioLanguage)
        : input.subtitleStreamId === null
          ? null
          : (probed.streams.find((s) => s.id === input.subtitleStreamId && s.type === 'subtitle') ?? null);

    const quality: QualityId = input.quality ?? prefs.quality ?? settings.defaultRemoteQuality;
    const localOriginal = opts.localNetwork && (!input.measuredBps || !probed.bitrate || input.measuredBps >= probed.bitrate * 1.1);
    const resolvedQuality = quality === 'auto' ? (localOriginal ? 'original' : autoQuality(input.measuredBps, probed.bitrate)) : quality;
    await this.ctx.hw.ready();
    const decision = decidePlayback(probed, input.profile, {
      maxBitrate: qualityBitrate(resolvedQuality),
      audioStreamId: audio?.id ?? null,
      subtitleStreamId: subtitle?.id ?? null,
      hw: this.ctx.hw.caps(),
      hwEnabled: settings.hardwareAcceleration,
      toneMapping: settings.hdrToneMapping,
    });

    const superseded = this.supersededBy(user.id, input.deviceId, input.replaceSessionId);
    if (decision.mode === 'transcode' && this.activeTranscodes((s) => superseded.includes(s)) >= settings.maxTranscodes) {
      throw new HttpError(503, 'transcode_limit', `All ${settings.maxTranscodes} transcode slots are busy. Try Original quality or stop another stream.`);
    }
    for (const old of superseded) this.destroy(old, old.id === input.replaceSessionId ? 'replaced' : 'superseded on this device');

    const id = crypto.randomBytes(16).toString('hex');
    const plan =
      decision.mode === 'direct'
        ? null
        : decision.mode === 'remux'
          ? planKeyframeSegments(keyframes ?? [], probed.durationS, TARGET_SEGMENT_S)
          : planFixedSegments(probed.durationS, TARGET_SEGMENT_S);
    // HLS starts at the beginning of the segment that holds the start point. A start on (or
    // just before) a boundary made hls.js load the previous segment, whose last frame ends a
    // little short of the boundary, and wait at "seeking" forever.
    const startS = plan ? hlsStartS(plan.starts, requestedStartS) : requestedStartS;
    const session: Session = {
      id,
      userId: user.id,
      username: opts.viewer ?? user.username,
      itemId: item.id,
      file,
      streams,
      probed,
      decision,
      quality,
      resolvedQuality,
      plan,
      dir: path.join(this.root, id),
      transcoder: null,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      positionS: startS,
      client,
      deviceId: input.deviceId ?? null,
      hwFallback: null,
      subRuns: new Map(),
    };
    if (plan) session.transcoder = this.makeTranscoder(session);
    // Free the disk for the viewer: thumbnail and intro jobs read whole files.
    this.ctx.jobs.yieldRunning(DISK_HEAVY_JOBS);
    this.sessions.set(id, session);
    this.ctx.log.info(
      { sid: id, item: item.id, file: file.path, mode: decision.mode, summary: decision.summary, reasons: decision.reasons.map((r) => r.message) },
      'playback session created',
    );

    // Warm up: start producing from the resume point immediately.
    if (session.transcoder && plan) {
      const startSeg = Math.max(0, plan.starts.findLastIndex((s) => s <= startS + 1e-6));
      void session.transcoder.getSegment(startSeg).catch(() => undefined);
    }
    // Pre-extract text subtitles for HLS renditions / sidecars in the background.
    return this.describe(session, user.id);
  }

  private makeTranscoder(s: Session): Transcoder {
    const settings = this.ctx.settings.get();
    const video = s.probed.streams.find((x) => x.type === 'video' && !x.external);
    const burnStream =
      s.decision.subtitle.delivery === 'burn' && s.decision.subtitle.streamId != null
        ? s.streams.find((x) => x.id === s.decision.subtitle.streamId)
        : null;
    return new Transcoder({
      dir: s.dir,
      plan: s.plan!,
      ffmpegPath: this.ctx.config.ffmpegPath,
      log: this.ctx.log.child({ mod: 'transcode', sid: s.id }),
      usesGpu: s.decision.video?.action === 'transcode' && s.decision.video.encoder.includes('nvenc'),
      onFallback: (reason) => {
        s.hwFallback = reason;
      },
      buildArgs: (seg, forceCpu) => {
        const startS = s.plan!.starts[seg] ?? 0;
        s.subRuns.set(seg, runSeekS(startS, s.decision.video?.action === 'transcode'));
        const subDir = path.join(s.dir, 'subs');
        fs.mkdirSync(subDir, { recursive: true });
        const textSubtitles = s.streams
          .filter((x) => x.type === 'subtitle' && !x.externalPath && isTextSubtitle(x.codec) && x.id !== burnStream?.id)
          .map((x) => ({ index: x.idx, out: path.join(subDir, `${x.id}.${seg}.vtt`) }));
        return buildHlsCommand({
          input: this.ctx.downloads?.inputFor(s.file.path) ?? s.file.path,
          startS: s.plan!.starts[seg] ?? 0,
          segmentS: TARGET_SEGMENT_S,
          decision: s.decision,
          videoIndex: video?.index ?? 0,
          sourceHdr: video?.hdr ?? null,
          sourceFps: video?.fps ?? null,
          forceCpu,
          preset: settings.encoderPreset,
          toneMap: settings.toneMapping,
          burn: burnStream ? (burnStream.externalPath ? { path: utf8Sidecar(this.ctx, burnStream) } : { index: burnStream.idx }) : null,
          textSubtitles,
        }).argv();
      },
    });
  }

  /**
   * WebVTT for [from, to) of an embedded text subtitle, from the transcoder's side output,
   * when a run has already passed that stretch; null otherwise (extract it instead).
   */
  /** Whether the running transcoder will reach `from` (its current run started at or before it). */
  sessionVttComing(s: Session, from: number): boolean {
    const t = s.transcoder;
    const plan = s.plan;
    if (!t?.running || !plan) return false;
    const seg = Math.max(0, plan.starts.findLastIndex((st) => st <= from + 1e-6));
    const current = t.runs.at(-1);
    return !!current && current.startSeg <= seg;
  }

  sessionVttChunk(s: Session, streamId: number, from: number, to: number): string | null {
    const t = s.transcoder;
    const plan = s.plan;
    if (!t || !plan) return null;
    const segAt = (x: number) => Math.max(0, plan.starts.findLastIndex((st) => st <= x + 1e-6));
    const last = plan.starts.length - 1;
    const a = segAt(from);
    // A run that has written the video through `to` has read the subtitle packets up to there too.
    const b = Math.min(last, segAt(Math.max(from, Math.min(to, s.probed.durationS) - 0.001)));
    const run = [...t.runs].reverse().find((r) => r.startSeg <= a && r.lastSeg >= b);
    if (!run) return null;
    const file = path.join(s.dir, 'subs', `${streamId}.${run.startSeg}.vtt`);
    if (!fs.existsSync(file)) return null;
    return sliceVtt(fs.readFileSync(file, 'utf8'), from, to, s.subRuns.get(run.startSeg) ?? plan.starts[run.startSeg] ?? 0);
  }

  describe(s: Session, userId: number): PlaybackSession {
    const summaries = loadItemSummaries(this.ctx, userId, [s.itemId]);
    const kind = this.ctx.db.select({ kind: items.kind }).from(items).where(eq(items.id, s.itemId)).get()?.kind;
    // The next episode, or for a film the next one in its collection.
    const nextId = kind === 'episode' ? nextEpisodeId(this.ctx, s.itemId) : kind === 'movie' ? nextFilmId(this.ctx, s.itemId) : null;
    const nextSummary = nextId ? (loadItemSummaries(this.ctx, userId, [nextId]).get(nextId) ?? this.fallbackSummary(nextId)) : null;
    const audioTracks: TrackOption[] = s.streams
      .filter((x) => x.type === 'audio')
      .map((x) => this.trackOption(x));
    const subtitleTracks: TrackOption[] = s.streams
      .filter((x) => x.type === 'subtitle' && (isTextSubtitle(x.codec) || isImageSubtitle(x.codec)))
      .map((x) => this.trackOption(x));
    const base = `/api/stream/${s.id}`;
    const textSubs = s.streams.filter((x) => x.type === 'subtitle' && isTextSubtitle(x.codec));
    const subtitles: SubtitleDelivery[] =
      s.decision.mode === 'direct'
        ? textSubs.map((x) => ({
            streamId: x.id,
            label: trackLabel(x),
            language: toBcp47(x.language),
            vttUrl: `${base}/subs/${x.id}.vtt`,
            assUrl: isAssCodec(x.codec) ? `${base}/subs/${x.id}.ass` : null,
            forced: x.isForced,
            default: x.id === s.decision.subtitle.streamId,
          }))
        : textSubs.map((x) => ({
            streamId: x.id,
            label: trackLabel(x),
            language: toBcp47(x.language),
            vttUrl: null,
            assUrl: isAssCodec(x.codec) ? `${base}/subs/${x.id}.ass` : null,
            forced: x.isForced,
            default: x.id === s.decision.subtitle.streamId,
          }));
    const chapters: Chapter[] = s.file.chapters ?? [];
    const creditsChapter = chapters.find((c) => /credit/i.test(c.title ?? ''));
    const credits = s.file.credits ?? null;
    return {
      sessionId: s.id,
      itemId: s.itemId,
      fileId: s.file.id,
      mode: s.decision.mode,
      streamType: s.decision.mode === 'direct' ? 'direct' : 'hls',
      url: s.decision.mode === 'direct' ? `${base}/direct` : `${base}/master.m3u8`,
      durationS: s.probed.durationS,
      startS: s.positionS,
      decision: s.decision,
      reasons: s.decision.reasons,
      quality: s.quality,
      resolvedQuality: s.resolvedQuality,
      audioTracks,
      subtitleTracks,
      selectedAudioId: s.decision.audio?.streamId ?? null,
      selectedSubtitleId: s.decision.subtitle.streamId,
      subtitles,
      chapters,
      trickplay: this.trickplay(s.file),
      creditsStartS: creditsChapter ? creditsChapter.start : (credits?.start ?? null),
      credits: credits ? { start: credits.start, scenes: credits.scenes } : null,
      pictureArea: s.file.pictureArea ?? null,
      fontsUrl: `${base}/fonts`,
      videoFps: s.streams.find((x) => x.type === 'video')?.fps ?? null,
      subtitleTimings: timingsFor(this.ctx, s.file.id, s.streams),
      intro: s.file.intro && s.file.intro.end > s.file.intro.start ? { start: s.file.intro.start, end: s.file.intro.end } : null,
      recap: s.file.recap && s.file.recap.end > s.file.recap.start ? { start: s.file.recap.start, end: s.file.recap.end } : null,
      item: summaries.get(s.itemId) ?? this.fallbackSummary(s.itemId),
      next: nextSummary,
    };
  }

  private trackOption(x: MediaStream): TrackOption {
    return {
      streamId: x.id,
      label: trackLabel(x),
      language: x.language,
      codec: x.codec,
      channels: x.channels,
      isDefault: x.isDefault,
      isForced: x.isForced,
      isSdh: x.isSdh,
      external: x.externalPath != null,
      imageBased: isImageSubtitle(x.codec),
      streamIndex: x.externalPath != null ? null : x.idx,
    };
  }

  private trickplay(file: MediaFile): TrickplayInfo | null {
    const t = file.trickplay;
    if (!t) return null;
    return {
      intervalS: t.intervalS,
      tileWidth: t.tileWidth,
      tileHeight: t.tileHeight,
      columns: t.columns,
      rows: t.rows,
      count: t.count,
      urlTemplate: `/api/files/${file.id}/trickplay/{index}.jpg`,
    };
  }

  /** Minimal summary when the DTO layer can't provide one. */
  private fallbackSummary(itemId: number): ItemSummary {
    const it = this.ctx.db.select().from(items).where(eq(items.id, itemId)).get();
    return {
      id: itemId,
      kind: it?.kind ?? 'movie',
      libraryId: it?.libraryId ?? 0,
      title: it?.title ?? 'Unknown',
      year: it?.year ?? null,
      sortTitle: it?.sortTitle ?? '',
      poster: null,
      backdrop: null,
      still: null,
      logo: null,
      runtimeMin: it?.runtimeMin ?? null,
      rating: it?.rating ?? null,
      certification: it?.certification ?? null,
      genres: it?.genres ?? [],
      overview: it?.overview ?? null,
      addedAt: it?.addedAt ?? new Date().toISOString(),
      isNew: false,
      inWatchlist: false,
      state: null,
      unwatchedCount: null,
      episodeCount: null,
      showId: it?.showId ?? null,
      showTitle: null,
      seasonNumber: it?.seasonNumber ?? null,
      episodeNumber: it?.episodeNumber ?? null,
      episodeEnd: it?.episodeEnd ?? null,
      airDate: it?.releaseDate ?? null,
      resolution: null,
      hdr: null,
    };
  }

  masterPlaylist(s: Session): string {
    const d = s.decision;
    const video = s.streams.find((x) => x.type === 'video');
    const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
    const textSubs = s.streams.filter((x) => x.type === 'subtitle' && isTextSubtitle(x.codec));
    const selectedId = d.subtitle.delivery === 'hls' ? d.subtitle.streamId : null;
    for (const sub of textSubs) {
      const name = trackLabel(sub).replace(/"/g, "'");
      const attrs = [
        'TYPE=SUBTITLES',
        'GROUP-ID="subs"',
        `NAME="${name}"`,
        `LANGUAGE="${toBcp47(sub.language)}"`,
        `DEFAULT=${sub.id === selectedId ? 'YES' : 'NO'}`,
        `AUTOSELECT=${sub.id === selectedId || sub.isForced ? 'YES' : 'NO'}`,
        `FORCED=${sub.isForced ? 'YES' : 'NO'}`,
      ];
      if (sub.isSdh) attrs.push('CHARACTERISTICS="public.accessibility.transcribes-spoken-dialog,public.accessibility.describes-music-and-sound"');
      attrs.push(`URI="subs/${sub.id}.m3u8"`);
      lines.push(`#EXT-X-MEDIA:${attrs.join(',')}`);
    }
    const bw = Math.round((d.targetBitrate ?? s.probed.bitrate ?? 8_000_000) * 1.1);
    const w = d.video?.width || video?.width || 1920;
    const h = d.video?.height || video?.height || 1080;
    const inf = [`BANDWIDTH=${bw}`, `AVERAGE-BANDWIDTH=${Math.round(bw / 1.1)}`, `CODECS="${codecString(d, video)}"`, `RESOLUTION=${w}x${h}`];
    if (video?.fps) inf.push(`FRAME-RATE=${video.fps.toFixed(3)}`);
    if (d.video?.hdr) inf.push(`VIDEO-RANGE=${video?.hdr === 'hlg' ? 'HLG' : 'PQ'}`);
    else inf.push('VIDEO-RANGE=SDR');
    if (textSubs.length) inf.push('SUBTITLES="subs"');
    lines.push(`#EXT-X-STREAM-INF:${inf.join(',')}`, 'video.m3u8', '');
    return lines.join('\n');
  }

  mediaPlaylist(s: Session): string {
    if (!s.plan) throw new HttpError(400, 'not_hls', 'Session is direct play');
    return buildMediaPlaylist(s.plan, { initUri: 'init.mp4', segmentUri: (i) => `seg/${i}.m4s` });
  }

  async stopSession(id: string, reason: string): Promise<boolean> {
    const s = this.sessions.get(id);
    if (!s) return false;
    this.destroy(s, reason);
    return true;
  }

  stopForUser(id: string, userId: number, reason: string): boolean {
    const s = this.sessions.get(id);
    if (!s || s.userId !== userId) return false;
    this.destroy(s, reason);
    return true;
  }

  private destroy(s: Session, reason: string): void {
    s.transcoder?.stop();
    this.sessions.delete(s.id);
    fs.rm(s.dir, { recursive: true, force: true }, () => undefined);
    this.ctx.log.info({ sid: s.id, reason }, 'playback session ended');
    this.ctx.events.publish(s.userId, { type: 'stream-ended', sessionId: s.id, reason });
  }

  private sweep(): void {
    const now = Date.now();
    for (const s of this.sessions.values()) {
      const t = s.transcoder;
      if (t?.running && now - t.lastRequestAt > IDLE_KILL_MS) {
        this.ctx.log.info({ sid: s.id }, 'no segment requests for 60s; stopping ffmpeg');
        t.stopProcess();
      }
      if (now - s.lastActivity > SESSION_TTL_MS && (!t || now - t.lastRequestAt > SESSION_TTL_MS)) this.destroy(s, 'idle');
    }
    // Enforce the transcode cache limit by evicting the least recently used idle sessions.
    const limit = this.ctx.settings.get().cacheLimitGb * 1024 ** 3;
    let total = this.cacheBytes();
    if (total > limit) {
      const idle = [...this.sessions.values()].filter((s) => !s.transcoder?.running).sort((a, b) => a.lastActivity - b.lastActivity);
      for (const s of idle) {
        if (total <= limit) break;
        total -= s.transcoder?.dirSize() ?? 0;
        this.destroy(s, 'cache-limit');
      }
    }
  }

  listStats(): StreamStats[] {
    return [...this.sessions.values()].map((s) => {
      const d = s.decision;
      const v = s.streams.find((x) => x.type === 'video');
      const a = d.audio ? s.streams.find((x) => x.id === d.audio!.streamId) : undefined;
      const t = s.transcoder;
      const idleFor = Date.now() - Math.max(s.lastActivity, t?.lastRequestAt ?? 0);
      return {
        sessionId: s.id,
        userId: s.userId,
        username: s.username,
        item: loadItemSummaries(this.ctx, s.userId, [s.itemId]).get(s.itemId) ?? this.fallbackSummary(s.itemId),
        mode: d.mode,
        summary: d.summary,
        reasons: d.reasons,
        hw: t?.usingGpu ?? false,
        hwFallback: s.hwFallback,
        sourceVideo: v ? `${friendlyCodec(v.codec)} ${resolutionLabel(v.width, v.height)}${v.hdr && v.hdr !== 'sdr' ? ` ${v.hdr.toUpperCase()}` : ''}` : '—',
        targetVideo: d.video ? (d.video.action === 'copy' ? 'Copy' : `${friendlyCodec(d.video.codec)} ${d.video.width}×${d.video.height}${d.video.toneMap ? ' (tone-mapped)' : ''}${d.video.deinterlace ? ' (deinterlaced)' : ''}`) : '—',
        sourceAudio: a ? `${friendlyCodec(a.codec, a.profile)} ${channelLabel(a.channels)}` : '—',
        targetAudio: d.audio ? (d.audio.action === 'copy' ? 'Copy' : `${friendlyCodec(d.audio.codec)} ${channelLabel(d.audio.channels)}`) : '—',
        resolution: d.video ? `${d.video.width}×${d.video.height}` : '—',
        bitrate: d.targetBitrate,
        positionS: s.positionS,
        state: idleFor > 30_000 ? 'idle' : t?.running || d.mode === 'direct' ? 'playing' : 'paused',
        transcoding: t?.running ?? false,
        segmentsReady: t?.segmentsReady ?? 0,
        encodeFps: t?.fps ?? null,
        speed: t?.speed ?? null,
        startedAt: new Date(s.createdAt).toISOString(),
        client: s.client,
      };
    });
  }
}

/** Start of the HLS segment containing `startS` (a hair of tolerance for float noise). */
export function hlsStartS(starts: readonly number[], startS: number): number {
  if (!(startS > 0) || !starts.length) return 0;
  const i = starts.findLastIndex((s) => s <= startS + 1e-3);
  return Math.max(0, starts[Math.max(0, i)] ?? 0);
}
