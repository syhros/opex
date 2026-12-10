/**
 * Updates: once a day (and soon after start) opex asks GitHub for the latest release and
 * compares it with its own version. Admins see "Update available" with the release notes.
 *
 * On a Windows install (the tray starts the server with OPEX_HOST=tray) the new installer is
 * downloaded and checked against the release's SHA256SUMS in the background, as soon as it's
 * found; nothing closes. Admins then see "Restart to update" on Home and choose when: that runs
 * `Setup.exe /auto`, the installer's silent per-user mode, which closes opex, updates it and
 * starts it again (the Player too, if it was open; it carries on where it was). Open pages
 * reconnect and reload. With "Install updates automatically" on, that happens by itself at
 * night when nobody is watching. Linux and Docker installs are told how.
 */
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, sumFor, UPDATE_SIGNING_KEYS, type UpdateInfo, type UpdateInstallKind } from '@opex/shared';

export { compareVersions, sumFor };
import type { Ctx } from '../context';
import { HttpError } from '../auth/auth';
import { sumsSignedBy } from './updateSignature';

const INFO_KEY = 'update_info';
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/** Automatic installs happen in these local hours (from 2am to before 5am). */
const NIGHT = { from: 2, to: 5 };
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

/** How this copy of opex was installed, which decides how it can be updated. */
export function installKind(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): UpdateInstallKind {
  if (env.OPEX_HOST === 'tray' && process.platform === 'win32') return 'windows';
  if (env.OPEX_HOST === 'docker' || exists('/.dockerenv')) return 'docker';
  if (env.OPEX_HOST === 'systemd' || exists('/opt/opex/opex')) return 'linux';
  return 'other';
}

type Fetch = typeof fetch;
type Spawner = (file: string, args: string[]) => void;

const defaultSpawn: Spawner = (file, args) => {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
};

export class UpdateService {
  private timer: NodeJS.Timeout | null = null;
  private nightly: NodeJS.Timeout | null = null;
  private install: UpdateInfo['install'] = { state: 'idle', error: null };
  /** The verified installer waiting to run, and its version. */
  private ready: { version: string; file: string } | null = null;

  constructor(
    private readonly ctx: Ctx,
    private readonly http: Fetch = fetch,
    private readonly apiBase = process.env.OPEX_UPDATE_API ?? 'https://api.github.com',
    private readonly kind: UpdateInstallKind = installKind(),
    private readonly run: Spawner = defaultSpawn,
    /** Keys a release must be signed with (see UPDATE_SIGNING_KEYS). */
    private readonly signingKeys: readonly string[] = UPDATE_SIGNING_KEYS,
  ) {}

  /**
   * Check soon after start, then daily, and download a new version in the background. Hourly:
   * with "Install updates automatically" on, install a downloaded one at night when nobody is watching.
   */
  start(): void {
    const tick = () => {
      if (!this.ctx.settings.get().updateCheck) return;
      void this.check()
        .then((info) => (info.available && this.kind === 'windows' ? this.prepare().then(() => undefined) : undefined))
        .catch((err: unknown) => this.ctx.log.warn({ err: (err as Error).message }, 'update check failed'));
    };
    const first = setTimeout(tick, 60_000);
    first.unref?.();
    this.timer = setInterval(tick, DAY);
    this.timer.unref?.();
    this.nightly = setInterval(() => void this.maybeInstallAtNight(), HOUR);
    this.nightly.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.nightly) clearInterval(this.nightly);
    this.timer = null;
    this.nightly = null;
  }

  /** "Install updates automatically": a downloaded update goes in at night, when nobody is watching. */
  async maybeInstallAtNight(now = new Date()): Promise<boolean> {
    const s = this.ctx.settings.get();
    const hour = now.getHours();
    if (!s.autoUpdate || !s.updateCheck || this.kind !== 'windows' || !this.ready) return false;
    if (hour < NIGHT.from || hour >= NIGHT.to || this.ctx.playback.isBusy()) return false;
    await this.installNow();
    return true;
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
      watching: this.ctx.playback.watchingCount(),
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
   * Windows: download the new installer and check its hash, in the background. Ends 'ready'
   * (or 'error'); nothing is installed.
   */
  async prepare(): Promise<UpdateInfo> {
    if (this.kind !== 'windows') throw new HttpError(409, 'update_manual', 'This install updates by hand: see the instructions');
    if (this.install.state === 'downloading' || this.install.state === 'installing') return this.info();
    let info = this.info();
    if (!info.available) info = await this.check();
    if (!info.available || !info.latest) throw new HttpError(409, 'no_update', 'opex is up to date');
    if (this.ready?.version === info.latest && fs.existsSync(this.ready.file)) return info;
    const file = `opex-Setup-${info.latest}.exe`;
    this.install = { state: 'downloading', error: null };
    this.ctx.events.broadcast({ type: 'update', state: 'downloading', version: info.latest });
    try {
      const rel = await this.release(info.latest);
      const exe = rel.assets?.find((a) => a.name === file);
      const sums = rel.assets?.find((a) => a.name === 'SHA256SUMS');
      if (!exe || !sums) throw new Error(`The ${info.latest} release has no ${exe ? 'SHA256SUMS' : file}`);
      const sumsBytes = Buffer.from(await (await this.download(sums.browser_download_url)).arrayBuffer());
      if (this.signingKeys.length) {
        const sig = rel.assets?.find((a) => a.name === 'SHA256SUMS.sig');
        const signed = !!sig && sumsSignedBy(sumsBytes, await (await this.download(sig.browser_download_url)).text(), this.signingKeys);
        if (!signed) throw new Error(`The ${info.latest} release isn’t signed by opex, so it wasn’t installed`);
      }
      const expected = sumFor(sumsBytes.toString('utf8'), file);
      if (!expected) throw new Error(`SHA256SUMS doesn’t list ${file}`);
      const bytes = Buffer.from(await (await this.download(exe.browser_download_url, 10 * 60_000)).arrayBuffer());
      const actual = crypto.createHash('sha256').update(bytes).digest('hex');
      if (actual !== expected) throw new Error('The download doesn’t match its checksum, so it wasn’t installed');
      const dir = path.join(this.ctx.config.dataDir, 'updates');
      fs.mkdirSync(dir, { recursive: true });
      for (const old of fs.readdirSync(dir)) if (old !== file) fs.rmSync(path.join(dir, old), { force: true });
      const target = path.join(dir, file);
      fs.writeFileSync(target, bytes);
      this.ready = { version: info.latest, file: target };
      this.install = { state: 'ready', error: null };
      this.ctx.events.broadcast({ type: 'update', state: 'ready', version: info.latest });
      this.ctx.log.info({ version: info.latest }, 'update downloaded and ready');
    } catch (err) {
      this.install = { state: 'error', error: (err as Error).message };
      this.ctx.events.broadcast({ type: 'update', state: 'error', version: info.latest });
      this.ctx.log.warn({ err: (err as Error).message }, 'update download failed');
    }
    return this.info();
  }

  /**
   * Windows: run the downloaded installer silently (downloading it first if needed). Resolves
   * once Setup has been started; Setup then closes opex and starts the new version.
   */
  async installNow(): Promise<UpdateInfo> {
    if (this.kind !== 'windows') throw new HttpError(409, 'update_manual', 'This install updates by hand: see the instructions');
    if (this.install.state === 'installing') return this.info();
    if (!this.ready || !fs.existsSync(this.ready.file)) {
      const info = await this.prepare();
      if (info.install.state !== 'ready') return info;
    }
    const { version, file } = this.ready!;
    this.install = { state: 'installing', error: null };
    this.ctx.events.broadcast({ type: 'update', state: 'installing', version });
    this.ctx.log.info({ version }, 'installing update');
    this.run(file, ['/auto']);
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
