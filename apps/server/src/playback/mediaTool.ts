import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import path from 'node:path';
import { lowPriority } from '../library/background';

/**
 * Every ffmpeg and ffprobe run over library media goes through this module.
 *
 * Media files come from torrents and shares, so a "film" can be a playlist or concat list naming
 * other URLs or files. Current ffmpeg refuses those by default; the protocol whitelist keeps
 * older system builds (Linux packages) in line. Both ways of starting a tool refuse arguments
 * with an `-i` that wasn't built with {@link guardedInput}, so a new caller can't forget it.
 */

/**
 * What ffmpeg/ffprobe may open while reading one input. A local file may open only files;
 * opex's own partial-download stream (loopback http) only http over tcp.
 */
export function protocolsFor(input: string): string {
  return /^https?:\/\//i.test(input) ? 'http,tcp' : 'file';
}

/** `-i input`, preceded by its protocol whitelist. Use it for every input. */
export function guardedInput(input: string): string[] {
  return ['-protocol_whitelist', protocolsFor(input), '-i', input];
}

function assertGuarded(args: readonly string[]): void {
  args.forEach((a, i) => {
    if (a === '-i' && args[i - 2] !== '-protocol_whitelist') {
      throw new MediaToolError(`media input "${args[i + 1]}" isn't guarded: build it with guardedInput()`, 'unguarded', '');
    }
  });
}

/** 'unguarded': a caller's bug (an `-i` not built with guardedInput); nothing was run. */
export type MediaToolFailure = 'unguarded' | 'start' | 'exit' | 'timeout' | 'aborted' | 'too-large';

export class MediaToolError extends Error {
  constructor(
    message: string,
    readonly reason: MediaToolFailure,
    /** The end of what the tool wrote to stderr. */
    readonly stderr: string,
    readonly code: number | null = null,
  ) {
    super(message);
    this.name = 'MediaToolError';
  }
}

export interface MediaRunOptions {
  signal?: AbortSignal;
  /** Killed after this long. Default 2 minutes. */
  timeoutMs?: number;
  /** Background work (scans, fingerprints): run at lower CPU priority. */
  background?: boolean;
  /** Receive stdout as it comes instead of collecting it; the result is then empty. */
  onStdout?: (chunk: Buffer) => void;
  /** Collected stdout over this fails the run. Default 256 MiB. */
  maxStdoutBytes?: number;
}

const STDERR_KEEP = 8000;
const lastLine = (s: string): string => s.trim().split(/\r?\n/).pop() ?? '';
const toolName = (bin: string): string => path.basename(bin).replace(/\.exe$/i, '');

/**
 * Run ffmpeg or ffprobe to completion and return its stdout. Rejects with a
 * {@link MediaToolError}, and only with one: on a non-zero exit its message is the tool's last
 * stderr line.
 */
export function runMediaTool(bin: string, args: readonly string[], opts: MediaRunOptions = {}): Promise<Buffer> {
  const name = toolName(bin);
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const maxOut = opts.maxStdoutBytes ?? 256 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    assertGuarded(args);
    if (opts.signal?.aborted) return reject(new MediaToolError(`${name} aborted`, 'aborted', ''));
    let child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (opts.background) child = lowPriority(child);
    const out: Buffer[] = [];
    let outLen = 0;
    let stderr = '';
    /** Why we killed it; the error is made on close, with all of stderr. */
    let killed: { reason: MediaToolFailure; message: string } | null = null;
    let settled = false;
    const kill = (reason: MediaToolFailure, message: string) => {
      killed ??= { reason, message };
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => kill('timeout', `${name} timed out after ${timeoutMs}ms`), timeoutMs);
    const onAbort = () => kill('aborted', `${name} aborted`);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    child.stdout.on('data', (b: Buffer) => {
      if (opts.onStdout) return opts.onStdout(b);
      outLen += b.length;
      if (outLen > maxOut) return kill('too-large', `${name} output too large`);
      out.push(b);
    });
    child.stderr.on('data', (b: Buffer) => {
      stderr = (stderr + b.toString('utf8')).slice(-STDERR_KEEP);
    });
    child.on('error', (e) => finish(() => reject(new MediaToolError(`${name} failed to start: ${e.message}`, 'start', stderr))));
    child.on('close', (code) =>
      finish(() => {
        if (killed) return reject(new MediaToolError(killed.message, killed.reason, stderr));
        if (code !== 0) return reject(new MediaToolError(lastLine(stderr) || `${name} exited with ${code}`, 'exit', stderr, code));
        resolve(Buffer.concat(out));
      }),
    );
  });
}

/**
 * Start a long-running ffmpeg (a transcode, an offline copy) and hand back the process. The
 * caller owns its lifetime and must read (or resume) both stdout and stderr.
 */
export function startMediaTool(bin: string, args: readonly string[]): ChildProcessByStdio<null, Readable, Readable> {
  assertGuarded(args);
  return spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}
