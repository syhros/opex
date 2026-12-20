/**
 * Per-session segment producer (ADR 0002): runs ffmpeg → fMP4 on stdout →
 * splits fragments into planned HLS segments on disk, rewriting tfdt so
 * every segment carries absolute timestamps regardless of where ffmpeg
 * (re)started. Handles on-demand restarts for seeks, read-ahead throttling
 * via stdout backpressure, and GPU → CPU fallback.
 */
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import type { SegmentPlan } from '@opex/shared';
import type { Logger } from 'pino';
import { Fmp4Parser, fragmentPts, rewriteFragment, type Fragment, type TrackInfo } from './fmp4';
import { startMediaTool } from './mediaTool';

export interface TranscoderOptions {
  dir: string;
  plan: SegmentPlan;
  ffmpegPath: string;
  log: Logger;
  /** Build argv for a run starting at segment `seg`. */
  buildArgs(seg: number, forceCpu: boolean): string[];
  /** Whether the decision uses the GPU (so a failure can fall back to CPU). */
  usesGpu: boolean;
  /** Segments ahead of the newest request before backpressure pauses ffmpeg. */
  maxAhead?: number;
  /** Requests this far beyond the encoder position trigger a restart instead of waiting. */
  restartThreshold?: number;
  segmentTimeoutMs?: number;
  onFallback?(reason: string): void;
}

interface Waiter {
  resolve(p: string): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
}

interface Run {
  proc: ChildProcessByStdio<null, Readable, Readable>;
  startSeg: number;
  /** Segment currently being filled. */
  cur: number;
  parts: Buffer[];
  tracks: TrackInfo[];
  offsets: Map<number, number>;
  /** Seconds added to every track's timestamps this run (set on the first fragment). */
  shiftS: number | null;
  fragCount: number;
  gotFragment: boolean;
  killed: boolean;
  forceCpu: boolean;
  stderrTail: string;
  argv: string[];
  paused: boolean;
  /** Segments this run has passed through (its subtitle side-outputs cover them). */
  coverage: { startSeg: number; lastSeg: number };
}

const EPS = 0.08;

/** ffmpeg ran from this point and produced nothing: the file can't be read there (damaged, or a download with holes). */
export class UnreadableError extends Error {
  constructor() {
    super('The file can’t be read from this point. It may be damaged, or not fully downloaded.');
    this.name = 'UnreadableError';
  }
}

export class Transcoder {
  private produced = new Set<number>();
  /** Segments a finished run started at without producing anything: asking again won't help. */
  private unreadable = new Set<number>();
  /** Every ffmpeg run and how far it got, oldest first. */
  readonly runs: { startSeg: number; lastSeg: number }[] = [];
  private waiters = new Map<number, Waiter[]>();
  private initWaiters: Waiter[] = [];
  private initReady = false;
  private run: Run | null = null;
  private forceCpu = false;
  private lastRequested = 0;
  private stopped = false;
  private writing = Promise.resolve();
  /** Bytes of init + segments written to `dir` (kept as they're written, never re-stat'd). */
  private bytesWritten = 0;
  fallbackReason: string | null = null;
  lastError: string | null = null;
  fps: number | null = null;
  speed: number | null = null;
  lastRequestAt = Date.now();

  constructor(private readonly o: TranscoderOptions) {
    fs.mkdirSync(o.dir, { recursive: true });
  }

  get running(): boolean {
    return this.run !== null && !this.run.killed;
  }
  get segmentsReady(): number {
    return this.produced.size;
  }
  get usingGpu(): boolean {
    return this.o.usesGpu && !this.forceCpu;
  }

  segPath(n: number): string {
    return path.join(this.o.dir, `${n}.m4s`);
  }
  get initPath(): string {
    return path.join(this.o.dir, 'init.mp4');
  }

  async getInit(): Promise<string> {
    if (this.initReady) return this.initPath;
    if (this.stopped) throw new Error('session stopped');
    if (!this.run) this.start(this.lastRequested);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for init segment')), this.o.segmentTimeoutMs ?? 90_000);
      this.initWaiters.push({ resolve, reject, timer });
    });
  }

  async getSegment(n: number): Promise<string> {
    if (this.stopped) throw new Error('session stopped');
    if (n < 0 || n >= this.o.plan.starts.length) throw new Error(`segment ${n} out of range`);
    this.lastRequestAt = Date.now();
    this.lastRequested = n;
    if (!this.produced.has(n) && this.unreadable.has(n)) throw new UnreadableError();
    if (this.produced.has(n)) {
      this.maybeResume();
      // Pre-start production of what comes next if the encoder isn't running.
      if (!this.run && n + 1 < this.o.plan.starts.length && !this.produced.has(n + 1)) this.start(n + 1);
      return this.segPath(n);
    }
    const r = this.run;
    const threshold = this.o.restartThreshold ?? 6;
    if (!r || n < r.startSeg || n > r.cur + threshold) {
      this.start(n);
    } else {
      this.maybeResume();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.removeWaiter(n, w);
        reject(new Error(`timed out waiting for segment ${n}`));
      }, this.o.segmentTimeoutMs ?? 90_000);
      const w: Waiter = { resolve, reject, timer };
      const list = this.waiters.get(n) ?? [];
      list.push(w);
      this.waiters.set(n, list);
    });
  }

  /** Kill ffmpeg but keep produced segments (idle / paused clients). */
  stopProcess(): void {
    if (this.run) {
      this.run.killed = true;
      this.run.proc.kill('SIGKILL');
      this.run = null;
    }
  }

  /** Kill everything and fail pending requests. */
  stop(): void {
    this.stopped = true;
    this.stopProcess();
    for (const [, list] of this.waiters) for (const w of list) this.failWaiter(w, new Error('session stopped'));
    this.waiters.clear();
    for (const w of this.initWaiters) this.failWaiter(w, new Error('session stopped'));
    this.initWaiters = [];
  }

  private removeWaiter(n: number, w: Waiter): void {
    const list = this.waiters.get(n);
    if (!list) return;
    const i = list.indexOf(w);
    if (i >= 0) list.splice(i, 1);
  }

  private failWaiter(w: Waiter, e: Error): void {
    clearTimeout(w.timer);
    w.reject(e);
  }

  private maybeResume(): void {
    const r = this.run;
    if (r?.paused && r.cur <= this.lastRequested + Math.floor((this.o.maxAhead ?? 40) / 2)) {
      r.paused = false;
      r.proc.stdout.resume();
    }
  }

  private start(seg: number): void {
    this.stopProcess();
    const argv = this.o.buildArgs(seg, this.forceCpu);
    const log = this.o.log;
    log.info({ seg, startS: this.o.plan.starts[seg], cpu: this.forceCpu, cmd: [this.o.ffmpegPath, ...argv].join(' ') }, 'ffmpeg start');
    const proc = startMediaTool(this.o.ffmpegPath, argv);
    const run: Run = {
      proc,
      startSeg: seg,
      cur: seg,
      parts: [],
      tracks: [],
      offsets: new Map(),
      shiftS: null,
      fragCount: 0,
      gotFragment: false,
      killed: false,
      forceCpu: this.forceCpu,
      stderrTail: '',
      argv,
      paused: false,
      coverage: { startSeg: seg, lastSeg: seg - 1 },
    };
    this.runs.push(run.coverage);
    this.run = run;
    const parser = new Fmp4Parser({
      onInit: (init, tracks) => {
        run.tracks = tracks;
        if (!this.initReady) {
          fs.writeFileSync(this.initPath, init);
          this.bytesWritten += init.length;
          this.initReady = true;
          for (const w of this.initWaiters) {
            clearTimeout(w.timer);
            w.resolve(this.initPath);
          }
          this.initWaiters = [];
        }
      },
      onFragment: (f) => this.onFragment(run, f),
    });
    proc.stdout.on('data', (chunk: Buffer) => {
      if (run.killed) return;
      try {
        parser.push(chunk);
      } catch (err) {
        log.error({ err }, 'fmp4 parse error');
        this.stopProcess();
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (s: string) => {
      run.stderrTail = (run.stderrTail + s).slice(-8000);
      const fps = /fps=\s*([\d.]+)/.exec(s);
      const speed = /speed=\s*([\d.]+)x/.exec(s);
      if (fps) this.fps = Number(fps[1]);
      if (speed) this.speed = Number(speed[1]);
    });
    proc.on('error', (err) => {
      log.error({ err }, 'ffmpeg spawn error');
      this.lastError = String(err);
    });
    proc.on('close', (code, signal) => this.onClose(run, code, signal));
  }

  private onFragment(run: Run, f: Fragment): void {
    if (run.killed) return;
    const plan = this.o.plan;
    const video = run.tracks.find((t) => t.handler === 'vide');
    // One shift for the whole run, so the first presented video frame lands on its planned
    // segment start and every other track moves by the same time. Snapping each track to
    // the start on its own threw away the audio's offset from the video on every restart,
    // so after a seek or two the sound (and the subtitles, timed to the picture) drifted.
    if (run.shiftS === null) {
      run.shiftS = runShift(f, run.tracks, plan.starts[run.startSeg] ?? 0);
      // The first frame should be the planned keyframe, a moment before ffmpeg's time 0 (see
      // runSeekS). Far before it, the seek landed on an earlier keyframe: the run's segments
      // then hold the wrong part of the file. Worth knowing in the log.
      const first = video && f.trafs.find((x) => x.trackId === video.id);
      if (first && video.timescale && (video.editStart ?? 0) - (first.baseDecodeTime + first.firstCto) > video.timescale) {
        this.o.log.warn({ seg: run.startSeg, earlyS: ((video.editStart ?? 0) - first.baseDecodeTime - first.firstCto) / video.timescale }, 'ffmpeg started before the planned keyframe');
      }
    }
    for (const t of f.trafs) {
      if (run.offsets.has(t.trackId)) continue;
      const track = run.tracks.find((x) => x.id === t.trackId);
      if (!track?.timescale || run.shiftS === null) continue;
      run.offsets.set(t.trackId, Math.round(run.shiftS * track.timescale));
    }
    run.fragCount++;
    const seqBase = run.cur * 1000 + (run.fragCount % 1000);
    if (!rewriteFragment(f, run.offsets, seqBase)) {
      this.o.log.warn({ seg: run.cur }, 'tfdt rewrite overflow/underflow');
    }
    run.gotFragment = true;
    const t = video ? fragmentPts(f, video) : null;
    if (t !== null) {
      while (run.cur + 1 < plan.starts.length && t >= plan.starts[run.cur + 1]! - EPS) {
        this.finalize(run);
        run.cur++;
      }
    }
    run.parts.push(f.data);
    // Backpressure: stop reading when far ahead of the newest request.
    if (!run.paused && run.cur > this.lastRequested + (this.o.maxAhead ?? 40)) {
      run.paused = true;
      run.proc.stdout.pause();
    }
  }

  private finalize(run: Run): void {
    const n = run.cur;
    const parts = run.parts;
    run.parts = [];
    if (parts.length === 0) return;
    run.coverage.lastSeg = Math.max(run.coverage.lastSeg, n);
    if (this.produced.has(n)) return; // already produced by an earlier run
    const file = this.segPath(n);
    const data = Buffer.concat(parts);
    this.writing = this.writing.then(async () => {
      await fs.promises.writeFile(`${file}.tmp`, data);
      await fs.promises.rename(`${file}.tmp`, file);
      if (!this.produced.has(n)) this.bytesWritten += data.length;
      this.produced.add(n);
      const list = this.waiters.get(n);
      if (list) {
        for (const w of list) {
          clearTimeout(w.timer);
          w.resolve(file);
        }
        this.waiters.delete(n);
      }
    }).catch((err: unknown) => {
      this.o.log.error({ err, seg: n }, 'segment write failed');
    });
  }

  private onClose(run: Run, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.run === run) this.run = null;
    if (run.killed) return;
    const log = this.o.log;
    // A clean exit with nothing written: ffmpeg found no frames from here to the end.
    if (code === 0 && !run.gotFragment) this.unreadable.add(run.startSeg);
    if (code === 0) {
      // End of media: flush the final segment.
      this.finalize(run);
      log.info({ startSeg: run.startSeg, lastSeg: run.cur, wroteNothing: !run.gotFragment }, 'ffmpeg finished');
      // Nothing written means no segment of this run is coming: answer its waiters now, not at the timeout.
      void this.writing.then(() => this.failOrphans(run.gotFragment ? run.cur : -1));
      return;
    }
    const tail = run.stderrTail.split('\n').filter((l) => l && !/^(frame|fps|stream_|bitrate|total_size|out_time|dup_frames|drop_frames|speed|progress)=/.test(l)).slice(-20).join('\n');
    log.error({ code, signal, cmd: [this.o.ffmpegPath, ...run.argv].join(' '), stderr: tail }, 'ffmpeg failed');
    this.lastError = tail.slice(-500) || `ffmpeg exited with ${code}`;
    if (!run.gotFragment && this.o.usesGpu && !run.forceCpu && !this.stopped) {
      this.forceCpu = true;
      this.fallbackReason = tail.split('\n').slice(-3).join(' ') || `exit code ${code}`;
      this.o.onFallback?.(this.fallbackReason);
      log.warn({ reason: this.fallbackReason }, 'GPU transcode failed; falling back to CPU');
      this.start(run.startSeg);
      return;
    }
    // Keep what was produced; fail anyone waiting.
    this.finalize(run);
    void this.writing.then(() => this.failOrphans(-1));
  }

  private failOrphans(lastProduced: number): void {
    for (const [n, list] of this.waiters) {
      if (this.produced.has(n)) continue;
      if (lastProduced >= 0 && n <= lastProduced) continue;
      const err = this.unreadable.has(n) ? new UnreadableError() : new Error(this.lastError ?? 'transcode ended before segment was produced');
      for (const w of list) this.failWaiter(w, err);
      this.waiters.delete(n);
    }
    if (!this.initReady) {
      for (const w of this.initWaiters) this.failWaiter(w, new Error(this.lastError ?? 'transcode failed'));
      this.initWaiters = [];
    }
  }

  /** Bytes on disk for this session's init and segments (O(1): the sweep asks every 10 s). */
  dirSize(): number {
    return this.bytesWritten;
  }
}

/**
 * The time shift for a run: puts the first presented video frame (or the first sample, with no
 * video) on `startS`. Raised if that would push another track below zero, which only happens
 * at the very start of the file, where a track can begin a few ms before the picture.
 */
export function runShift(f: Fragment, tracks: TrackInfo[], startS: number): number | null {
  const timed = f.trafs
    .map((t) => ({ t, track: tracks.find((x) => x.id === t.trackId) }))
    .filter((x): x is { t: Fragment['trafs'][number]; track: TrackInfo } => !!x.track?.timescale);
  if (timed.length === 0) return null;
  const anchor = timed.find((x) => x.track.handler === 'vide') ?? timed[0]!;
  const anchorPts = (anchor.t.baseDecodeTime + (anchor.track.handler === 'vide' ? anchor.t.firstCto : 0)) / anchor.track.timescale;
  let shift = startS - anchorPts;
  const earliest = Math.min(...timed.map((x) => x.t.baseDecodeTime / x.track.timescale));
  if (earliest + shift < 0) shift = 0 - earliest; // 0 - x, not -x: never -0
  return shift;
}
