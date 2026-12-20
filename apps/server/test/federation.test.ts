import type { AddressInfo } from 'node:net';
import type { CreatedInvite, Library, RemoteServerInfo, SharingOverview } from '@opex/shared';
import { parseInvite } from '@opex/shared';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { federationLinks, libraries, remoteServers, shareInvites, userItemState, users } from '../src/db/schema';
import { linkMayCall, proxyWaits, rewriteUrls } from '../src/federation/proxy';
import { unreachable } from '../src/federation/service';
import { addUser, call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let a: TestEnv; // shares its library
let b: TestEnv; // watches A through a link
let s: SeededLibrary;
let aUrl: string;

beforeEach(async () => {
  a = await createTestEnv();
  s = seedBrowseLibrary(a.ctx);
  await a.app.listen({ port: 0, host: '127.0.0.1' });
  aUrl = `http://127.0.0.1:${(a.app.server.address() as AddressInfo).port}`;
  b = await createTestEnv();
});
afterEach(async () => {
  await b.close();
  await a.close();
});

async function invite(libraryIds: number[], name = 'Sam'): Promise<CreatedInvite> {
  const r = await call<CreatedInvite>(a, 'POST', '/api/sharing/invites', { name, sharerName: 'Alex’s opex', libraryIds, url: aUrl });
  expect(r.status).toBe(201);
  return r.body;
}

async function link(libraryIds = [s.libs.films]): Promise<RemoteServerInfo> {
  const inv = await invite(libraryIds);
  const r = await call<RemoteServerInfo>(b, 'POST', '/api/friends/servers', { invite: inv.invite });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

describe('invites', () => {
  it('parses invites in either form', () => {
    expect(parseInvite('opex:https://alex.tail.example#abcdefghijklmnopqrstuvwx')).toEqual({ url: 'https://alex.tail.example', code: 'abcdefghijklmnopqrstuvwx', fingerprint: null });
    const fp = 'A'.repeat(43);
    expect(parseInvite(`opex:https://alex.duckdns.org:46000#abcdefghijklmnopqrstuvwx~${fp}`)).toEqual({ url: 'https://alex.duckdns.org:46000', code: 'abcdefghijklmnopqrstuvwx', fingerprint: fp });
    expect(parseInvite('opex:https://alex.duckdns.org#abcdefghijklmnopqrstuvwx~short')).toBeNull();
    expect(parseInvite('http://10.0.0.2:6739/#abcdefghijklmnopqrstuvwx')?.url).toBe('http://10.0.0.2:6739');
    expect(parseInvite('not an invite')).toBeNull();
    expect(parseInvite('opex:ftp://x#abcdefghijklmnopqrstuvwx')).toBeNull();
  });

  it('links B to A, shows the shared libraries, and an invite works only once', async () => {
    const inv = await invite([s.libs.films]);
    const first = await call<RemoteServerInfo>(b, 'POST', '/api/friends/servers', { invite: inv.invite });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ name: 'Alex’s opex', url: aUrl, libraries: [{ id: s.libs.films, name: 'Films', type: 'movies' }] });
    const again = await call(b, 'POST', '/api/friends/servers', { invite: inv.invite });
    expect(again.status).toBe(403);

    const overview = (await call<SharingOverview>(a, 'GET', '/api/sharing')).body;
    expect(overview.invites).toEqual([]);
    expect(overview.links).toMatchObject([{ name: 'Sam', libraryIds: [s.libs.films] }]);
  });

  it('refuses an expired invite', async () => {
    const inv = await invite([s.libs.films]);
    a.ctx.db.update(shareInvites).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).run();
    expect((await call(b, 'POST', '/api/friends/servers', { invite: inv.invite })).status).toBe(403);
  });

  it('only admins share or link', async () => {
    const kid = addUser(a, 'kid');
    expect((await call(a, 'POST', '/api/sharing/invites', { name: 'x', sharerName: 'y', libraryIds: [s.libs.films], url: aUrl }, kid.cookie)).status).toBe(403);
    expect((await call(a, 'GET', '/api/sharing', undefined, kid.cookie)).status).toBe(403);
    const bKid = addUser(b, 'bkid');
    expect((await call(b, 'POST', '/api/friends/servers', { invite: 'opex:http://x#abcdefghijklmnopqrstuvwx' }, bKid.cookie)).status).toBe(403);
  });
});

describe('watching a friend’s server through yours', () => {
  it('shows only the shared libraries and items', async () => {
    const r = await link([s.libs.films]);
    const libs = await call<Library[]>(b, 'GET', `/api/remote/${r.id}/libraries`);
    expect(libs.status).toBe(200);
    expect(libs.body.map((l) => l.name)).toEqual(['Films']);
    expect((await call(b, 'GET', `/api/remote/${r.id}/items/${s.movies.inception}`)).status).toBe(200);
    expect((await call(b, 'GET', `/api/remote/${r.id}/items/${s.shows.bb}`)).status).toBe(404);
    expect((await call(b, 'GET', `/api/remote/${r.id}/libraries/${s.libs.tv}/items`)).status).toBe(404);
  });

  it('never shows the friend where files live on the sharer’s disks', async () => {
    const r = await link([s.libs.films]);
    const libs = await call<Library[]>(b, 'GET', `/api/remote/${r.id}/libraries`);
    expect(libs.body[0]!.paths).toEqual([]);
    const item = await call<{ files: { path: string }[] }>(b, 'GET', `/api/remote/${r.id}/items/${s.movies.inception}`);
    expect(item.body.files.length).toBeGreaterThan(0);
    for (const f of item.body.files) expect(f.path).not.toMatch(/[\\/]/);
    // The owner still sees the full paths on their own server.
    const own = await call<Library[]>(a, 'GET', '/api/libraries');
    expect(own.body.find((l) => l.id === s.libs.films)!.paths.length).toBeGreaterThan(0);
  });

  it('keeps each person’s progress on a separate shadow account on A', async () => {
    const r = await link();
    const other = addUser(b, 'jo');
    const prog = (cookie: string, positionS: number) =>
      call(b, 'POST', `/api/remote/${r.id}/progress`, { itemId: s.movies.inception, positionS, durationS: 100, state: 'paused' }, cookie);
    expect((await prog(b.cookie, 30)).status).toBe(200);
    expect((await prog(other.cookie, 70)).status).toBe(200);

    const shadows = a.ctx.db.select().from(users).where(isNotNull(users.remoteLinkId)).all();
    expect(shadows.map((u) => u.displayName).sort()).toEqual(['admin', 'jo']);
    expect(shadows.every((u) => u.passwordHash === null && !u.isAdmin)).toBe(true);
    const positions = shadows
      .map((u) => a.ctx.db.select().from(userItemState).where(and(eq(userItemState.userId, u.id), eq(userItemState.itemId, s.movies.inception))).get()?.positionS)
      .sort();
    expect(positions).toEqual([30, 70]);
    // A's own admin list doesn't show them.
    expect((await call<{ username: string }[]>(a, 'GET', '/api/admin/users')).body.map((u) => u.username)).toEqual(['admin']);
    // A's admin sees who watched.
    const people = (await call<SharingOverview>(a, 'GET', '/api/sharing')).body.links[0]!.people.map((p) => p.displayName).sort();
    expect(people).toEqual(['admin', 'jo']);
  });

  it('refuses anything beyond browsing and playback, through the proxy and directly', async () => {
    const r = await link();
    expect((await call(b, 'GET', `/api/remote/${r.id}/admin/users`)).status).toBe(403);
    expect((await call(b, 'GET', `/api/remote/${r.id}/sharing`)).status).toBe(403);
    expect((await call(b, 'POST', `/api/remote/${r.id}/libraries`, { name: 'x' })).status).toBe(403);
    expect((await call(b, 'GET', `/api/remote/${r.id}/../admin/users`)).status).not.toBe(200);

    const stored = b.ctx.db.select().from(remoteServers).get()!;
    const direct = await fetch(`${aUrl}/api/admin/users`, { headers: { authorization: `Bearer ${stored.token}`, 'x-opex-remote-user-id': '1' } });
    expect(direct.status).toBe(403);
    const settings = await fetch(`${aUrl}/api/admin/settings`, { headers: { authorization: `Bearer ${stored.token}` } });
    expect(settings.status).toBe(403);
    const wrong = await fetch(`${aUrl}/api/home`, { headers: { authorization: 'Bearer not-a-real-token', 'x-opex-remote-user-id': '1' } });
    expect(wrong.status).toBe(401);
  });

  it('never sends the token to the browser', async () => {
    const r = await link();
    const list = await call<RemoteServerInfo[]>(b, 'GET', '/api/friends/servers');
    expect(JSON.stringify(list.body)).not.toContain(b.ctx.db.select().from(remoteServers).get()!.token);
    expect(list.body[0]!.id).toBe(r.id);
  });

  it('shows which opex version the friend runs, asking once for links made before it was kept', async () => {
    const r = await link();
    expect(r.version).toBe(a.ctx.config.version);
    b.ctx.db.update(remoteServers).set({ version: null }).run();
    expect((await call<RemoteServerInfo[]>(b, 'GET', '/api/friends/servers')).body[0]!.version).toBeNull();
    await expect.poll(() => b.ctx.db.select().from(remoteServers).get()!.version).toBe(a.ctx.config.version);
    expect((await call<RemoteServerInfo[]>(b, 'GET', '/api/friends/servers')).body[0]!.version).toBe(a.ctx.config.version);
  });

  it('follows A’s admin changing the shared libraries', async () => {
    const r = await link([s.libs.films]);
    await call(b, 'POST', `/api/remote/${r.id}/progress`, { itemId: s.movies.inception, positionS: 5, durationS: 100, state: 'paused' });
    const linkId = a.ctx.db.select().from(federationLinks).get()!.id;
    expect((await call(a, 'PATCH', `/api/sharing/links/${linkId}`, { libraryIds: [s.libs.tv] })).status).toBe(200);
    expect((await call<Library[]>(b, 'GET', `/api/remote/${r.id}/libraries`)).body.map((l) => l.name)).toEqual(['TV']);
    const refreshed = (await call<RemoteServerInfo>(b, 'POST', `/api/friends/servers/${r.id}/refresh`)).body;
    expect(refreshed.libraries.map((l) => l.name)).toEqual(['TV']);
  });

  it('revoking cuts access and deletes the shadow accounts', async () => {
    const r = await link();
    await call(b, 'POST', `/api/remote/${r.id}/progress`, { itemId: s.movies.inception, positionS: 5, durationS: 100, state: 'paused' });
    const linkId = a.ctx.db.select().from(federationLinks).get()!.id;
    expect((await call(a, 'DELETE', `/api/sharing/links/${linkId}`)).status).toBe(200);
    expect(a.ctx.db.select().from(users).where(isNotNull(users.remoteLinkId)).all()).toEqual([]);
    expect((await call(b, 'GET', `/api/remote/${r.id}/libraries`)).status).toBe(401);
    const refreshed = (await call<RemoteServerInfo>(b, 'POST', `/api/friends/servers/${r.id}/refresh`)).body;
    expect(refreshed.lastError).toMatch(/removed/);
  });

  it('removing the friend on B also drops the link on A', async () => {
    const r = await link();
    expect((await call(b, 'DELETE', `/api/friends/servers/${r.id}`)).status).toBe(200);
    expect((await call(b, 'GET', '/api/friends/servers')).body).toEqual([]);
    expect(a.ctx.db.select().from(federationLinks).all()).toEqual([]);
  });

  it('an unknown or unreachable friend is a clear error', async () => {
    expect((await call(b, 'GET', '/api/remote/999/libraries')).status).toBe(404);
    const r = await link();
    await a.app.close();
    const res = await call<{ message: string }>(b, 'GET', `/api/remote/${r.id}/libraries`);
    expect(res.status).toBe(502);
  });
});

describe('proxy rules', () => {
  it('allows browsing, playback and artwork only', () => {
    expect(linkMayCall('GET', '/api/home')).toBe(true);
    expect(linkMayCall('GET', '/img/12')).toBe(true);
    expect(linkMayCall('POST', '/api/playback/sessions')).toBe(true);
    expect(linkMayCall('GET', '/api/stream/0123456789abcdef0123456789abcdef/seg/1.m4s')).toBe(true);
    expect(linkMayCall('GET', '/api/admin/users')).toBe(false);
    expect(linkMayCall('POST', '/api/libraries')).toBe(false);
    expect(linkMayCall('DELETE', '/api/items/1/watched')).toBe(false);
    expect(linkMayCall('GET', '/api/downloads')).toBe(false);
  });

  it('re-points a playback session’s URLs through this server', () => {
    const session = {
      id: 'x',
      url: '/api/stream/abc/master.m3u8',
      fontsUrl: '/api/stream/abc/fonts',
      subtitles: [{ vttUrl: '/api/stream/abc/subs/3.vtt', assUrl: null, title: '/api/not-a-url-key' }],
      trickplay: { urlTemplate: '/api/files/7/trickplay/{index}.jpg' },
    };
    expect(rewriteUrls(session, '/api/remote/2')).toEqual({
      id: 'x',
      url: '/api/remote/2/stream/abc/master.m3u8',
      fontsUrl: '/api/remote/2/stream/abc/fonts',
      subtitles: [{ vttUrl: '/api/remote/2/stream/abc/subs/3.vtt', assUrl: null, title: '/api/not-a-url-key' }],
      trickplay: { urlTemplate: '/api/remote/2/files/7/trickplay/{index}.jpg' },
    });
  });
});

describe('a friend’s server can’t run script on yours', () => {
  it('serves only media, playlist, subtitle, font, image and JSON types from a friend, never HTML or script', async () => {
    const r = await link();
    // The friend's server turns hostile: every stream URL answers with whatever type it names.
    const http = await import('node:http');
    const evil = http.createServer((req, res) => {
      const type = decodeURIComponent(new URL(req.url!, 'http://x').searchParams.get('t') ?? 'text/html');
      res.writeHead(200, { 'content-type': type });
      res.end('<script src="/api/remote/1/stream/00000000000000000000000000000000/x.js"></script>');
    });
    await new Promise<void>((done) => evil.listen(0, '127.0.0.1', done));
    try {
      const evilUrl = `http://127.0.0.1:${(evil.address() as AddressInfo).port}`;
      b.ctx.db.update(remoteServers).set({ url: evilUrl }).where(eq(remoteServers.id, r.id)).run();
      const get = (t: string) =>
        b.app.inject({ method: 'GET', url: `/api/remote/${r.id}/stream/${'a'.repeat(32)}/x?t=${encodeURIComponent(t)}` });

      for (const t of ['text/html; charset=utf-8', 'application/javascript', 'text/javascript', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', '']) {
        const res = await get(t);
        expect(res.headers['content-type'], t).toBe('application/octet-stream');
        expect(res.headers['content-disposition'], t).toBe('attachment');
        expect(res.headers['content-security-policy'], t).toBe("sandbox; default-src 'none'");
      }
      for (const t of ['application/vnd.apple.mpegurl', 'video/mp2t', 'video/x-matroska', 'text/vtt; charset=utf-8', 'text/x-ssa; charset=utf-8', 'font/ttf', 'image/jpeg']) {
        const res = await get(t);
        expect(res.headers['content-type'], t).toBe(t);
        expect(res.headers['content-security-policy'], t).toBe("sandbox; default-src 'none'");
        expect(res.headers['content-disposition'], t).toBeUndefined();
      }
    } finally {
      await new Promise((done) => evil.close(done));
    }
  });
});

describe('a friend’s server that says nothing', () => {
  it('gives up on a request, then leaves them out of lists for a while', async () => {
    const r = await link();
    // The friend's server takes the connection and never answers.
    const net = await import('node:net');
    const sockets: { destroy: () => void }[] = [];
    const mute = net.createServer((sock) => void sockets.push(sock.on('error', () => undefined)));
    await new Promise<void>((done) => mute.listen(0, '127.0.0.1', done));
    const was = { ...proxyWaits };
    proxyWaits.answer = 300;
    try {
      b.ctx.db.update(remoteServers).set({ url: `http://127.0.0.1:${(mute.address() as AddressInfo).port}` }).where(eq(remoteServers.id, r.id)).run();
      const started = Date.now();
      const res = await b.app.inject({ method: 'GET', url: `/api/remote/${r.id}/items/${s.movies.inception}`, headers: { cookie: b.cookie } });
      expect(res.statusCode).toBe(504);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(b.ctx.db.select().from(remoteServers).get()!.lastError).toBe('Unreachable: no answer in time');

      // Lists no longer wait on them: the joined library comes back at once, with only this server's titles.
      const lib = b.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [b.dir] }).returning().get();
      const t0 = Date.now();
      const list = await b.app.inject({ method: 'GET', url: `/api/joined/libraries/${lib.id}/items?limit=5`, headers: { cookie: b.cookie } });
      expect(list.statusCode).toBe(200);
      expect(Date.now() - t0).toBeLessThan(2_000);
    } finally {
      Object.assign(proxyWaits, was);
      for (const sock of sockets) sock.destroy();
      await new Promise((done) => mute.close(done));
    }
  });
});

describe('a friend who shares less', () => {
  it('keeps what they still share, and their list catches up', async () => {
    await link([s.libs.films, s.libs.tv]);
    const links = (await call<SharingOverview>(a, 'GET', '/api/sharing')).body.links;
    await call(a, 'PATCH', `/api/sharing/links/${links[0]!.id}`, { libraryIds: [s.libs.films] });

    const films = b.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [b.dir] }).returning().get();
    const shows = b.ctx.db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [b.dir] }).returning().get();
    const get = (url: string) => b.app.inject({ method: 'GET', url, headers: { cookie: b.cookie } });
    // Their TV is gone (404 there): that isn't them being unreachable.
    expect((await get(`/api/joined/libraries/${shows.id}/items?limit=50`)).statusCode).toBe(200);
    const list = (await get(`/api/joined/libraries/${films.id}/items?limit=50`)).json() as { items: { remote?: unknown }[] };
    expect(list.items.some((i) => i.remote)).toBe(true);
    await expect.poll(() => b.ctx.db.select().from(remoteServers).get()!.libraries.map((l) => l.type)).toEqual(['movies']);
    expect(b.ctx.db.select().from(remoteServers).get()!.lastError).toBeNull();
  });

  it('a library they share later shows up without pressing Refresh', async () => {
    await link([s.libs.films]);
    const links = (await call<SharingOverview>(a, 'GET', '/api/sharing')).body.links;
    await call(a, 'PATCH', `/api/sharing/links/${links[0]!.id}`, { libraryIds: [s.libs.films, s.libs.tv] });
    // Listing friends asks them again in the background (at most every half hour).
    await call(b, 'GET', '/api/friends/servers');
    await expect.poll(() => b.ctx.db.select().from(remoteServers).get()!.libraries.map((l) => l.type).sort()).toEqual(['movies', 'shows']);
  });
});

describe('why a friend can’t be reached, in plain words', () => {
  it('names the usual network failures', () => {
    const net = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });
    expect(unreachable(net('ECONNREFUSED'))).toBe('Unreachable: nothing is answering at that address (is their opex running?)');
    expect(unreachable(net('ENOTFOUND'))).toBe('Unreachable: their address can’t be found');
    expect(unreachable(net('ECONNRESET'))).toBe('Unreachable: the connection dropped');
    expect(unreachable(net('UND_ERR_CONNECT_TIMEOUT'))).toBe('Unreachable: no answer in time');
    expect(unreachable(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe('Unreachable: no answer in time');
    expect(unreachable(new DOMException('This operation was aborted', 'AbortError'))).toBe('Unreachable: no answer in time');
    expect(unreachable(new Error('timed out'))).toBe('Unreachable: no answer in time');
    expect(unreachable(new Error('something odd'))).toBe('Unreachable: something odd');
  });
});
