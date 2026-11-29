/**
 * Tailscale on this machine, through its own CLI: is it installed and signed in, what is this
 * machine's name, and Funnel for the sharing port (a public HTTPS address on port 8443 that
 * Tailscale forwards to 127.0.0.1:<sharing port>). Nothing here talks to Tailscale's servers
 * directly; the CLI does, as the signed-in user.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const FUNNEL_PORT = 8443;

export interface TailscaleStatus {
  installed: boolean;
  /** Signed in and connected. */
  running: boolean;
  /** This machine's MagicDNS name, e.g. "my-pc.your-tailnet.ts.net" (no trailing dot). */
  dnsName: string | null;
  /** HTTPS certificates are enabled for the tailnet (needed for Serve/Funnel). */
  httpsEnabled: boolean;
  error: string | null;
}

export interface FunnelState {
  on: boolean;
  /** https://<dnsName>:8443 when on. */
  url: string | null;
  /** Funnel exists but points somewhere else (another app or an old port). */
  pointsElsewhere: boolean;
}

type Exec = (file: string, args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>;

export const realExec: Exec = (file, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : '')) });
    });
  });

/** The tailscale CLI: TAILSCALE_PATH, the usual install locations, then PATH. */
export function findTailscale(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): string | null {
  if (env.TAILSCALE_PATH) return exists(env.TAILSCALE_PATH) ? env.TAILSCALE_PATH : null;
  const fixed = [
    'C:\\Program Files\\Tailscale\\tailscale.exe',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/usr/sbin/tailscale',
  ];
  for (const f of fixed) if (exists(f)) return f;
  const names = process.platform === 'win32' ? ['tailscale.exe'] : ['tailscale'];
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (exists(p)) return p;
    }
  }
  return null;
}

export class Tailscale {
  private found: string | null = null;

  /**
   * `bin` is the CLI, or a finder that is asked again until it finds one: Tailscale installed
   * while opex runs is noticed the next time anyone looks, without a restart.
   */
  constructor(
    private readonly locate: string | null | (() => string | null) = () => findTailscale(),
    private readonly exec: Exec = realExec,
  ) {}

  private get bin(): string | null {
    if (typeof this.locate !== 'function') return this.locate;
    this.found ??= this.locate();
    return this.found;
  }

  get installed(): boolean {
    return this.bin !== null;
  }

  async status(): Promise<TailscaleStatus> {
    if (!this.bin) return { installed: false, running: false, dnsName: null, httpsEnabled: false, error: null };
    const r = await this.exec(this.bin, ['status', '--json'], 8000);
    try {
      const j = JSON.parse(r.stdout) as { BackendState?: string; Self?: { DNSName?: string }; CertDomains?: string[] | null };
      return {
        installed: true,
        running: j.BackendState === 'Running',
        dnsName: j.Self?.DNSName ? j.Self.DNSName.replace(/\.$/, '') : null,
        httpsEnabled: Array.isArray(j.CertDomains) && j.CertDomains.length > 0,
        error: j.BackendState && j.BackendState !== 'Running' ? `Tailscale is ${j.BackendState}` : null,
      };
    } catch {
      return { installed: true, running: false, dnsName: null, httpsEnabled: false, error: (r.stderr || r.stdout).trim().slice(0, 300) || 'Tailscale didn’t answer' };
    }
  }

  /** Is Funnel on for port 8443, and does it point at our sharing port? */
  async funnel(dnsName: string | null, sharePort: number): Promise<FunnelState> {
    if (!this.bin || !dnsName) return { on: false, url: null, pointsElsewhere: false };
    const r = await this.exec(this.bin, ['funnel', 'status', '--json'], 8000);
    try {
      const j = JSON.parse(r.stdout || '{}') as {
        AllowFunnel?: Record<string, boolean>;
        Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
      };
      const key = `${dnsName}:${FUNNEL_PORT}`;
      const allowed = !!j.AllowFunnel?.[key];
      const proxy = j.Web?.[key]?.Handlers?.['/']?.Proxy ?? '';
      const ours = new RegExp(`^(http://)?(127\\.0\\.0\\.1|localhost):${sharePort}/?$`).test(proxy);
      return { on: allowed && ours, url: allowed && ours ? `https://${dnsName}:${FUNNEL_PORT}` : null, pointsElsewhere: allowed && !!proxy && !ours };
    } catch {
      return { on: false, url: null, pointsElsewhere: false };
    }
  }

  /**
   * Turn Funnel on for the sharing port. The first time on a tailnet, Tailscale prints a link to
   * approve Funnel and waits: that link is returned (the command keeps waiting in the background
   * and finishes by itself once approved).
   */
  enableFunnel(sharePort: number, waitMs = 20_000): Promise<{ done: boolean; approveUrl: string | null; error: string | null }> {
    const bin = this.bin;
    if (!bin) return Promise.resolve({ done: false, approveUrl: null, error: 'Tailscale isn’t installed' });
    return new Promise((resolve) => {
      const child = spawn(bin, ['funnel', '--bg', `--https=${FUNNEL_PORT}`, `http://127.0.0.1:${sharePort}`], { windowsHide: true });
      let out = '';
      let settled = false;
      const finish = (v: { done: boolean; approveUrl: string | null; error: string | null }) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      const onData = (b: Buffer) => {
        out += b.toString();
        const url = /https:\/\/login\.tailscale\.com\/\S+/.exec(out)?.[0];
        if (url) finish({ done: false, approveUrl: url, error: null });
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', (err) => finish({ done: false, approveUrl: null, error: err.message }));
      child.on('exit', (code) => finish(code === 0 ? { done: true, approveUrl: null, error: null } : { done: false, approveUrl: null, error: out.trim().slice(0, 400) || `tailscale exited ${code}` }));
      // Let an approval wait run on (up to 10 minutes) after we've answered.
      setTimeout(() => finish({ done: false, approveUrl: null, error: out.trim().slice(0, 400) || 'Tailscale is taking a while; check it’s signed in.' }), waitMs);
      setTimeout(() => child.kill(), 10 * 60_000).unref();
    });
  }

  /**
   * Private remote access for this server's own people: `tailscale serve` on port 443, reachable
   * only from devices signed in to the same tailnet. Reports where 443 points if it isn't us.
   */
  async serveState(dnsName: string | null, mainPort: number): Promise<{ on: boolean; url: string | null; elsewhere: string | null; publicFunnel: boolean }> {
    if (!this.bin || !dnsName) return { on: false, url: null, elsewhere: null, publicFunnel: false };
    const r = await this.exec(this.bin, ['serve', 'status', '--json'], 8000);
    try {
      const j = JSON.parse(r.stdout || '{}') as { AllowFunnel?: Record<string, boolean>; Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> };
      const key = `${dnsName}:443`;
      const proxy = j.Web?.[key]?.Handlers?.['/']?.Proxy ?? '';
      const ours = new RegExp(`^(http://)?(127\\.0\\.0\\.1|localhost):${mainPort}/?$`).test(proxy);
      return { on: ours, url: ours ? `https://${dnsName}` : null, elsewhere: proxy && !ours ? proxy : null, publicFunnel: !!j.AllowFunnel?.[key] };
    } catch {
      return { on: false, url: null, elsewhere: null, publicFunnel: false };
    }
  }

  async enableServe(mainPort: number): Promise<{ error: string | null }> {
    if (!this.bin) return { error: 'Tailscale isn’t installed' };
    const r = await this.exec(this.bin, ['serve', '--bg', '--https=443', `http://127.0.0.1:${mainPort}`], 20_000);
    return { error: r.code === 0 ? null : (r.stderr || r.stdout).trim().slice(0, 400) || `tailscale exited ${r.code}` };
  }

  async disableServe(): Promise<void> {
    if (!this.bin) return;
    await this.exec(this.bin, ['serve', '--https=443', 'off'], 10_000);
  }

  async disableFunnel(): Promise<void> {
    if (!this.bin) return;
    await this.exec(this.bin, ['funnel', `--https=${FUNNEL_PORT}`, 'off'], 10_000);
  }
}
