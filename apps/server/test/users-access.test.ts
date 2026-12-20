import { CHROME_DESKTOP_PROFILE, type AdminUser, type DownloadInfo, type HomeResponse, type Library, type PersonDetail, type SearchResponse } from '@opex/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { downloadsVisibleTo } from '../src/downloads/visibility';
import { viewerOf } from '../src/access/viewer';
import { items, mediaFiles, people, userItemState, users } from '../src/db/schema';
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

  it('refuses the watchlist for other libraries’ titles', async () => {
    expect((await call(env, 'PUT', `/api/watchlist/${s.shows.bb}`, undefined, films)).status).toBe(404);
    expect((await call(env, 'PUT', `/api/watchlist/${s.movies.inception}`, undefined, films)).status).toBe(200);
  });

  it('never shows where the library folders are on disk', async () => {
    const mine = (await as<Library[]>('GET', '/api/libraries')).body;
    expect(mine.every((l) => l.paths.length === 0)).toBe(true);
    expect((await as<Library>('GET', `/api/libraries/${s.libs.films}`)).body.paths).toEqual([]);
    // The admin still sees them.
    expect((await call<Library[]>(env, 'GET', '/api/libraries')).body.every((l) => l.paths.length > 0)).toBe(true);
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

describe('artwork, subtitles, thumbnails and downloads follow access', () => {
  const fileOf = (itemId: number) => env.ctx.db.select({ id: mediaFiles.id }).from(mediaFiles).where(eq(mediaFiles.itemId, itemId)).get()!.id;

  it('hides another library’s posters, subtitles and trickplay', async () => {
    await createUser({ username: 'kid', password: 'longenough1', libraryIds: [s.libs.films] });
    const kid = (await login('kid', 'longenough1')).cookie;
    const kidId = env.ctx.db.select({ id: users.id }).from(users).where(eq(users.username, 'kid')).get()!.id;
    // Image ids count up: without the check every poster was a guess away.
    expect((await call(env, 'GET', `/img/${s.images.bbPoster}?w=80`, undefined, kid)).status).toBe(404);
    expect((await call(env, 'GET', `/img/${s.images.bb101Still}?w=80`, undefined, kid)).status).toBe(404);
    expect(viewerOf(env.ctx, kidId).canSee({ image: s.images.bbPoster })).toBe(false);
    const inceptionPoster = env.ctx.db.select({ p: items.posterId }).from(items).where(eq(items.id, s.movies.inception)).get()!.p!;
    expect(viewerOf(env.ctx, kidId).canSee({ image: inceptionPoster })).toBe(true);
    const cast = env.ctx.db.select({ p: people.profileImageId }).from(people).where(eq(people.id, s.people.cranston)).get()!.p!;
    expect(viewerOf(env.ctx, kidId).canSee({ image: cast })).toBe(true);

    expect((await call(env, 'GET', `/api/items/${s.episodes.bb101}/subtitles`, undefined, kid)).status).toBe(404);
    expect((await call(env, 'GET', `/api/items/${s.movies.inception}/subtitles`, undefined, kid)).status).toBe(200);
    const bbFile = fileOf(s.episodes.bb101);
    expect((await call(env, 'GET', `/api/files/${bbFile}/trickplay`, undefined, kid)).status).toBe(404);
    expect((await call(env, 'GET', `/api/files/${bbFile}/trickplay/0.jpg`, undefined, kid)).status).toBe(404);
    expect(viewerOf(env.ctx, kidId).canSee({ file: bbFile })).toBe(false);
    expect(viewerOf(env.ctx, kidId).canSee({ file: fileOf(s.movies.inception) })).toBe(true);
  });

  it('applies age limits to them too, and never limits admins', async () => {
    env.ctx.db.update(items).set({ certification: '18' }).where(eq(items.id, s.movies.inception)).run();
    await createUser({ username: 'kid', password: 'longenough1', maxAge: 12 });
    const kid = (await login('kid', 'longenough1')).cookie;
    const kidId = env.ctx.db.select({ id: users.id }).from(users).where(eq(users.username, 'kid')).get()!.id;
    const poster = env.ctx.db.select({ p: items.posterId }).from(items).where(eq(items.id, s.movies.inception)).get()!.p!;
    expect(viewerOf(env.ctx, kidId).canSee({ image: poster })).toBe(false);
    expect((await call(env, 'GET', `/api/items/${s.movies.inception}/subtitles`, undefined, kid)).status).toBe(404);
    expect(viewerOf(env.ctx, kidId).canSee({ file: fileOf(s.movies.inception) })).toBe(false);
    const adminId = env.ctx.db.select({ id: users.id }).from(users).where(eq(users.username, 'admin')).get()!.id;
    expect(viewerOf(env.ctx, adminId).canSee({ image: poster })).toBe(true);
    expect(viewerOf(env.ctx, adminId).canSee({ image: 999_999 })).toBe(true);
  });

  it('answers the same question for libraries, items, files and images', async () => {
    env.ctx.db.update(items).set({ certification: '18' }).where(eq(items.id, s.movies.inception)).run();
    await createUser({ username: 'kid', password: 'longenough1', libraryIds: [s.libs.films], maxAge: 12, hideUnrated: true });
    const kidId = env.ctx.db.select({ id: users.id }).from(users).where(eq(users.username, 'kid')).get()!.id;
    const kid = viewerOf(env.ctx, kidId);
    expect(kid.hasAgeLimit).toBe(true);
    expect(kid.canSee({ library: s.libs.films })).toBe(true);
    expect(kid.canSee({ library: s.libs.tv })).toBe(false);
    expect(kid.canSee({ item: s.movies.inception })).toBe(false); // over the age limit
    expect(kid.canSee({ item: s.episodes.bb101 })).toBe(false); // another library
    expect(kid.canSee({ item: 999_999 })).toBe(false);
    expect(kid.canSee({ file: 999_999 })).toBe(false);
    expect(kid.visible([s.movies.inception, s.episodes.bb101])).toEqual(new Set());
    expect(kid.allowsRating('PG')).toBe(true);
    expect(kid.allowsRating('18')).toBe(false);
    expect(kid.allowsRating(null)).toBe(false); // unrated hidden
    expect(kid.itemsSql('i').sql).toContain('i.library_id');
    const adminId = env.ctx.db.select({ id: users.id }).from(users).where(eq(users.username, 'admin')).get()!.id;
    const admin = viewerOf(env.ctx, adminId);
    expect(admin.hasAgeLimit).toBe(false);
    expect(admin.itemsSql('i')).toEqual({ sql: '', args: [] });
    expect(admin.canSee({ item: s.movies.inception })).toBe(true);
  });

  it('shows non-admins only downloads of titles they can see, without disk paths', () => {
    const base = { kind: 'movie', tmdbId: 1, title: 'x', year: null, season: null, episode: null, releaseTitle: 'x', indexer: null, size: 1, state: 'downloading', progress: 0.5, downloadBps: 0, uploadBps: 0, etaS: null, seeds: 0, peers: 0 };
    const file = (itemId: number | null, p: string) => ({ path: p, size: 1, progress: 0.5, itemId, season: null, episode: null, etaS: null, runtimeS: null, canWatch: false });
    const list = [
      { ...base, id: 1, itemId: s.movies.inception, targetPath: 'D:\\Films\\Inception', files: [file(s.movies.inception, 'D:\\Films\\Inception\\Inception.mkv')] },
      { ...base, id: 2, kind: 'show', itemId: s.shows.bb, targetPath: '/tv/Breaking Bad', files: [file(s.episodes.bb101, '/tv/Breaking Bad/S01E01.mkv')] },
      { ...base, id: 3, itemId: null, targetPath: '/films/New', files: [file(null, '/films/New/new.mkv')] },
    ] as unknown as DownloadInfo[];
    const kid = { id: 0, username: 'kid', isAdmin: false };
    env.ctx.db.insert(users).values({ username: 'kid', passwordHash: 'x', isAdmin: false, libraryIds: [s.libs.films] }).run();
    kid.id = env.ctx.db.select({ id: users.id }).from(users).where(eq(users.username, 'kid')).get()!.id;
    const seen = downloadsVisibleTo(env.ctx, kid, list);
    expect(seen.map((d) => d.id)).toEqual([1]);
    expect(seen[0]).toMatchObject({ targetPath: null, files: [{ path: 'Inception.mkv' }] });
    expect(downloadsVisibleTo(env.ctx, { ...kid, isAdmin: true }, list)).toBe(list);
  });
});
