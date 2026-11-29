/**
 * How friends' servers reach this one. One of:
 *  - off:       no sharing port (friends can still use an address you set up yourself)
 *  - tailscale: the sharing port on 127.0.0.1, published by Tailscale Funnel as
 *               https://<this machine>.ts.net:8443 (Tailscale adds the certificate)
 *  - router:    the sharing port on every interface with a self-signed certificate, opened on the
 *               home router by UPnP, and named by DuckDNS so it survives address changes
 * Either way the sharing port answers only friends' token requests (shareListener.ts).
 */
import { FUNNEL_PORT, Tailscale, type TailscaleStatus } from './tailscale';
import { ShareListener } from './shareListener';
import { loadOrCreateShareCert, type ShareCert } from './certs';
import { addPortMapping, deletePortMapping, externalAddress, findGateway, isPrivateAddress, type Gateway } from './upnp';
import { duckDnsHost, updateDuckDns, validDuckDomain, type DuckDnsConfig } from './ddns';
import type { RemoteAccessStatus, SharingMode, SharingSetupInput, SharingSetupStatus } from '@opex/shared';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';

const KEY = 'sharing';
const LEASE_S = 3600;
const RENEW_MS = 20 * 60_000;

interface Stored {
  mode: SharingMode;
  externalPort: number;
  duck: DuckDnsConfig | null;
  suggestionDismissed: boolean;
}

export interface SharingDeps {
  tailscale: Tailscale;
  findGateway: typeof findGateway;
  fetch: typeof fetch;
}

export class SharingService {
  private listener: ShareListener | null = null;
  private timer: NodeJS.Timeout | null = null;
  private gateway: Gateway | null = null;
  private gatewayChecked = false;
  private cert: ShareCert | null = null;
  private lastError: string | null = null;
  private approveUrl: string | null = null;
  private publicAddress: string | null = null;
  private ts: TailscaleStatus | null = null;
  private funnelOn = false;
  private funnelElsewhere = false;

  constructor(
    private readonly ctx: Pick<Ctx, 'config' | 'settings' | 'log'>,
    private readonly upstreamPort: () => number,
    private readonly deps: SharingDeps = { tailscale: new Tailscale(), findGateway, fetch },
  ) {}

  private stored(): Stored {
    const v = this.ctx.settings.getValue<Partial<Stored>>(KEY) ?? {};
    return {
      mode: v.mode ?? 'off',
      externalPort: v.externalPort ?? this.ctx.config.sharePort,
      duck: v.duck ?? null,
      suggestionDismissed: v.suggestionDismissed ?? false,
    };
  }

  private save(s: Stored) {
    this.ctx.settings.setValue(KEY, s);
  }

  get mode(): SharingMode {
    return this.stored().mode;
  }

  /** The address invites use, when the current method is working. */
  publicUrl(): string | null {
    const s = this.stored();
    if (!this.listener) return null;
    if (s.mode === 'tailscale') return this.funnelOn && this.ts?.dnsName ? `https://${this.ts.dnsName}:${FUNNEL_PORT}` : null;
    if (s.mode === 'router') return s.duck ? `https://${duckDnsHost(s.duck)}:${s.externalPort}` : this.publicAddress ? `https://${this.publicAddress}:${s.externalPort}` : null;
    return null;
  }

  fingerprint(): string | null {
    return this.stored().mode === 'router' ? (this.cert?.fingerprint ?? null) : null;
  }

  /** Start whatever was set up last time (at boot). Problems are reported, not thrown. */
  async start(): Promise<void> {
    await this.apply(this.stored()).catch((err: unknown) => {
      this.lastError = (err as Error).message;
      this.ctx.log.warn({ err }, 'sharing setup failed');
    });
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.gateway) await deletePortMapping(this.gateway, this.stored().externalPort).catch(() => undefined);
    await this.listener?.stop();
    this.listener = null;
  }

  async setup(input: SharingSetupInput): Promise<SharingSetupStatus> {
    const cur = this.stored();
    const next: Stored = {
      mode: input.mode,
      externalPort: input.externalPort ?? cur.externalPort,
      duck: cur.duck,
      suggestionDismissed: input.dismissSuggestion ?? (cur.suggestionDismissed || input.mode !== 'off'),
    };
    if (input.duckDomain !== undefined) {
      const domain = input.duckDomain.replace(/\.duckdns\.org$/i, '');
      if (!domain) next.duck = null;
      else {
        if (!validDuckDomain(domain)) throw new HttpError(400, 'bad_domain', 'Use just the DuckDNS name, e.g. "alexmovies"');
        const token = input.duckToken || cur.duck?.token;
        if (!token) throw new HttpError(400, 'no_token', 'Enter your DuckDNS token');
        next.duck = { domain, token };
      }
    }
    // Turning a method off undoes what it set up.
    if (cur.mode === 'tailscale' && next.mode !== 'tailscale' && this.funnelOn) await this.deps.tailscale.disableFunnel().catch(() => undefined);
    if (cur.mode === 'router' && next.mode !== 'router' && this.gateway) await deletePortMapping(this.gateway, cur.externalPort).catch(() => undefined);
    this.save(next);
    this.lastError = null;
    try {
      await this.apply(next);
    } catch (err) {
      this.lastError = (err as Error).message;
    }
    return this.status();
  }

  private async ensureListener(router: boolean): Promise<void> {
    const wantHost = router ? '0.0.0.0' : this.ctx.config.shareHost;
    const wantTls = router;
    const current = this.listener as (ShareListener & { _host?: string; _tls?: boolean }) | null;
    if (current && current._host === wantHost && current._tls === wantTls) return;
    await this.listener?.stop();
    this.listener = null;
    if (router) {
      const s = this.stored();
      this.cert = loadOrCreateShareCert(this.ctx.config.dataDir, s.duck ? [duckDnsHost(s.duck)] : []);
    }
    const l = new ShareListener({
      host: wantHost,
      port: this.ctx.config.sharePort,
      upstreamPort: this.upstreamPort,
      tls: router && this.cert ? { key: this.cert.key, cert: this.cert.cert } : undefined,
      onError: (err) => this.ctx.log.warn({ err }, 'sharing port error'),
    }) as ShareListener & { _host?: string; _tls?: boolean };
    try {
      await l.start();
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      throw new Error(e.code === 'EADDRINUSE' ? `Port ${this.ctx.config.sharePort} is used by another program (set SHARE_PORT to change it)` : e.message);
    }
    l._host = wantHost;
    l._tls = wantTls;
    this.listener = l;
  }

  private async apply(s: Stored): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.approveUrl = null;
    if (s.mode === 'off') {
      await this.listener?.stop();
      this.listener = null;
      return;
    }
    if (s.mode === 'tailscale') {
      await this.ensureListener(false);
      await this.refreshTailscale();
      if (!this.ts?.installed) throw new Error('Tailscale isn’t installed on this computer');
      if (!this.ts.running) throw new Error(this.ts.error ?? 'Tailscale isn’t signed in');
      if (!this.funnelOn) {
        const r = await this.deps.tailscale.enableFunnel(this.listener!.port ?? this.ctx.config.sharePort);
        this.approveUrl = r.approveUrl;
        if (r.error) throw new Error(r.error);
        await this.refreshTailscale();
      }
      return;
    }
    // Router
    await this.ensureListener(true);
    await this.refreshRouter(s);
    this.timer = setInterval(() => void this.refreshRouter(this.stored()).catch(() => undefined), RENEW_MS);
    this.timer.unref();
  }

  private async refreshTailscale(): Promise<void> {
    this.ts = await this.deps.tailscale.status();
    const f = await this.deps.tailscale.funnel(this.ts.dnsName, this.listener?.port ?? this.ctx.config.sharePort);
    this.funnelOn = f.on;
    this.funnelElsewhere = f.pointsElsewhere;
    if (f.on) this.approveUrl = null;
  }

  private async refreshRouter(s: Stored): Promise<void> {
    if (!this.gateway) {
      this.gateway = await this.deps.findGateway(3000);
      this.gatewayChecked = true;
    }
    if (!this.gateway) throw new Error('No router answered UPnP: turn on UPnP in your router, or forward the port by hand');
    await addPortMapping(this.gateway, s.externalPort, this.listener?.port ?? this.ctx.config.sharePort, LEASE_S);
    this.publicAddress = await externalAddress(this.gateway).catch(() => null);
    if (this.publicAddress && isPrivateAddress(this.publicAddress)) {
      throw new Error('Your router has no public internet address (carrier-grade NAT), so friends can’t reach it this way. Use Tailscale instead.');
    }
    if (s.duck) await updateDuckDns(s.duck, this.deps.fetch);
  }

  /** Private remote access for this server's own people (Tailscale serve on the main port). */
  async remoteAccess(): Promise<RemoteAccessStatus> {
    const ts = await this.deps.tailscale.status();
    const st = await this.deps.tailscale.serveState(ts.dnsName, this.upstreamPort());
    return { installed: ts.installed, running: ts.running, dnsName: ts.dnsName, on: st.on, url: st.url, elsewhere: st.elsewhere, error: ts.installed && !ts.running ? (ts.error ?? 'Tailscale isn’t signed in') : null };
  }

  async setRemoteAccess(on: boolean, replace = false): Promise<RemoteAccessStatus> {
    const cur = await this.remoteAccess();
    if (on && !cur.on) {
      if (!cur.installed) throw new HttpError(409, 'no_tailscale', 'Tailscale isn’t installed on this computer');
      if (cur.elsewhere && !replace) throw new HttpError(409, 'in_use', `Your Tailscale address already points at ${cur.elsewhere}`);
      const r = await this.deps.tailscale.enableServe(this.upstreamPort());
      if (r.error) throw new HttpError(502, 'tailscale_failed', r.error);
    }
    if (!on && cur.on) await this.deps.tailscale.disableServe();
    return this.remoteAccess();
  }

  async status(): Promise<SharingSetupStatus> {
    const s = this.stored();
    if (s.mode !== 'router') await this.refreshTailscale().catch(() => undefined);
    const ts = this.ts ?? { installed: false, running: false, dnsName: null, httpsEnabled: false, error: null };
    const port = this.listener?.port ?? this.ctx.config.sharePort;
    return {
      mode: s.mode,
      port,
      listening: !!this.listener,
      publicUrl: this.publicUrl(),
      fingerprint: this.fingerprint(),
      error: this.lastError,
      suggestTailscale: s.mode === 'off' && !s.suggestionDismissed && ts.installed && ts.running,
      tailscale: {
        installed: ts.installed,
        running: ts.running,
        dnsName: ts.dnsName,
        httpsEnabled: ts.httpsEnabled,
        funnelOn: this.funnelOn,
        funnelPointsElsewhere: this.funnelElsewhere,
        approveUrl: this.approveUrl,
        manualCommand: `tailscale funnel --bg --https=${FUNNEL_PORT} http://127.0.0.1:${port}`,
      },
      router: {
        externalPort: s.externalPort,
        duckDomain: s.duck?.domain ?? null,
        hasDuckToken: !!s.duck?.token,
        gatewayFound: this.gatewayChecked ? !!this.gateway : null,
        publicAddress: this.publicAddress,
        cgnat: !!this.publicAddress && isPrivateAddress(this.publicAddress),
      },
    };
  }
}
