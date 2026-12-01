/**
 * Updates: once a day (and soon after start) opex asks GitHub for the latest release and
 * compares it with its own version. Admins see "Update available" with the release notes.
 *
 * On a Windows install (the tray starts the server with OPEX_HOST=tray) opex can install it
 * too: it downloads the release's Setup.exe and SHA256SUMS, checks the hash, and runs
 * `Setup.exe /auto`, the installer's silent per-user mode, which closes opex, updates it and
 * starts it again; open pages reconnect and reload. With "Install updates automatically" on,
 * that happens by itself when nobody is watching. Linux and Docker installs are told how.
 */
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateInfo, UpdateInstallKind } from '@opex/shared';
import type { Ctx } from '../context';
import { HttpError } from '../auth/auth';

const INFO_KEY = 'update_info';
const DAY = 24 * 60 * 60 * 1000;
const REPO = 'syhros/opex';

interface Release {
  tag_name: string;
  name?: string;
  html_url: string;
  body?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string; browser_download_url: string; size?: number }[];
}

/** "v1.2.10" vs "1.2.9": numeric parts left to right; a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = '', pre = ''] = v.trim().replace(/^v/i, '').split('-', 2);
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** How this copy of opex was installed, which decides how it can be updated. */
export function installKind(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): UpdateInstallKind {
  if (env.OPEX_HOST === 'tray' && process.platform === 'win32') return 'windows';
  if (env.OPEX_HOST === 'docker' || exists('/.dockerenv')) return 'docker';
  if (env.OPEX_HOST === 'systemd' || exists('/opt/opex/opex')) return 'linux';
  return 'other';
}

/** The hash for `file` in a SHA256SUMS listing ("<hex>  <name>" or "<hex> *<name>"). */
export function sumFor(sums: string, file: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2]!.trim() === file) return m[1]!.toLowerCase();
  }
  return null;
}

type Fetch = typeof fetch;
type Spawner = (file: string, args: string[]) => void;

const defaultSpawn: Spawner = (file, args) => {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
};

export class UpdateService {
  private timer: NodeJS.Timeout | null = null;
  private install: { state: 'idle' | 'downloading' | 'installing' | 'error'; error: string | null } = { state: 'idle', error: null };

  constructor(
    private readonly ctx: Ctx,
    private readonly http: Fetch = fetch,
    private readonly apiBase = process.env.OPEX_UPDATE_API ?? 'https://api.github.com',
    private readonly kind: UpdateInstallKind = installKind(),
    private readonly run: Spawner = defaultSpawn,
  ) {}

  /** Check soon after start, then daily; installs automatically if that's turned on. */
  start(): void {
    const tick = () => {
      if (!this.ctx.settings.get().updateCheck) return;
      void this.check()
        .then((info) => {
          if (info.available && this.ctx.settings.get().autoUpdate && this.kind === 'windows' && !this.ctx.playback.isBusy()) {
            return this.installNow().then(() => undefined);
          }
        })
        .catch((err: unknown) => this.ctx.log.warn({ err: (err as Error).message }, 'update check failed'));
    };
    const first = setTimeout(tick, 60_000);
    first.unref?.();
    this.timer = setInterval(tick, DAY);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  info(): UpdateInfo {
    const saved = this.ctx.settings.getValue<Omit<UpdateInfo, 'current' | 'available' | 'kind' | 'install'>>(INFO_KEY);
    const current = this.ctx.config.version;
    const latest = saved?.latest ?? null;
    return {
      current,
      latest,
      available: !!latest && compareVersions(latest, current) > 0,
      checkedAt: saved?.checkedAt ?? null,
      notes: saved?.notes ?? null,
      notesUrl: saved?.notesUrl ?? null,
      publishedAt: saved?.publishedAt ?? null,
      setupUrl: saved?.setupUrl ?? null,
      error: saved?.error ?? null,
      kind: this.kind,
      install: { ...this.install },
    };
  }

  /** Ask GitHub for the latest release now. */
  async check(): Promise<UpdateInfo> {
    const checkedAt = new Date().toISOString();
    try {
      const res = await this.http(`${this.apiBase}/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'opex-update-check' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(res.status === 404 ? 'No releases published yet' : `GitHub answered ${res.status}`);
      const rel = (await res.json()) as Release;
      const latest = rel.tag_name.replace(/^v/i, '');
      const setup = rel.assets?.find((a) => a.name === `opex-Setup-${latest}.exe`);
      this.ctx.settings.setValue(INFO_KEY, {
        latest,
        checkedAt,
        notes: (rel.body ?? '').slice(0, 6000) || null,
        notesUrl: rel.html_url,
        publishedAt: rel.published_at ?? null,
        setupUrl: setup?.browser_download_url ?? null,
        error: null,
      });
      const info = this.info();
      if (info.available) this.ctx.log.info({ current: info.current, latest }, 'update available');
      return info;
    } catch (err) {
      const prev = this.ctx.settings.getValue<Record<string, unknown>>(INFO_KEY) ?? {};
      this.ctx.settings.setValue(INFO_KEY, { ...prev, checkedAt, error: (err as Error).message });
      return this.info();
    }
  }

  /**
   * Windows: download, verify and run the installer silently. Resolves once Setup has been
   * started; Setup then closes this server and starts the new one.
   */
  async installNow(): Promise<UpdateInfo> {
    if (this.kind !== 'windows') throw new HttpError(409, 'update_manual', 'This install updates by hand: see the instructions');
    if (this.install.state === 'downloading' || this.install.state === 'installing') return this.info();
    let info = this.info();
    if (!info.available) info = await this.check();
    if (!info.available || !info.latest) throw new HttpError(409, 'no_update', 'opex is up to date');
    const file = `opex-Setup-${info.latest}.exe`;
    this.install = { state: 'downloading', error: null };
    this.ctx.events.broadcast({ type: 'update', state: 'downloading', version: info.latest });
    try {
      const rel = await this.release(info.latest);
      const exe = rel.assets?.find((a) => a.name === file);
      const sums = rel.assets?.find((a) => a.name === 'SHA256SUMS');
      if (!exe || !sums) throw new Error(`The ${info.latest} release has no ${exe ? 'SHA256SUMS' : file}`);
      const expected = sumFor(await (await this.download(sums.browser_download_url)).text(), file);
      if (!expected) throw new Error(`SHA256SUMS doesn’t list ${file}`);
      const bytes = Buffer.from(await (await this.download(exe.browser_download_url, 10 * 60_000)).arrayBuffer());
      const actual = crypto.createHash('sha256').update(bytes).digest('hex');
      if (actual !== expected) throw new Error('The download doesn’t match its checksum, so it wasn’t installed');
      const dir = path.join(this.ctx.config.dataDir, 'updates');
      fs.mkdirSync(dir, { recursive: true });
      for (const old of fs.readdirSync(dir)) if (old !== file) fs.rmSync(path.join(dir, old), { force: true });
      const target = path.join(dir, file);
      fs.writeFileSync(target, bytes);
      this.install = { state: 'installing', error: null };
      this.ctx.events.broadcast({ type: 'update', state: 'installing', version: info.latest });
      this.ctx.log.info({ version: info.latest }, 'installing update');
      this.run(target, ['/auto']);
    } catch (err) {
      this.install = { state: 'error', error: (err as Error).message };
      this.ctx.events.broadcast({ type: 'update', state: 'error', version: info.latest });
      this.ctx.log.warn({ err: (err as Error).message }, 'update install failed');
    }
    return this.info();
  }

  private async release(version: string): Promise<Release> {
    const res = await this.http(`${this.apiBase}/repos/${REPO}/releases/tags/v${version}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'opex-update-check' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return (await res.json()) as Release;
  }

  private async download(url: string, timeoutMs = 60_000): Promise<Response> {
    const res = await this.http(url, { headers: { 'User-Agent': 'opex-update' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    return res;
  }
}
