import { CHROME_DESKTOP_PROFILE, type AdminUser, type HomeResponse, type Library, type PersonDetail, type SearchResponse } from '@opex/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { items, userItemState, users } from '../src/db/schema';
import { rebuildSearchIndex } from '../src/services/search-index';
import { call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let s: SeededLibrary;

beforeEach(async () => {
  env = await createTestEnv();
  s = seedBrowseLibrary(env.ctx);
  rebuildSearchIndex(env.ctx);
});
afterEach(async () => {
  await env.close();
});

async function login(username: string, password: string): Promise<{ status: number; cookie: string }> {
  const res = await env.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
  const set = res.headers['set-cookie'];
  const raw = (Array.isArray(set) ? set[0] : set) ?? '';
  return { status: res.statusCode, cookie: raw.split(';')[0] ?? '' };
}

async function createUser(body: Record<string, unknown>) {
  return call<AdminUser>(env, 'POST', '/api/admin/users', body);
}

describe('user accounts (admin)', () => {
  it('creates a user who can sign in, and lists accounts for admins only', async () => {
    const r = await createUser({ username: 'sam', password: 'longenough1' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ username: 'sam', isAdmin: false, libraryIds: null, lastSeenAt: null });

    const signin = await login('sam', 'longenough1');
    expect(signin.status).toBe(200);
    expect((await call(env, 'GET', '/api/admin/users', undefined, signin.cookie)).status).toBe(403);
    expect((await call(env, 'POST', '/api/admin/users', { username: 'x', password: 'longenough1' }, signin.cookie)).status).toBe(403);

    const list = (await call<AdminUser[]>(env, 'GET', '/api/admin/users')).body;
    expect(list.map((u) => u.username)).toEqual(['admin', 'sam']);
    expect(list.find((u) => u.username === 'sam')!.lastSeenAt).not.toBeNull();
  });

  it('refuses a username already in use, in any letter case, and short passwords', async () => {
    await createUser({ username: 'Sam', password: 'longenough1' });
    expect((await createUser({ username: 'sam', password: 'longenough1' })).status).toBe(409);
    expect((await createUser({ username: 'kit', password: 'short' })).status).toBe(400);
  });

  it('a new password ends the user’s other sign-ins', async () => {
    const u = (await createUser({ username: 'sam', password: 'longenough1' })).body;
    const before = await login('sam', 'longenough1');
    expect((await call(env, 'GET', '/api/home', undefined, before.cookie)).status).toBe(200);
    expect((await call(env, 'PATCH', `/api/admin/users/${u.id}`, { password: 'brand-new-pass' })).status).toBe(200);
    expect((await call(env, 'GET', '/api/home', undefined, before.cookie)).status).toBe(401);
    expect((await login('sam', 'longenough1')).status).toBe(401);
    expect((await login('sam', 'brand-new-pass')).status).toBe(200);
  });

  it('an admin resetting their own password stays signed in', async () => {
    expect((await call(env, 'PATCH', `/api/admin/users/${env.adminId}`, { password: 'my-new-password' })).status).toBe(200);
    expect((await call(env, 'GET', '/api/admin/users')).status).toBe(200);
  });

  it('never leaves the server without an admin, and admins can’t remove themselves', async () => {
    expect((await call(env, 'PATCH', `/api/admin/users/${env.adminId}`, { isAdmin: false })).status).toBe(400);
    expect((await call(env, 'DELETE', `/api/admin/users/${env.adminId}`)).status).toBe(400);
    const other = (await createUser({ username: 'co', password: 'longenough1', isAdmin: true })).body;
    expect((await call(env, 'PATCH', `/api/admin/users/${other.id}`, { isAdmin: false })).status).toBe(200);
    expect((await call(env, 'PATCH', `/api/admin/users/${other.id}`, { isAdmin: true })).status).toBe(200);
    expect((await call(env, 'DELETE', `/api/admin/users/${other.id}`)).status).toBe(200);
  });

  it('deleting a user removes their watch state and sign-ins', async () => {
    const u = (await createUser({ username: 'sam', password: 'longenough1' })).body;
    const signin = await login('sam', 'longenough1');
    await call(env, 'POST', `/api/items/${s.movies.inception}/watched`, { watched: true }, signin.cookie);
    expect(env.ctx.db.select().from(userItemState).where(eq(userItemState.userId, u.id)).all().length).toBe(1);
    expect((await call(env, 'DELETE', `/api/admin/users/${u.id}`)).status).toBe(200);
    expect(env.ctx.db.select().from(users).where(eq(users.id, u.id)).get()).toBeUndefined();
    expect(env.ctx.db.select().from(userItemState).where(eq(userItemState.userId, u.id)).all().length).toBe(0);
    expect((await call(env, 'GET', '/api/home', undefined, signin.cookie)).status).toBe(401);
  });

  it('keeps only libraries that exist, and admins always see every library', async () => {
    const u = (await createUser({ username: 'sam', password: 'longenough1', libraryIds: [s.libs.films, 9999] })).body;
    expect(u.libraryIds).toEqual([s.libs.films]);
    const promoted = (await call<AdminUser>(env, 'PATCH', `/api/admin/users/${u.id}`, { isAdmin: true })).body;
    expect(promoted.libraryIds).toBeNull();
  });
});

describe('per-library access', () => {
  let films: string;

  beforeEach(async () => {
    await createUser({ username: 'kid', password: 'longenough1', libraryIds: [s.libs.films] });
    films = (await login('kid', 'longenough1')).cookie;
  });

  const as = <T>(method: 'GET' | 'POST', url: string, body?: unknown) => call<T>(env, method, url, body, films);

  it('lists only the user’s libraries, and the others don’t exist for them', async () => {
    expect((await as<Library[]>('GET', '/api/libraries')).body.map((l) => l.id)).toEqual([s.libs.films]);
    expect((await as('GET', `/api/libraries/${s.libs.tv}`)).status).toBe(404);
    expect((await as('GET', `/api/libraries/${s.libs.tv}/items`)).status).toBe(404);
    expect((await as('GET', `/api/libraries/${s.libs.films}/items`)).status).toBe(200);
  });

  it('hides other libraries’ titles from home, items, seasons, episodes and similar', async () => {
    const home = (await as<HomeResponse>('GET', '/api/home')).body;
    const ids = [...home.hero, ...home.rows.flatMap((r) => r.items)].map((i) => i.id);
    expect(ids).not.toContain(s.shows.bb);
    expect(home.rows.find((r) => r.kind === 'recent-episodes')).toBeUndefined();
    for (const url of [`/api/items/${s.shows.bb}`, `/api/items/${s.shows.bb}/seasons`, `/api/items/${s.shows.bb}/episodes`, `/api/items/${s.episodes.bb101}`, `/api/items/${s.shows.bb}/similar`]) {
      expect((await as('GET', url)).status, url).toBe(404);
    }
    expect((await as('GET', `/api/items/${s.movies.inception}`)).status).toBe(200);
  });

  it('hides other libraries from search and person pages', async () => {
    const tv = (await as<SearchResponse>('GET', '/api/search?q=breaking')).body;
    expect([...tv.shows, ...tv.episodes]).toEqual([]);
    expect((await as<SearchResponse>('GET', '/api/search?q=inception')).body.films.map((f) => f.id)).toContain(s.movies.inception);
    const person = (await as<PersonDetail>('GET', `/api/people/${s.people.cranston}`)).body;
    expect(person.items ?? []).toEqual([]);
  });

  it('refuses progress, watched, up next and playback for other libraries’ items', async () => {
    const ep = s.episodes.bb101;
    expect((await as('POST', '/api/progress', { itemId: ep, positionS: 5, durationS: 100, state: 'paused' })).status).toBe(404);
    expect((await as('POST', `/api/items/${ep}/watched`, { watched: true })).status).toBe(404);
    expect((await as('GET', `/api/items/${ep}/next`)).status).toBe(404);
    expect((await as('POST', '/api/playback/sessions', { itemId: ep, profile: CHROME_DESKTOP_PROFILE })).status).toBe(404);
    expect((await as('POST', `/api/items/${s.movies.inception}/watched`, { watched: true })).status).toBe(200);
  });

  it('an empty list shows nothing; switching back to all libraries shows everything again', async () => {
    const kid = (await call<AdminUser[]>(env, 'GET', '/api/admin/users')).body.find((u) => u.username === 'kid')!;
    await call(env, 'PATCH', `/api/admin/users/${kid.id}`, { libraryIds: [] });
    expect((await as<Library[]>('GET', '/api/libraries')).body).toEqual([]);
    expect((await as('GET', `/api/items/${s.movies.inception}`)).status).toBe(404);
    await call(env, 'PATCH', `/api/admin/users/${kid.id}`, { libraryIds: null });
    expect((await as<Library[]>('GET', '/api/libraries')).body.length).toBe(2);
    expect((await as('GET', `/api/items/${s.shows.bb}`)).status).toBe(200);
  });

  it('admins are never restricted', async () => {
    expect((await call<Library[]>(env, 'GET', '/api/libraries')).body.length).toBe(2);
    expect((await call(env, 'GET', `/api/items/${s.shows.bb}`)).status).toBe(200);
  });
});

describe('age limits', () => {
  const rate = (id: number, certification: string | null) => env.ctx.db.update(items).set({ certification }).where(eq(items.id, id)).run();

  it('hides titles above a user’s age limit everywhere, and their episodes with the show', async () => {
    rate(s.movies.inception, '12A');
    rate(s.movies.darkKnight, '15');
    rate(s.shows.bb, 'TV-MA');
    rate(s.movies.up, 'U');
    const u = (await createUser({ username: 'kid', password: 'longenough1', maxAge: 12 })).body;
    expect(u).toMatchObject({ maxAge: 12, hideUnrated: false });
    const kid = (await login('kid', 'longenough1')).cookie;

    const ids = (r: { items: { id: number }[] }) => r.items.map((i) => i.id);
    const libs = (await call<Library[]>(env, 'GET', '/api/libraries', undefined, kid)).body;
    const all = (await Promise.all(libs.map((l) => call<{ items: { id: number }[] }>(env, 'GET', `/api/libraries/${l.id}/items`, undefined, kid)))).flatMap((r) => ids(r.body));
    expect(all).toContain(s.movies.inception);
    expect(all).toContain(s.movies.up);
    expect(all).toContain(s.movies.amelie); // unrated: shown unless hidden
    expect(all).not.toContain(s.movies.darkKnight);
    expect(all).not.toContain(s.shows.bb);
    expect((await call(env, 'GET', `/api/items/${s.movies.darkKnight}`, undefined, kid)).status).toBe(404);
    expect((await call(env, 'GET', `/api/items/${s.episodes.bb101}`, undefined, kid)).status).toBe(404);
    expect((await call(env, 'GET', `/api/items/${s.shows.sev}`, undefined, kid)).status).toBe(200);
    const search = (await call<SearchResponse>(env, 'GET', '/api/search?q=dark', undefined, kid)).body;
    expect(JSON.stringify(search)).not.toContain('Dark Knight');

    // Hiding unrated titles too; then lifting the limit.
    await call(env, 'PATCH', `/api/admin/users/${u.id}`, { hideUnrated: true });
    expect((await call(env, 'GET', `/api/items/${s.movies.amelie}`, undefined, kid)).status).toBe(404);
    await call(env, 'PATCH', `/api/admin/users/${u.id}`, { maxAge: null });
    expect((await call(env, 'GET', `/api/items/${s.movies.darkKnight}`, undefined, kid)).status).toBe(200);
    expect((await call(env, 'GET', `/api/items/${s.movies.amelie}`, undefined, kid)).status).toBe(200);
  });

  it('never limits admins', async () => {
    rate(s.movies.darkKnight, 'R');
    const u = (await createUser({ username: 'boss', password: 'longenough1', isAdmin: true, maxAge: 7 })).body;
    expect(u.maxAge).toBeNull();
  });
});
