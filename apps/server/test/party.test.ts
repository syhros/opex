import type { PartyState, ServerEvent } from '@opex/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PartyService, newCode } from '../src/services/party';
import { call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let s: SeededLibrary;
let sam: string;
let samId: number;

beforeEach(async () => {
  env = await createTestEnv();
  s = seedBrowseLibrary(env.ctx);
  const u = await call<{ id: number }>(env, 'POST', '/api/admin/users', { username: 'sam', password: 'longenough1' });
  samId = u.body.id;
  const res = await env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'sam', password: 'longenough1' } });
  const set = res.headers['set-cookie'];
  sam = ((Array.isArray(set) ? set[0] : set) ?? '').split(';')[0] ?? '';
});
afterEach(async () => {
  await env.close();
});

describe('watch together', () => {
  it('makes readable codes', () => {
    for (let i = 0; i < 50; i++) expect(newCode()).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
  });

  it('opens a room, lets another user join by code, and keeps play, pause and seek in step', async () => {
    const events: { userId: number | null; e: ServerEvent }[] = [];
    const orig = env.ctx.events.publish.bind(env.ctx.events);
    env.ctx.events.publish = (userId, e) => {
      events.push({ userId, e });
      orig(userId, e);
    };
    const made = await call<PartyState>(env, 'POST', '/api/party', { itemId: s.movies.inception });
    expect(made.status).toBe(200);
    const code = made.body.code;
    expect(made.body).toMatchObject({ playing: false, positionS: 0, waitForAll: true, members: [{ isHost: true }] });

    const joined = await call<PartyState>(env, 'POST', `/api/party/${code.toLowerCase()}/join`, undefined, sam);
    expect(joined.status).toBe(200);
    expect(joined.body.members.map((m) => m.name)).toContain('sam');

    const played = await call<PartyState>(env, 'POST', `/api/party/${code}/control`, { action: 'play', positionS: 42 }, sam);
    expect(played.body).toMatchObject({ playing: true, positionS: 42 });
    // Both members hear about it.
    const to = events.filter((x) => x.e.type === 'party' && x.e.state?.playing).map((x) => x.userId);
    expect(to).toEqual(expect.arrayContaining([env.adminId, samId]));

    const rev = played.body.rev;
    const seek = await call<PartyState>(env, 'POST', `/api/party/${code}/control`, { action: 'seek', positionS: 600 });
    expect(seek.body).toMatchObject({ playing: true, positionS: 600, rev: rev + 1 });
  });

  it('pauses for someone loading and carries on when they catch up', async () => {
    const made = await call<PartyState>(env, 'POST', '/api/party', { itemId: s.movies.inception });
    const code = made.body.code;
    await call(env, 'POST', `/api/party/${code}/join`, undefined, sam);
    await call(env, 'POST', `/api/party/${code}/control`, { action: 'play', positionS: 10 });
    const loading = await call<PartyState>(env, 'POST', `/api/party/${code}/report`, { positionS: 10, buffering: true }, sam);
    expect(loading.body).toMatchObject({ playing: false, waitingFor: ['sam'] });
    const back = await call<PartyState>(env, 'POST', `/api/party/${code}/report`, { positionS: 10, buffering: false }, sam);
    expect(back.body).toMatchObject({ playing: true, waitingFor: [] });
    // Only the host turns waiting off.
    expect((await call(env, 'PUT', `/api/party/${code}/settings`, { waitForAll: false }, sam)).status).toBe(403);
    expect((await call<PartyState>(env, 'PUT', `/api/party/${code}/settings`, { waitForAll: false })).body.waitForAll).toBe(false);
    const again = await call<PartyState>(env, 'POST', `/api/party/${code}/report`, { positionS: 12, buffering: true }, sam);
    expect(again.body.playing).toBe(true);
  });

  it('a person pausing isn’t undone when the loading member catches up', async () => {
    const made = await call<PartyState>(env, 'POST', '/api/party', { itemId: s.movies.inception });
    const code = made.body.code;
    await call(env, 'POST', `/api/party/${code}/join`, undefined, sam);
    await call(env, 'POST', `/api/party/${code}/control`, { action: 'play', positionS: 0 });
    await call(env, 'POST', `/api/party/${code}/report`, { positionS: 0, buffering: true }, sam);
    await call(env, 'POST', `/api/party/${code}/control`, { action: 'pause', positionS: 5 });
    const back = await call<PartyState>(env, 'POST', `/api/party/${code}/report`, { positionS: 5, buffering: false }, sam);
    expect(back.body.playing).toBe(false);
  });

  it('hands the room on when the host leaves, closes it when everyone has, and drops the silent', async () => {
    let now = 1_000_000;
    const svc = new PartyService(env.ctx, () => now);
    const admin = { id: env.adminId, username: 'admin', isAdmin: true };
    const other = { id: samId, username: 'sam', isAdmin: false };
    const room = svc.create(admin, s.movies.inception);
    svc.join(other, room.code);
    svc.leave(admin.id, room.code);
    expect(svc.get(other, room.code)).toMatchObject({ hostId: samId, members: [{ name: 'sam', isHost: true }] });
    now += 61_000;
    (svc as unknown as { sweep(): void }).sweep();
    expect(() => svc.get(other, room.code)).toThrow(/closed/);
    svc.stop();
  });

  it('refuses codes that don’t exist and controls from people outside the room', async () => {
    expect((await call(env, 'GET', '/api/party/ZZZZZZ')).status).toBe(404);
    const made = await call<PartyState>(env, 'POST', '/api/party', { itemId: s.movies.inception });
    expect((await call(env, 'POST', `/api/party/${made.body.code}/control`, { action: 'play', positionS: 0 }, sam)).status).toBe(403);
    expect((await call(env, 'POST', '/api/party', { itemId: s.shows.bb })).status).toBeGreaterThanOrEqual(400);
  });
});

describe('room links for people elsewhere', () => {
  type Remote = Awaited<ReturnType<TestEnv['ctx']['sharing']['remoteAccess']>>;
  const tailnet = (on: boolean): Remote =>
    ({ installed: true, running: true, dnsName: 'my-pc.tail1234.ts.net', on, url: on ? 'https://my-pc.tail1234.ts.net' : null, elsewhere: false, error: null }) as unknown as Remote;

  async function room(): Promise<string> {
    return (await call<PartyState>(env, 'POST', '/api/party', { itemId: s.movies.inception })).body.code;
  }

  it('uses your own address when one is set', async () => {
    env.ctx.sharing.remoteAccess = async () => tailnet(true);
    const saved = await call(env, 'PUT', '/api/settings', { publicUrl: 'https://opex.example.com/' });
    expect(saved.status).toBe(200);
    const code = await room();
    const link = await call<{ url: string | null; reach: string | null }>(env, 'GET', `/api/party/${code}/link`);
    expect(link.body).toEqual({ url: `https://opex.example.com/party/${code}`, reach: 'public' });
    // Members get the same link; strangers don't get one.
    await call(env, 'POST', `/api/party/${code}/join`, undefined, sam);
    expect((await call(env, 'GET', `/api/party/${code}/link`, undefined, sam)).status).toBe(200);
  });

  it('falls back to the Tailscale address when Remote access is on', async () => {
    env.ctx.sharing.remoteAccess = async () => tailnet(true);
    const code = await room();
    const link = await call<{ url: string | null; reach: string | null }>(env, 'GET', `/api/party/${code}/link`);
    expect(link.body).toEqual({ url: `https://my-pc.tail1234.ts.net/party/${code}`, reach: 'tailnet' });
  });

  it('gives no link without a remote address', async () => {
    env.ctx.sharing.remoteAccess = async () => tailnet(false);
    const code = await room();
    const link = await call<{ url: string | null }>(env, 'GET', `/api/party/${code}/link`);
    expect(link.body).toEqual({ url: null, reach: null });
  });

  it('gives no link when the only address is this computer', async () => {
    env.ctx.sharing.remoteAccess = async () => {
      throw new Error('tailscale not installed');
    };
    await call(env, 'PUT', '/api/settings', { publicUrl: 'http://127.0.0.1:8180' });
    const code = await room();
    const link = await call<{ url: string | null }>(env, 'GET', `/api/party/${code}/link`);
    expect(link.body).toEqual({ url: null, reach: null });
  });
});
