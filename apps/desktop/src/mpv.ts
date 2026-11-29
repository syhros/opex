/**
 * mpv as a child process, driven over its JSON IPC (a named pipe on Windows).
 *
 * mpv draws into the video window (`--wid`); the transparent web window above it carries the
 * opex controls. This module only knows mpv: spawning, the line protocol, observed properties.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export interface MpvOptions {
  mpvPath: string;
  /** Native window handle mpv renders into. */
  wid: bigint;
  /** mpv config directory (an mpv.conf there is honoured; created if missing). */
  configDir: string;
  /** Pass Dolby/DTS bitstreams through to an AV receiver (S/PDIF / HDMI). */
  audioPassthrough: boolean;
  /** Fonts for plain-text subtitles (the app's own Inter, so they match the browser player). */
  fontsDir?: string;
  logFile?: string;
}

/** Properties the player state is built from. */
export const OBSERVED = [
  'time-pos',
  'duration',
  'pause',
  'paused-for-cache',
  'seeking',
  'volume',
  'mute',
  'demuxer-cache-duration',
  'eof-reached',
  'track-list',
  'video-params',
  'frame-drop-count',
  'hwdec-current',
  'video-codec',
  'audio-codec-name',
  'idle-active',
  // For the subtitle overlay (subOverlay.ts).
  'sub-text/ass',
  'osd-dimensions',
] as const;

export function mpvArgs(o: MpvOptions, pipe: string): string[] {
  const args = [
    `--input-ipc-server=${pipe}`,
    `--wid=${o.wid.toString()}`,
    `--config-dir=${o.configDir}`,
    '--idle=yes',
    '--force-window=yes',
    '--keep-open=yes',
    '--no-terminal',
    '--osc=no',
    '--osd-level=0',
    // Only opex's subtitle overlay uses the OSD; it's boxed like the subtitles.
    '--osd-border-style=background-box',
    '--input-default-bindings=no',
    '--input-vo-keyboard=no',
    '--input-cursor=no',
    '--cursor-autohide=no',
    '--background-color=#000000',
    '--vo=gpu-next',
    '--hwdec=auto-safe',
    // HDR: hand HDR to an HDR display, tone map on an SDR one (mpv decides per display).
    '--target-colorspace-hint=yes',
    '--cache=yes',
    '--demuxer-max-bytes=512MiB',
    '--demuxer-readahead-secs=60',
    '--network-timeout=60',
    '--sub-auto=no',
    '--audio-file-auto=no',
    '--ytdl=no',
    '--save-position-on-quit=no',
    '--title=opex',
  ];
  if (o.fontsDir) args.push(`--sub-fonts-dir=${o.fontsDir}`, `--osd-fonts-dir=${o.fontsDir}`);
  if (o.audioPassthrough) args.push('--audio-spdif=ac3,eac3,dts,dts-hd,truehd');
  if (o.logFile) args.push(`--log-file=${o.logFile}`, '--msg-level=all=info');
  return args;
}

/** Split a byte stream into complete JSON lines; returns the unfinished tail. */
export function splitLines(buffer: string, chunk: string): { lines: string[]; rest: string } {
  const all = buffer + chunk;
  const parts = all.split('\n');
  const rest = parts.pop() ?? '';
  return { lines: parts.filter((l) => l.trim() !== ''), rest };
}

export interface MpvTrack {
  id: number;
  type: 'video' | 'audio' | 'sub';
  'ff-index'?: number;
  external?: boolean;
  'external-filename'?: string;
  selected?: boolean;
  title?: string;
  lang?: string;
  codec?: string;
}

/** mpv's track id for the stream at an ffprobe index (embedded tracks only). */
export function trackIdForStreamIndex(tracks: MpvTrack[], type: MpvTrack['type'], streamIndex: number): number | null {
  const t = tracks.find((x) => x.type === type && !x.external && x['ff-index'] === streamIndex);
  return t ? t.id : null;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export interface MpvEvents {
  property: [name: string, value: unknown];
  event: [name: string, data: Record<string, unknown>];
  exit: [code: number | null];
}

export class Mpv extends EventEmitter<MpvEvents> {
  private proc: ChildProcess | null = null;
  private sock: net.Socket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buffer = '';
  readonly pipe: string;

  constructor(private readonly opts: MpvOptions) {
    super();
    this.pipe = `\\\\.\\pipe\\opex-mpv-${process.pid}-${Date.now().toString(36)}`;
  }

  get running(): boolean {
    return this.proc !== null && this.proc.exitCode === null;
  }

  async start(): Promise<void> {
    fs.mkdirSync(this.opts.configDir, { recursive: true });
    const proc = spawn(this.opts.mpvPath, mpvArgs(this.opts, this.pipe), {
      stdio: 'ignore',
      windowsHide: true,
      cwd: path.dirname(this.opts.mpvPath),
    });
    this.proc = proc;
    proc.once('exit', (code) => {
      this.proc = null;
      this.sock?.destroy();
      this.sock = null;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('mpv exited'));
      }
      this.pending.clear();
      this.emit('exit', code);
    });
    await new Promise<void>((resolve, reject) => {
      proc.once('error', reject);
      proc.once('spawn', () => resolve());
    });
    this.sock = await this.connect();
    for (const [i, name] of OBSERVED.entries()) await this.command('observe_property', i + 1, name);
  }

  private async connect(): Promise<net.Socket> {
    const deadline = Date.now() + 10_000;
    while (true) {
      try {
        const s = await new Promise<net.Socket>((resolve, reject) => {
          const c = net.connect(this.pipe);
          c.once('connect', () => resolve(c));
          c.once('error', reject);
        });
        s.setEncoding('utf8');
        s.on('data', (chunk: string) => this.onData(chunk));
        s.on('error', () => undefined);
        return s;
      } catch (e) {
        if (!this.running) throw new Error('mpv exited before its IPC pipe opened');
        if (Date.now() > deadline) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }

  private onData(chunk: string) {
    const { lines, rest } = splitLines(this.buffer, chunk);
    this.buffer = rest;
    for (const line of lines) {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof msg.request_id === 'number' && this.pending.has(msg.request_id)) {
        const p = this.pending.get(msg.request_id)!;
        this.pending.delete(msg.request_id);
        clearTimeout(p.timer);
        if (msg.error === 'success') p.resolve(msg.data);
        else p.reject(new Error(String(msg.error)));
      } else if (msg.event === 'property-change') {
        this.emit('property', String(msg.name), msg.data);
      } else if (typeof msg.event === 'string') {
        this.emit('event', msg.event, msg);
      }
    }
  }

  command(...args: unknown[]): Promise<unknown> {
    const sock = this.sock;
    if (!sock) return Promise.reject(new Error('mpv is not running'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mpv command timed out: ${String(args[0])}`));
      }, 15_000);
      this.pending.set(id, { resolve, reject, timer });
      sock.write(`${JSON.stringify({ command: args, request_id: id })}\n`);
    });
  }

  set(name: string, value: unknown): Promise<unknown> {
    return this.command('set_property', name, value);
  }

  get(name: string): Promise<unknown> {
    return this.command('get_property', name);
  }

  async quit(): Promise<void> {
    if (!this.running) return;
    const proc = this.proc;
    await this.command('quit').catch(() => undefined);
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        proc?.kill();
        resolve();
      }, 2000);
      proc?.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}
