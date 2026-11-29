import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CreatedInvite, Library, RemoteServerInfo, SpeedTestResult } from '@opex/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { remoteServers } from '../src/db/schema';
import { createShareCert } from '../src/federation/certs';
import { SharingService } from '../src/federation/sharing';
import { ShareListener, shareMayPass } from '../src/federation/shareListener';
import type { Tailscale } from '../src/federation/tailscale';
import { call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let a: TestEnv;
let b: TestEnv;
let s: SeededLibrary;
let aPort: number;
const listeners: ShareListener[] = [];

beforeEach(async () => {
  a = await createTestEnv();
  s = seedBrowseLibrary(a.ctx);
  await a.app.listen({ port: 0, host: '127.0.0.1' });
  aPort = (a.app.server.address() as AddressInfo).port;
  b = await createTestEnv();
});
afterEach(async () => {
  while (listeners.length) await listeners.pop()!.stop();
  await b.close();
  await a.close();
});

async function shareListener(tls?: { key: string; cert: string }): Promise<string> {
  const l = new ShareListener({ host: '127.0.0.1', port: 0, upstreamPort: () => aPort, tls });
  await l.start();
  listeners.push(l);
  return `${tls ? 'https' : 'http'}://127.0.0.1:${l.port}`;
}

async function invite(url: string): Promise<string> {
  const r = await call<CreatedInvite>(a, 'POST', '/api/sharing/invites', { name: 'Sam', sharerName: 'Alex', libraryIds: [s.libs.films], url });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.invite;
}

describe('the sharing port', () => {
  it('lets through only friend requests', () => {
    expect(shareMayPass('POST', '/api/federation/accept', false)).toBe(true);
    expect(shareMayPass('GET', '/api/stream/0123456789abcdef0123456789abcdef/seg/1.m4s', false)).toBe(true);
    expect(shareMayPass('GET', '/api/home', false)).toBe(false);
    expect(shareMayPass('GET', '/api/home', true)).toBe(true);
    expect(shareMayPass('POST', '/api/auth/login', true)).toBe(false);
    expect(shareMayPass('GET', '/api/admin/users', true)).toBe(false);
    expect(shareMayPass('GET', '/', true)).toBe(false);
    expect(shareMayPass('GET', '/api/setup/status', true)).toBe(false);
  });

  it('answers nothing else: no web app, sign-in, admin, or cookie sessions', async () => {
    const url = await shareListener();
    expect((await fetch(`${url}/api/federation/ping`)).status).toBe(200);
    expect((await fetch(`${url}/`)).status).toBe(404);
    expect((await fetch(`${url}/api/auth/login`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status).toBe(404);
    expect((await fetch(`${url}/api/admin/users`, { headers: { authorization: 'Bearer x' } })).status).toBe(404);
    // A browser's session cookie is dropped: the main port would accept it, the sharing port won't.
    expect((await fetch(`http://127.0.0.1:${aPort}/api/home`, { headers: { cookie: a.cookie } })).status).toBe(200);
    expect((await fetch(`${url}/api/home`, { headers: { cookie: a.cookie } })).status).toBe(404);
    expect((await fetch(`${url}/api/home`, { headers: { cookie: a.cookie, authorization: 'Bearer not-a-token' } })).status).toBe(401);
  });

  it('strips Tailscale identity headers (the main port trusts them from loopback)', async () => {
    a.ctx.settings.update({ trustTailscaleHeaders: true });
    const direct = await fetch(`http://127.0.0.1:${aPort}/api/home`, { headers: { 'tailscale-user-login': 'admin' } });
    expect(direct.status).toBe(200); // loopback + header = signed in, by design for `tailscale serve`
    const url = await shareListener();
    const smuggled = await fetch(`${url}/api/home`, { headers: { 'tailscale-user-login': 'admin', authorization: 'Bearer junk' } });
    expect(smuggled.status).toBe(401);
  });

  it('refuses oversized bodies', async () => {
    const url = await shareListener();
    const res = await fetch(`${url}/api/federation/accept`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(2 * 1024 * 1024) }, body: 'x'.repeat(2 * 1024 * 1024) }).catch(() => null);
    expect(res === null || res.status === 413).toBe(true);
  });

  it('carries a whole link: accept, browse, and a speed test', async () => {
    const url = await shareListener();
    const added = await call<RemoteServerInfo>(b, 'POST', '/api/friends/servers', { invite: await invite(url) });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const libs = await call<Library[]>(b, 'GET', `/api/remote/${added.body.id}/libraries`);
    expect(libs.body.map((l) => l.name)).toEqual(['Films']);
    const speed = await call<SpeedTestResult>(b, 'POST', `/api/friends/servers/${added.body.id}/speedtest`);
    expect(speed.status, JSON.stringify(speed.body)).toBe(200);
    expect(speed.body.bytes).toBeGreaterThan(1024 * 1024);
    expect(speed.body.mbps).toBeGreaterThan(0);
    expect(speed.body.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe('router shares: HTTPS with a pinned certificate', () => {
  it('links and browses through a self-signed sharing port, pinned by the invite', async () => {
    const cert = createShareCert(['127.0.0.1']);
    const url = await shareListener({ key: cert.key, cert: cert.cert });
    const inv = `${await invite(url)}~${cert.fingerprint}`;
    const added = await call<RemoteServerInfo>(b, 'POST', '/api/friends/servers', { invite: inv });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(b.ctx.db.select().from(remoteServers).get()!.certPem).toContain('BEGIN CERTIFICATE');
    expect((await call<Library[]>(b, 'GET', `/api/remote/${added.body.id}/libraries`)).body.map((l) => l.name)).toEqual(['Films']);
  });

  it('refuses a server whose certificate doesn’t match the invite', async () => {
    const cert = createShareCert(['127.0.0.1']);
    const impostor = createShareCert(['127.0.0.1']);
    const url = await shareListener({ key: cert.key, cert: cert.cert });
    const res = await call<{ message: string }>(b, 'POST', '/api/friends/servers', { invite: `${await invite(url)}~${impostor.fingerprint}` });
    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/doesn’t match/);
  });

  it('without a fingerprint, a self-signed server is refused', async () => {
    const cert = createShareCert(['127.0.0.1']);
    const url = await shareListener({ key: cert.key, cert: cert.cert });
    expect((await call(b, 'POST', '/api/friends/servers', { invite: await invite(url) })).status).toBe(502);
  });
});

// ── The setup service, with Tailscale and the router faked ─────────────────────

function fakeTailscale(opts: { installed?: boolean; needsApproval?: boolean } = {}) {
  const state = { funnel: false, enableCalls: 0, approved: !opts.needsApproval, disabled: 0 };
  const ts = {
    installed: opts.installed ?? true,
    status: async () => ({ installed: opts.installed ?? true, running: opts.installed ?? true, dnsName: 'alex-pc.tail123.ts.net', httpsEnabled: true, error: null }),
    funnel: async (dns: string | null) => ({ on: state.funnel, url: state.funnel ? `https://${dns}:8443` : null, pointsElsewhere: false }),
    enableFunnel: async () => {
      state.enableCalls++;
      if (!state.approved) {
        state.approved = true; // the person approves in the browser; the CLI then finishes
        return { done: false, approveUrl: 'https://login.tailscale.com/f/funnel?node=abc', error: null };
      }
      state.funnel = true;
      return { done: true, approveUrl: null, error: null };
    },
    disableFunnel: async () => {
      state.disabled++;
      state.funnel = false;
    },
  };
  return { ts: ts as unknown as Tailscale, state };
}

function fakeRouter(externalIp: string) {
  const mappings: string[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const action = /#(\w+)"?$/.exec(String(req.headers.soapaction))?.[1];
      if (action === 'AddPortMapping') mappings.push(/<NewExternalPort>(\d+)/.exec(body)![1]!);
      if (action === 'DeletePortMapping') mappings.splice(mappings.indexOf(/<NewExternalPort>(\d+)/.exec(body)![1]!), 1);
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end(`<s:Envelope><s:Body><u:${action}Response><NewExternalIPAddress>${externalIp}</NewExternalIPAddress></u:${action}Response></s:Body></s:Envelope>`);
    });
  });
  return { server, mappings };
}

describe('sharing setup', () => {
  it('Tailscale: offers itself, asks for Funnel approval, then invites use the public address', async () => {
    const { ts, state } = fakeTailscale({ needsApproval: true });
    const svc = new SharingService(a.ctx, () => aPort, { tailscale: ts, findGateway: async () => null, fetch });
    a.ctx.sharing = svc;
    expect((await svc.status()).suggestTailscale).toBe(true);

    let st = await svc.setup({ mode: 'tailscale' });
    expect(st.tailscale.approveUrl).toMatch(/login\.tailscale\.com/);
    expect(st.publicUrl).toBeNull();
    expect(st.listening).toBe(true);

    st = await svc.setup({ mode: 'tailscale' }); // after approving
    expect(state.enableCalls).toBe(2);
    expect(st.publicUrl).toBe('https://alex-pc.tail123.ts.net:8443');
    expect(st.suggestTailscale).toBe(false);
    const inv = await call<CreatedInvite>(a, 'POST', '/api/sharing/invites', { name: 'Sam', sharerName: 'Alex', libraryIds: [s.libs.films] });
    expect(inv.body.invite).toMatch(/^opex:https:\/\/alex-pc\.tail123\.ts\.net:8443#[A-Za-z0-9_-]+$/);

    st = await svc.setup({ mode: 'off' });
    expect(state.disabled).toBe(1);
    expect(st.listening).toBe(false);
    await svc.stop();
  });

  it('remote access for you: Tailscale serve, and never silently takes over an address in use', async () => {
    const { ts } = fakeTailscale();
    const serve = { target: 'http://127.0.0.1:8099' as string | null };
    Object.assign(ts, {
      serveState: async (dns: string | null, port: number) => {
        const ours = serve.target === `http://127.0.0.1:${port}`;
        return { on: ours, url: ours ? `https://${dns}` : null, elsewhere: serve.target && !ours ? serve.target : null, publicFunnel: false };
      },
      enableServe: async (port: number) => {
        serve.target = `http://127.0.0.1:${port}`;
        return { error: null };
      },
      disableServe: async () => {
        serve.target = null;
      },
    });
    const svc = new SharingService(a.ctx, () => aPort, { tailscale: ts, findGateway: async () => null, fetch });
    a.ctx.sharing = svc;
    const before = (await call<{ on: boolean; elsewhere: string | null }>(a, 'GET', '/api/remote-access')).body;
    expect(before).toMatchObject({ on: false, elsewhere: 'http://127.0.0.1:8099' });
    expect((await call(a, 'PUT', '/api/remote-access', { enabled: true })).status).toBe(409);
    expect(serve.target).toBe('http://127.0.0.1:8099');
    const on = await call<{ on: boolean; url: string }>(a, 'PUT', '/api/remote-access', { enabled: true, replace: true });
    expect(on.body).toMatchObject({ on: true, url: 'https://alex-pc.tail123.ts.net' });
    const off = await call<{ on: boolean }>(a, 'PUT', '/api/remote-access', { enabled: false });
    expect(off.body.on).toBe(false);
    expect(serve.target).toBeNull();
    const kid = await call(a, 'GET', '/api/remote-access', undefined, (await import('./browse-seed')).addUser(a, 'kid').cookie);
    expect(kid.status).toBe(403);
  });

  it('Tailscale missing: says so, and invites need an address', async () => {
    const { ts } = fakeTailscale({ installed: false });
    const svc = new SharingService(a.ctx, () => aPort, { tailscale: ts, findGateway: async () => null, fetch });
    a.ctx.sharing = svc;
    const st = await svc.setup({ mode: 'tailscale' });
    expect(st.error).toMatch(/isn’t installed/);
    expect(st.suggestTailscale).toBe(false);
    expect((await call(a, 'POST', '/api/sharing/invites', { name: 'Sam', sharerName: 'Alex', libraryIds: [s.libs.films] })).status).toBe(400);
    await svc.stop();
  });

  it('router: opens the port by UPnP, keeps DuckDNS updated, and invites carry the certificate fingerprint', async () => {
    const router = fakeRouter('81.2.69.142');
    await new Promise<void>((r) => router.server.listen(0, '127.0.0.1', () => r()));
    const ctl = `http://127.0.0.1:${(router.server.address() as AddressInfo).port}/ctl`;
    const duckCalls: string[] = [];
    const fakeFetch = (async (url: string) => {
      duckCalls.push(url);
      return new Response('OK');
    }) as unknown as typeof fetch;
    const svc = new SharingService(a.ctx, () => aPort, {
      tailscale: fakeTailscale().ts,
      findGateway: async () => ({ controlUrl: ctl, serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:1', localAddress: '192.168.1.20' }),
      fetch: fakeFetch,
    });
    a.ctx.sharing = svc;
    const st = await svc.setup({ mode: 'router', externalPort: 46000, duckDomain: 'alexmovies', duckToken: 'test-token' });
    expect(st.error).toBeNull();
    expect(router.mappings).toEqual(['46000']);
    expect(duckCalls[0]).toMatch(/duckdns\.org\/update\?domains=alexmovies&token=test-token/);
    expect(st.publicUrl).toBe('https://alexmovies.duckdns.org:46000');
    expect(st.fingerprint).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(st.router).toMatchObject({ gatewayFound: true, publicAddress: '81.2.69.142', cgnat: false, hasDuckToken: true });
    const inv = await call<CreatedInvite>(a, 'POST', '/api/sharing/invites', { name: 'Sam', sharerName: 'Alex', libraryIds: [s.libs.films] });
    expect(inv.body.invite).toMatch(new RegExp(`^opex:https://alexmovies\\.duckdns\\.org:46000#[A-Za-z0-9_-]+~${st.fingerprint}$`));
    // The token never comes back out.
    expect(JSON.stringify(st)).not.toContain('test-token');

    await svc.setup({ mode: 'off' });
    expect(router.mappings).toEqual([]);
    await svc.stop();
    router.server.close();
  });

  it('router behind carrier-grade NAT: explains that port forwarding can’t work', async () => {
    const router = fakeRouter('100.72.10.5');
    await new Promise<void>((r) => router.server.listen(0, '127.0.0.1', () => r()));
    const ctl = `http://127.0.0.1:${(router.server.address() as AddressInfo).port}/ctl`;
    const svc = new SharingService(a.ctx, () => aPort, {
      tailscale: fakeTailscale().ts,
      findGateway: async () => ({ controlUrl: ctl, serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:1', localAddress: '192.168.1.20' }),
      fetch,
    });
    const st = await svc.setup({ mode: 'router' });
    expect(st.error).toMatch(/carrier-grade NAT/);
    expect(st.router.cgnat).toBe(true);
    await svc.stop();
    router.server.close();
  });

  it('router without UPnP: says how to fix it', async () => {
    const svc = new SharingService(a.ctx, () => aPort, { tailscale: fakeTailscale().ts, findGateway: async () => null, fetch });
    const st = await svc.setup({ mode: 'router' });
    expect(st.error).toMatch(/UPnP/);
    expect(st.router.gatewayFound).toBe(false);
    await svc.stop();
  });
});
