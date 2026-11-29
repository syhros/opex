import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const LINUX_JELLYFIN = '/usr/lib/jellyfin-ffmpeg/ffmpeg';
const WINDOWS_JELLYFIN = 'C:\\Program Files\\Jellyfin\\Server\\ffmpeg.exe';

/** ffmpeg binary: FFMPEG_PATH, jellyfin-ffmpeg (Linux, then Windows), else `ffmpeg` on PATH. */
export function findFfmpeg(): string {
  const env = process.env.FFMPEG_PATH;
  if (env) return env;
  if (existsSync(LINUX_JELLYFIN)) return LINUX_JELLYFIN;
  if (process.platform === 'win32' && existsSync(WINDOWS_JELLYFIN)) return WINDOWS_JELLYFIN;
  return 'ffmpeg';
}

/** ffprobe binary: FFPROBE_PATH, else the ffprobe next to the chosen ffmpeg, else PATH. */
export function findFfprobe(ffmpeg = findFfmpeg()): string {
  const env = process.env.FFPROBE_PATH;
  if (env) return env;
  if (path.isAbsolute(ffmpeg)) {
    const base = path.basename(ffmpeg).replace(/ffmpeg/i, 'ffprobe');
    const sibling = path.join(path.dirname(ffmpeg), base);
    if (existsSync(sibling)) return sibling;
  }
  return 'ffprobe';
}

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Run a binary with an argv array (never a shell string) and collect its output. */
export function run(
  bin: string,
  args: readonly string[],
  opts: { input?: Buffer; env?: Record<string, string> } = {},
): Promise<RunResult> {
  const { input, env } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: env ? { ...process.env, ...env } : process.env,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString('utf8'),
      }),
    );
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/** True when `bin -version` runs. */
export async function isAvailable(bin: string): Promise<boolean> {
  try {
    return (await run(bin, ['-version'])).code === 0;
  } catch {
    return false;
  }
}

/** Names of the encoders this ffmpeg build offers. */
export async function listEncoders(ffmpeg: string): Promise<Set<string>> {
  const { stdout } = await run(ffmpeg, ['-hide_banner', '-encoders']);
  const names = new Set<string>();
  for (const line of stdout.toString('utf8').split(/\r?\n/)) {
    const m = /^\s[VAS][\w.]{5}\s+(\S+)/.exec(line);
    if (m?.[1]) names.add(m[1]);
  }
  return names;
}
