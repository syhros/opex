/**
 * The opex Player updating itself (Windows, installed copies). Everyone with the desktop app gets
 * this, admin or not: their Player may connect to someone else's server, so it can't wait for
 * the server's own updater.
 *
 * Soon after start and every few hours it asks GitHub for the latest release. A newer one is
 * downloaded and checked against the release's SHA256SUMS in the background; nothing closes.
 * The page shows "Restart to update"; choosing it leaves a note so Setup opens the Player again,
 * then runs `Setup.exe /auto` (plus /noserver when this PC isn't running opex Server, so updating
 * the Player doesn't start one). Setup closes opex, updates it and opens the Player, which
 * carries on where it was.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, sumFor, UPDATE_SIGNING_KEYS, type DesktopUpdate } from '@opex/shared';
import { sumsSignedBy } from './updateSignature';

const REPO = 'syhros/opex';
const EVERY = 6 * 60 * 60 * 1000;

interface Release {
  tag_name: string;
  html_url: string;
  assets?: { name: string; browser_download_url: string }[];
}

export interface UpdaterDeps {
  current: string;
  /** Where downloads go (the Player's own data folder). */
  dir: string;
  /** The note Setup looks for to open the Player again. */
  reopenNote: string;
  /** Is opex Server running on this PC? (Then Setup starts it again.) */
  localServerRunning: () => Promise<boolean>;
  onChange: (u: DesktopUpdate) => void;
  http?: typeof fetch;
  apiBase?: string;
  run?: (file: string, args: string[]) => void;
  /** Keys a release must be signed with (default: UPDATE_SIGNING_KEYS). */
  signingKeys?: readonly string[];
}

const defaultRun = (file: string, args: string[]) => {
  spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
};

export class DesktopUpdater {
  private state: DesktopUpdate;
  private file: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly http: typeof fetch;
  private readonly apiBase: string;
  private readonly run: (file: string, args: string[]) => void;

  constructor(private readonly d: UpdaterDeps) {
    this.state = { current: d.current, latest: null, state: 'idle', error: null, notesUrl: null };
    this.http = d.http ?? fetch;
    this.apiBase = d.apiBase ?? process.env.OPEX_UPDATE_API ?? 'https://api.github.com';
    this.run = d.run ?? defaultRun;
  }

  start(firstAfterMs = 2 * 60_000): void {
    const tick = () => void this.check().catch(() => undefined);
    setTimeout(tick, firstAfterMs).unref?.();
    this.timer = setInterval(tick, EVERY);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status(): DesktopUpdate {
    return { ...this.state };
  }

  private set(patch: Partial<DesktopUpdate>): void {
    this.state = { ...this.state, ...patch };
    this.d.onChange(this.status());
  }

  /** Ask GitHub; download and check a newer installer. */
  async check(): Promise<DesktopUpdate> {
    if (this.state.state === 'downloading' || this.state.state === 'installing' || this.state.state === 'checking') return this.status();
    if (this.state.state === 'ready' && this.file && fs.existsSync(this.file)) return this.status();
    this.set({ state: 'checking', error: null });
    try {
      const rel = await this.json<Release>(`${this.apiBase}/repos/${REPO}/releases/latest`);
      const latest = rel.tag_name.replace(/^v/i, '');
      if (compareVersions(latest, this.d.current) <= 0) {
        this.set({ state: 'idle', latest, notesUrl: rel.html_url });
        return this.status();
      }
      const name = `opex-Setup-${latest}.exe`;
      const exe = rel.assets?.find((a) => a.name === name);
      const sums = rel.assets?.find((a) => a.name === 'SHA256SUMS');
      if (!exe || !sums) throw new Error(`The ${latest} release has no ${exe ? 'SHA256SUMS' : name}`);
      this.set({ state: 'downloading', latest, notesUrl: rel.html_url });
      const sumsBytes = Buffer.from(await (await this.get(sums.browser_download_url)).arrayBuffer());
      const keys = this.d.signingKeys ?? UPDATE_SIGNING_KEYS;
      if (keys.length) {
        const sig = rel.assets?.find((a) => a.name === 'SHA256SUMS.sig');
        const signed = !!sig && sumsSignedBy(sumsBytes, await (await this.get(sig.browser_download_url)).text(), keys);
        if (!signed) throw new Error(`The ${latest} release isn’t signed by opex, so it won’t be installed`);
      }
      const expected = sumFor(sumsBytes.toString('utf8'), name);
      if (!expected) throw new Error(`SHA256SUMS doesn’t list ${name}`);
      const bytes = Buffer.from(await (await this.get(exe.browser_download_url, 10 * 60_000)).arrayBuffer());
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('The download doesn’t match its checksum, so it won’t be installed');
      fs.mkdirSync(this.d.dir, { recursive: true });
      for (const old of fs.readdirSync(this.d.dir)) if (old !== name) fs.rmSync(path.join(this.d.dir, old), { force: true });
      const target = path.join(this.d.dir, name);
      fs.writeFileSync(target, bytes);
      this.file = target;
      this.set({ state: 'ready' });
    } catch (err) {
      this.set({ state: 'error', error: (err as Error).message });
    }
    return this.status();
  }

  /** Run the downloaded installer; it closes opex, updates it and opens the Player again. */
  async install(): Promise<void> {
    if (this.state.state !== 'ready' || !this.file || !fs.existsSync(this.file)) {
      await this.check();
      if (this.state.state !== 'ready' || !this.file) throw new Error(this.state.error ?? 'No update is ready');
    }
    const server = await this.d.localServerRunning().catch(() => false);
    fs.mkdirSync(path.dirname(this.d.reopenNote), { recursive: true });
    fs.writeFileSync(this.d.reopenNote, new Date().toISOString());
    this.set({ state: 'installing' });
    this.run(this.file, server ? ['/auto'] : ['/auto', '/noserver']);
  }

  private async get(url: string, timeoutMs = 60_000): Promise<Response> {
    const res = await this.http(url, { headers: { 'User-Agent': 'opex-desktop-update' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    return res;
  }

  private async json<T>(url: string): Promise<T> {
    const res = await this.http(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'opex-desktop-update' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(res.status === 404 ? 'No releases published yet' : `GitHub answered ${res.status}`);
    return (await res.json()) as T;
  }
}
