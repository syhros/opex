import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isTrustedPeer } from '../src/auth/auth';
import { defaultGatewayFromRoute, resolveTrustedProxies } from '../src/auth/trustedProxies';
import { createTestEnv, type TestEnv } from './helpers';

describe('trusted proxy peers', () => {
  it('trusts loopback and listed peers only', () => {
    expect(isTrustedPeer('127.0.0.1', [])).toBe(true);
    expect(isTrustedPeer('::1', [])).toBe(true);
    expect(isTrustedPeer('::ffff:127.0.0.1', [])).toBe(true);
    expect(isTrustedPeer('10.20.30.40', [])).toBe(false);
    expect(isTrustedPeer('172.17.0.1', [])).toBe(false);
    expect(isTrustedPeer('172.17.0.1', ['172.16.0.0/12'])).toBe(true);
    expect(isTrustedPeer('::ffff:172.31.255.254', ['172.16.0.0/12'])).toBe(true);
    // 172.217.x is public address space, outside 172.16.0.0/12.
    expect(isTrustedPeer('172.217.1.1', ['172.16.0.0/12'])).toBe(false);
    expect(isTrustedPeer('192.168.1.5', ['192.168.1.5'])).toBe(true);
    expect(isTrustedPeer('192.168.1.6', ['192.168.1.5'])).toBe(false);
    expect(isTrustedPeer('192.168.1.6', ['nonsense/99', 'also-bad'])).toBe(false);
  });
});

describe('TRUSTED_PROXIES', () => {
  // /proc/net/route in a container on a 172.18.0.0/16 bridge.
  const route = [
    'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
    'eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0',
    'eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
  ].join('\n');

  it('reads the container’s default gateway', () => {
    expect(defaultGatewayFromRoute(route)).toBe('172.18.0.1');
    expect(defaultGatewayFromRoute('Iface\tDestination\tGateway\n')).toBeNull();
  });

  it('turns "gateway" into that one address, not the whole Docker range', () => {
    expect(resolveTrustedProxies('gateway', '127.0.0.1', () => route)).toEqual({ proxies: ['172.18.0.1'], warnings: [] });
    expect(resolveTrustedProxies('10.0.0.5, gateway', undefined, () => route).proxies).toEqual(['10.0.0.5', '172.18.0.1']);
    const none = resolveTrustedProxies('gateway', undefined, () => '');
    expect(none.proxies).toEqual([]);
    expect(none.warnings).toHaveLength(1);
  });

  it('trusts only loopback when Docker publishes the port beyond this machine', () => {
    const open = resolveTrustedProxies('gateway', '0.0.0.0', () => route);
    expect(open.proxies).toEqual([]);
    expect(open.warnings[0]).toMatch(/published on 0\.0\.0\.0/);
    expect(resolveTrustedProxies('172.16.0.0/12', '192.168.1.10').proxies).toEqual([]);
    expect(resolveTrustedProxies('', '0.0.0.0')).toEqual({ proxies: [], warnings: [] });
  });
});

describe('Tailscale identity headers', () => {
  let env: TestEnv;
  let docker: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
    env.ctx.settings.update({ trustTailscaleHeaders: true });
    docker = await createTestEnv({ trustedProxies: ['172.16.0.0/12'] });
    docker.ctx.settings.update({ trustTailscaleHeaders: true });
  });
  afterAll(async () => {
    await env.close();
    await docker.close();
  });

  const me = (e: TestEnv, remoteAddress: string, login = 'admin') =>
    e.app.inject({ method: 'GET', url: '/api/auth/me', headers: { 'tailscale-user-login': login }, remoteAddress });

  it('signs in from tailscale serve on the same machine', async () => {
    const res = await me(env, '127.0.0.1', 'admin');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ username: 'admin', isAdmin: true });
  });

  it('matches the whole login, never just the part before the @', async () => {
    // Anyone on the tailnet called admin@somewhere must not become the local admin.
    expect((await me(env, '127.0.0.1', 'admin@example.com')).statusCode).toBe(401);
    const { users } = await import('../src/db/schema');
    env.ctx.db.insert(users).values({ username: 'sam@example.com', passwordHash: 'x', isAdmin: false }).run();
    const res = await me(env, '127.0.0.1', 'sam@example.com');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ username: 'sam@example.com', isAdmin: false });
    expect((await me(env, '127.0.0.1', 'sam@elsewhere.example')).statusCode).toBe(401);
  });

  it('ignores the header from any other peer', async () => {
    for (const ip of ['10.20.30.40', '172.17.0.1', '172.217.1.1', '192.168.1.20']) {
      expect((await me(env, ip)).statusCode, ip).toBe(401);
    }
  });

  it('trusts the Docker bridge only when it is listed', async () => {
    expect((await me(docker, '172.17.0.1')).statusCode).toBe(200);
    expect((await me(docker, '172.217.1.1')).statusCode).toBe(401);
  });

  it('ignores the header while the setting is off', async () => {
    env.ctx.settings.update({ trustTailscaleHeaders: false });
    expect((await me(env, '127.0.0.1')).statusCode).toBe(401);
    env.ctx.settings.update({ trustTailscaleHeaders: true });
  });
});

describe('signing in and out', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());

  const login = (password: string, remoteAddress = '127.0.0.1') =>
    env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password }, remoteAddress });

  it('signs in with the right password and out again', async () => {
    const res = await login('password123', '10.0.0.1');
    expect(res.statusCode).toBe(200);
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    expect(cookie).toMatch(/^opex_session=/);
    expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly/i);
    expect((await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
    expect((await env.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } })).statusCode).toBe(200);
    // The session is gone server-side, not just the cookie.
    expect((await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
  });

  it('refuses a wrong password and an unknown user alike', async () => {
    const wrong = await login('nope', '10.0.0.2');
    expect(wrong.statusCode).toBe(401);
    const unknown = await env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'nobody', password: 'x' }, remoteAddress: '10.0.0.2' });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json().message).toBe(wrong.json().message);
  });

  it('limits sign-in attempts to 10 a minute per address', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await login('nope', '10.0.0.3')).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
    // Another address is not affected.
    expect((await login('nope', '10.0.0.4')).statusCode).toBe(401);
  });

  it('still marks the cookie Secure behind an HTTPS proxy (tailscale serve)', async () => {
    const res = await env.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'password123' },
      remoteAddress: '127.0.0.1',
      headers: { 'x-forwarded-proto': 'https', host: 'opex.example.ts.net' },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/;\s*Secure/i);
  });

  it('keys the limit on the connection, so a forged X-Forwarded-For does not reset it', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await env.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'admin', password: 'nope' },
        remoteAddress: '10.0.0.9',
        headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
      });
      codes.push(res.statusCode);
    }
    expect(codes[10]).toBe(429);
  });
});

describe('what needs a session', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(() => env.close());
  const get = (url: string) => env.app.inject({ method: 'GET', url });

  it('lets health, setup status and auth probes through without one', async () => {
    expect((await get('/api/health')).statusCode).toBe(200);
    expect((await get('/api/setup/status')).statusCode).toBe(200);
    expect((await get('/api/auth/me')).statusCode).toBe(401); // reachable, says "not signed in"
  });

  it('requires one for the API and images', async () => {
    for (const url of ['/api/home', '/api/libraries', '/api/settings', '/api/downloads', '/img/1?w=320']) {
      expect((await get(url)).statusCode, url).toBe(401);
    }
  });

  it('lets stream URLs through on their capability id alone', async () => {
    // Not 401: the 128-bit session id is the credential (players that send no cookies).
    expect((await get(`/api/stream/${'a'.repeat(32)}/master.m3u8`)).statusCode).toBe(404);
    // Anything that isn't a well-formed capability id still needs a session.
    expect((await get('/api/stream/short/master.m3u8')).statusCode).toBe(401);
  });

  it('keeps admin routes for admins', async () => {
    const pw = await (await import('../src/auth/auth')).hashPassword('pw-user-1');
    const { users } = await import('../src/db/schema');
    const u = env.ctx.db.insert(users).values({ username: 'viewer', passwordHash: pw, isAdmin: false }).returning().get();
    const { token } = env.ctx.auth.createSession(u.id, 'vitest');
    const cookie = `opex_session=${token}`;
    for (const url of ['/api/settings', '/api/admin/dashboard', '/api/admin/logs', '/api/downloads/settings']) {
      expect((await env.app.inject({ method: 'GET', url, headers: { cookie } })).statusCode, url).toBe(403);
    }
    expect((await env.app.inject({ method: 'GET', url: '/api/home', headers: { cookie } })).statusCode).toBe(200);
  });
});

describe('changes from other sites', () => {
  let env: TestEnv;
  let cookie: string;
  beforeAll(async () => {
    env = await createTestEnv();
    const res = await env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'password123' } });
    cookie = String(res.headers['set-cookie']).split(';')[0]!;
  });
  afterAll(() => env.close());

  const logout = (headers: Record<string, string>) =>
    env.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, host: 'opex.local:6739', ...headers } });

  it('refuses writes a browser marks as coming from another site', async () => {
    for (const site of ['cross-site', 'same-site']) {
      const res = await logout({ 'sec-fetch-site': site });
      expect(res.statusCode, site).toBe(403);
      expect(res.json()).toMatchObject({ error: 'cross_site' });
    }
    // Older browsers without Sec-Fetch-Site: judged by Origin against the host asked for.
    expect((await logout({ origin: 'http://opex.local:8080' })).statusCode).toBe(403);
    expect((await logout({ origin: 'null' })).statusCode).toBe(403);
    // Reads are never blocked: links and <img> from anywhere still work as before.
    const read = await env.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie, 'sec-fetch-site': 'cross-site' } });
    expect(read.statusCode).toBe(200);
  });

  it('allows opex’s own pages, typed-in requests and non-browser clients', async () => {
    expect((await logout({ origin: 'http://opex.local:6739', 'x-forwarded-host': 'x' })).statusCode).toBe(200);
    const cases: Record<string, string>[] = [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, {}, { origin: 'https://opex.example.ts.net', 'x-forwarded-host': 'opex.example.ts.net' }];
    for (const headers of cases) {
      const res = await logout(headers);
      expect(res.statusCode, JSON.stringify(headers)).not.toBe(403);
    }
  });
});
