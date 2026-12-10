/**
 * opex Server on Windows: runs the bundled Node + opex server as a child process, writes its
 * output to a log file, and stops it cleanly (over IPC, since Windows has no SIGTERM for
 * children). Used by the tray (server-tray.ts); the pure helpers are exported for tests.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { lockToThisAccount } from './folderAccess';

export interface ServerSettings {
  port: number;
  /** Listen on every network interface (home network) instead of this PC only. */
  allowNetwork: boolean;
  /** Where the library database, artwork and thumbnails live; null = the default folder. */
  dataDir: string | null;
  /** Transcodes and other throwaway files; null = a "cache" folder inside the data folder. */
  cacheDir: string | null;
}

export const DEFAULT_SERVER_SETTINGS: ServerSettings = { port: 6739, allowNetwork: false, dataDir: null, cacheDir: null };

export function parseServerSettings(raw: unknown): ServerSettings {
  const r = raw && typeof raw === 'object' ? (raw as Partial<ServerSettings>) : {};
  const port = Number(r.port);
  return {
    port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_SERVER_SETTINGS.port,
    allowNetwork: r.allowNetwork === true,
    dataDir: typeof r.dataDir === 'string' && path.isAbsolute(r.dataDir) ? r.dataDir : null,
    cacheDir: typeof r.cacheDir === 'string' && path.isAbsolute(r.cacheDir) ? r.cacheDir : null,
  };
}

export interface MoveProgress {
  copiedBytes: number;
  totalBytes: number;
}

/** Every file under `dir`, with its size. */
function filesUnder(dir: string): { file: string; size: number }[] {
  const out: { file: string; size: number }[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else if (e.isFile()) out.push({ file: p, size: fs.statSync(p).size });
  }
  return out;
}

/**
 * Move a data folder (the server must be stopped). On the same drive it's a rename; across
 * drives every file is copied, the copy checked, and only then the old folder removed, so a
 * failure part way leaves the original as it was. `to` must be missing or empty.
 */
export async function moveDataFolder(from: string, to: string, onProgress: (p: MoveProgress) => void = () => undefined, opts: { allowRename?: boolean } = {}): Promise<void> {
  if (path.resolve(from) === path.resolve(to)) return;
  const rel = path.relative(path.resolve(from), path.resolve(to));
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('Choose a folder outside the current data folder');
  if (fs.existsSync(to) && fs.readdirSync(to).length) throw new Error('That folder isn’t empty: choose an empty or new folder');
  fs.mkdirSync(path.dirname(path.resolve(to)), { recursive: true });
  if (opts.allowRename !== false) {
    try {
      if (fs.existsSync(to)) fs.rmdirSync(to);
      fs.renameSync(from, to);
      return;
    } catch (err) {
      // EXDEV: another drive. Anything else (a file still open) is worth reporting as it is.
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    }
  }
  const files = filesUnder(from);
  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  let copiedBytes = 0;
  onProgress({ copiedBytes, totalBytes });
  try {
    for (const f of files) {
      const dest = path.join(to, path.relative(from, f.file));
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await fs.promises.copyFile(f.file, dest);
      if ((await fs.promises.stat(dest)).size !== f.size) throw new Error(`The copy of ${path.basename(f.file)} doesn’t match`);
      copiedBytes += f.size;
      onProgress({ copiedBytes, totalBytes });
    }
  } catch (err) {
    await fs.promises.rm(to, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  await fs.promises.rm(from, { recursive: true, force: true });
}

/** Does this folder already hold an opex library (from an earlier install or a copy)? */
export function hasOpexData(dir: string, exists: (p: string) => boolean = fs.existsSync): boolean {
  return exists(path.join(dir, 'opex.db'));
}

export function loadServerSettings(file: string): ServerSettings {
  try {
    return parseServerSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return { ...DEFAULT_SERVER_SETTINGS };
  }
}

export function saveServerSettings(file: string, s: ServerSettings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(parseServerSettings(s), null, 2));
}

/** Every drive root that exists right now (C:\, D:\ …): libraries can be added from any of them. */
export function driveRoots(exists: (p: string) => boolean = fs.existsSync): string[] {
  const roots: string[] = [];
  for (let c = 67; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    if (exists(root)) roots.push(root);
  }
  return roots;
}

/** Where the bundled pieces live: resources/ when packaged, apps/desktop/vendor/ from source. */
export interface ServerLayout {
  node: string;
  serverDir: string;
  webDir: string;
  ffmpeg: string;
}

export function serverLayout(resourcesDir: string): ServerLayout {
  return {
    node: path.join(resourcesDir, 'node', 'node.exe'),
    serverDir: path.join(resourcesDir, 'server'),
    webDir: path.join(resourcesDir, 'web'),
    ffmpeg: path.join(resourcesDir, 'ffmpeg', 'ffmpeg.exe'),
  };
}

export function missingPieces(l: ServerLayout, exists: (p: string) => boolean = fs.existsSync): string[] {
  return [l.node, path.join(l.serverDir, 'dist', 'index.js'), path.join(l.webDir, 'index.html'), l.ffmpeg].filter((p) => !exists(p));
}

export function serverEnv(l: ServerLayout, dataDir: string, s: ServerSettings, mediaRoots: string[], base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    NODE_ENV: 'production',
    // Tells the server the tray runs it (Admin → Storage then points here to move the data folder).
    OPEX_HOST: 'tray',
    PORT: String(s.port),
    HOST: s.allowNetwork ? '0.0.0.0' : '127.0.0.1',
    DATA_DIR: dataDir,
    WEB_DIST: l.webDir,
    MIGRATIONS_DIR: path.join(l.serverDir, 'drizzle'),
    MEDIA_ROOTS: mediaRoots.join(';'),
    FFMPEG_PATH: l.ffmpeg,
    FFPROBE_PATH: path.join(path.dirname(l.ffmpeg), 'ffprobe.exe'),
    ...(s.cacheDir ? { CACHE_DIR: s.cacheDir } : {}),
    // A Windows drive's file watcher works natively; keep the server's own defaults otherwise.
  };
}

/** Start a fresh log when the old one passes `maxBytes` (one previous file is kept). */
export function rotateLog(file: string, maxBytes = 10 * 1024 * 1024): void {
  try {
    if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
  } catch {
    /* no log yet */
  }
}

/** A line of server output that means the port is taken. */
export function isPortInUse(output: string): boolean {
  return /EADDRINUSE/.test(output);
}

/** The exit code the server uses to ask to be started again. */
export const RESTART_EXIT_CODE = 75;

export type ServerState = 'stopped' | 'starting' | 'running' | 'port-in-use' | 'failed';

export class ServerProcess {
  private child: ChildProcess | null = null;
  private stopping = false;
  private sawPortInUse = false;
  state: ServerState = 'stopped';

  constructor(
    private readonly opts: {
      layout: ServerLayout;
      /** The data folder for the next start (settings can change it). */
      dataDir: () => string;
      settings: () => ServerSettings;
      onState: (s: ServerState) => void;
    },
  ) {}

  get logFile(): string {
    return path.join(this.opts.dataDir(), 'logs', 'opex.log');
  }

  get url(): string {
    return `http://127.0.0.1:${this.opts.settings().port}`;
  }

  private set(s: ServerState) {
    this.state = s;
    this.opts.onState(s);
  }

  start(): void {
    if (this.child) return;
    const { layout } = this.opts;
    const dataDir = this.opts.dataDir();
    const logFile = this.logFile;
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    rotateLog(logFile);
    const log = fs.createWriteStream(logFile, { flags: 'a' });
    log.write(`\n--- opex Server starting ${new Date().toISOString()} ---\n`);
    // Folders outside the user's profile: keep other Windows accounts out (see folderAccess.ts).
    fs.mkdirSync(dataDir, { recursive: true });
    const cacheDir = this.opts.settings().cacheDir;
    for (const dir of [dataDir, ...(cacheDir ? [cacheDir] : [])]) void lockToThisAccount(dir, (line) => log.write(`${line}\n`));
    this.stopping = false;
    this.sawPortInUse = false;
    const child = spawn(layout.node, [path.join(layout.serverDir, 'dist', 'index.js')], {
      cwd: layout.serverDir,
      env: serverEnv(layout, dataDir, this.opts.settings(), driveRoots()),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    this.child = child;
    this.set('starting');
    const onOutput = (b: Buffer) => {
      log.write(b);
      if (isPortInUse(b.toString())) this.sawPortInUse = true;
    };
    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.on('exit', (code) => {
      log.end(`--- opex Server exited (${code ?? 'killed'}) ---\n`);
      this.child = null;
      if (this.stopping) this.set('stopped');
      // The server asked to be started again (e.g. after restoring a backup).
      else if (code === RESTART_EXIT_CODE) this.start();
      else this.set(this.sawPortInUse ? 'port-in-use' : 'failed');
    });
    child.on('error', (err) => {
      log.write(`failed to start: ${err.message}\n`);
    });
    void this.waitHealthy(child);
  }

  private async waitHealthy(child: ChildProcess): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && this.child === child) {
      try {
        const res = await fetch(`${this.url}/api/health`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          if (this.child === child) this.set('running');
          return;
        }
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  /** Ask the server to shut down cleanly; kill it if it hasn't gone after `graceMs`. */
  async stop(graceMs = 15_000): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    const gone = new Promise<void>((r) => child.once('exit', () => r()));
    try {
      child.send('shutdown');
    } catch {
      child.kill();
    }
    const timer = setTimeout(() => child.kill(), graceMs);
    await gone;
    clearTimeout(timer);
  }

  async restart(): Promise<void> {
    await this.stop();
    this.start();
  }
}
