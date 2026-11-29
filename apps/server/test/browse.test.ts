import type {
  HomeResponse,
  ItemDetail,
  ItemSummary,
  LibraryItemsResponse,
  PersonDetail,
  SeasonSummary,
} from '@opex/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { userItemState } from '../src/db/schema';
import { loadItemSummaries, nextEpisodeId } from '../src/dto/items';
import { addUser, call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let s: SeededLibrary;

beforeEach(async () => {
  env = await createTestEnv();
  s = seedBrowseLibrary(env.ctx);
});
afterEach(async () => {
  await env.close();
});

const progress = (itemId: number, positionS: number, durationS: number, state = 'paused') =>
  call(env, 'POST', '/api/progress', { itemId, positionS, durationS, state });
const watched = (id: number, w = true) => call(env, 'POST', `/api/items/${id}/watched`, { watched: w });
const lib = async (id: number, qs = '') => (await call<LibraryItemsResponse>(env, 'GET', `/api/libraries/${id}/items${qs}`)).body;
const titles = (r: { items: ItemSummary[] }) => r.items.map((i) => i.title);

describe('loadItemSummaries', () => {
  it('builds cards with counts, context, poster fallbacks and media facts in one batch', async () => {
    const e = s.episodes;
    const m = loadItemSummaries(env.ctx, env.adminId, [s.shows.bb, s.seasons.bb1, s.seasons.bb0, e.bb101, e.bb102, e.bb202, s.movies.inception, s.movies.darkKnight, 999999]);
    expect(m.has(999999)).toBe(false);
    const bb = m.get(s.shows.bb)!;
    expect(bb.episodeCount).toBe(5); // specials excluded at show level
    expect(bb.unwatchedCount).toBe(5);
    expect(bb.state).toBeNull();
    expect(m.get(s.seasons.bb1)!.episodeCount).toBe(3);
    expect(m.get(s.seasons.bb0)!.episodeCount).toBe(1);
    expect(m.get(s.seasons.bb1)!.poster?.id).toBe(s.images.bbPoster);

    const p1 = m.get(e.bb101)!;
    expect(p1.poster?.id).toBe(s.images.bb101Still);
    expect(p1.still?.id).toBe(s.images.bb101Still);
    expect(m.get(e.bb102)!.poster?.id).toBe(s.images.bbPoster);
    expect(p1).toMatchObject({ showId: s.shows.bb, showTitle: 'Breaking Bad', seasonNumber: 1, episodeNumber: 1, resolution: '1080p', hdr: null });
    expect(p1.airDate).toMatch(/^2009-/);
    expect(p1.backdrop).not.toBeNull(); // inherited from the show
    expect(m.get(e.bb202)!.episodeEnd).toBe(3);

    const inc = m.get(s.movies.inception)!;
    expect(inc).toMatchObject({ resolution: '4K', hdr: 'HDR10', isNew: true, inWatchlist: false, state: null });
    expect(inc.poster?.blurhash).toBeTruthy();
    expect(m.get(s.movies.darkKnight)!.isNew).toBe(false);
  });

  it('reflects user state: progress, watched counts and watchlist', async () => {
    await progress(s.movies.inception, 1776, 8880);
    await watched(s.episodes.bb101);
    await call(env, 'PUT', `/api/watchlist/${s.movies.inception}`);
    const m = loadItemSummaries(env.ctx, env.adminId, [s.movies.inception, s.shows.bb, s.seasons.bb1, s.seasons.bb2]);
    expect(m.get(s.movies.inception)!.state).toMatchObject({ positionS: 1776, durationS: 8880, progress: 0.2, watched: false });
    expect(m.get(s.movies.inception)!.inWatchlist).toBe(true);
    expect(m.get(s.shows.bb)!.unwatchedCount).toBe(4);
    expect(m.get(s.shows.bb)!.state?.progress).toBeCloseTo(0.2);
    expect(m.get(s.seasons.bb1)!.unwatchedCount).toBe(2);
    expect(m.get(s.seasons.bb2)!.unwatchedCount).toBe(2);
    // Another user sees none of it.
    const other = addUser(env, 'guest');
    const o = loadItemSummaries(env.ctx, other.id, [s.movies.inception, s.shows.bb]);
    expect(o.get(s.movies.inception)!.state).toBeNull();
    expect(o.get(s.movies.inception)!.inWatchlist).toBe(false);
    expect(o.get(s.shows.bb)!.unwatchedCount).toBe(5);
  });
});

describe('nextEpisodeId', () => {
  it('walks show order, skipping specials unless already in season 0', () => {
    const e = s.episodes;
    expect(nextEpisodeId(env.ctx, e.bb101)).toBe(e.bb102);
    expect(nextEpisodeId(env.ctx, e.bb103)).toBe(e.bb201);
    expect(nextEpisodeId(env.ctx, e.bb201)).toBe(e.bb202);
    expect(nextEpisodeId(env.ctx, e.bb202)).toBeNull();
    expect(nextEpisodeId(env.ctx, e.bb001)).toBeNull();
    expect(nextEpisodeId(env.ctx, s.movies.inception)).toBeNull();
  });
});

describe('GET /home', () => {
  it('omits empty rows and groups recent episodes by show', async () => {
    const { status, body } = await call<HomeResponse>(env, 'GET', '/api/home');
    expect(status).toBe(200);
    const kinds = body.rows.map((r) => r.kind);
    expect(kinds).toEqual(['recent-movies', 'recent-episodes', 'gems']);
    const recent = body.rows.find((r) => r.kind === 'recent-movies')!;
    expect(recent.items[0]!.title).toBe('Mad Max: Fury Road');
    expect(recent.items.map((i) => i.id)).not.toContain(s.movies.missing);
    const eps = body.rows.find((r) => r.kind === 'recent-episodes')!;
    expect(eps.layout).toBe('landscape');
    expect(eps.items.map((i) => i.id)).toEqual([s.episodes.sev102, s.episodes.bb202]);
    expect(eps.items[0]!.newEpisodeCount).toBe(2);
    expect(eps.items[1]!.newEpisodeCount).toBe(2);
    const gems = body.rows.find((r) => r.kind === 'gems')!;
    expect(gems.items.every((i) => (i.rating ?? 0) >= 7)).toBe(true);
    expect(body.hero.length).toBe(5);
    expect(body.hero.every((h) => h.backdrop !== null)).toBe(true);
    // Stable within the day.
    const again = await call<HomeResponse>(env, 'GET', '/api/home');
    expect(again.body.hero.map((h) => h.id)).toEqual(body.hero.map((h) => h.id));
    expect(again.body.rows.find((r) => r.kind === 'gems')!.items.map((i) => i.id)).toEqual(gems.items.map((i) => i.id));
  });

  it('adds continue, watchlist, playlists and "because you watched" rows from activity', async () => {
    await progress(s.movies.inception, 4000, 8880);
    await call(env, 'PUT', `/api/watchlist/${s.movies.zodiac}`);
    await call(env, 'POST', '/api/playlists', { name: 'Weekend' });
    const { body } = await call<HomeResponse>(env, 'GET', '/api/home');
    const byKind = Object.fromEntries(body.rows.map((r) => [r.kind, r]));
    expect(body.rows.map((r) => r.kind)).toEqual(['continue', 'recent-movies', 'recent-episodes', 'watchlist', 'playlists', 'because', 'gems']);
    expect(byKind.continue!.items.map((i) => i.id)).toEqual([s.movies.inception]);
    expect(byKind.continue!.layout).toBe('landscape');
    expect(byKind.watchlist!.items.map((i) => i.id)).toEqual([s.movies.zodiac]);
    expect(byKind.playlists!.playlists!.map((p) => p.name)).toEqual(['Weekend']);
    const because = byKind.because!;
    expect(because.title).toBe('Because you watched Inception');
    expect(because.items.slice(0, 3).map((i) => i.id)).toEqual([s.movies.madMax, s.movies.darkKnight, s.movies.film1917]);
    expect(because.items.map((i) => i.id)).not.toContain(s.movies.inception);
    // The started film is no longer a gem.
    expect(byKind.gems!.items.map((i) => i.id)).not.toContain(s.movies.inception);
  });
});

describe('GET /libraries/:id/items', () => {
  it('sorts by title with letters and paginates with an opaque cursor', async () => {
    const all = await lib(s.libs.films);
    expect(all.total).toBe(8); // the all-missing film is hidden
    expect(titles(all)).toEqual(['1917', 'Amélie', 'The Dark Knight', 'Inception', 'Mad Max: Fury Road', 'Paddington 2', 'Up', 'Zodiac']);
    expect(all.letters).toEqual({ '#': 0, A: 1, D: 2, I: 3, M: 4, P: 5, U: 6, Z: 7 });
    expect(all.genres).toContain('Science Fiction');
    expect(all.decades).toEqual([2000, 2010]);
    expect(all.nextCursor).toBeNull();

    const p1 = await lib(s.libs.films, '?limit=3');
    expect(titles(p1)).toEqual(['1917', 'Amélie', 'The Dark Knight']);
    const p2 = await lib(s.libs.films, `?limit=3&cursor=${p1.nextCursor}`);
    expect(titles(p2)).toEqual(['Inception', 'Mad Max: Fury Road', 'Paddington 2']);
    const p3 = await lib(s.libs.films, `?limit=3&cursor=${p2.nextCursor}`);
    expect(titles(p3)).toEqual(['Up', 'Zodiac']);
    expect(p3.nextCursor).toBeNull();

    const jump = await lib(s.libs.films, '?limit=2&letter=M');
    expect(titles(jump)).toEqual(['Mad Max: Fury Road', 'Paddington 2']);
    expect((await call(env, 'GET', `/api/libraries/${s.libs.films}/items?cursor=bogus`)).status).toBe(400);
    expect((await call(env, 'GET', '/api/libraries/9999/items')).status).toBe(404);
  });

  it('filters by genre, decade, resolution, HDR and audio channels', async () => {
    expect(titles(await lib(s.libs.films, '?genre=action'))).toEqual(['The Dark Knight', 'Inception', 'Mad Max: Fury Road']);
    expect(titles(await lib(s.libs.films, '?decade=2000'))).toEqual(['Amélie', 'The Dark Knight', 'Up', 'Zodiac']);
    expect(titles(await lib(s.libs.films, '?resolution=4K'))).toEqual(['1917', 'Inception', 'Mad Max: Fury Road']);
    expect(titles(await lib(s.libs.films, '?resolution=720p'))).toEqual(['Paddington 2']);
    expect(titles(await lib(s.libs.films, '?hdr=hdr'))).toEqual(['1917', 'Inception', 'Mad Max: Fury Road']);
    expect((await lib(s.libs.films, '?hdr=sdr')).total).toBe(5);
    expect(titles(await lib(s.libs.films, '?channels=7.1'))).toEqual(['Inception']);
    expect(titles(await lib(s.libs.films, '?channels=5.1'))).toEqual(['1917', 'The Dark Knight', 'Mad Max: Fury Road', 'Zodiac']);
    expect(titles(await lib(s.libs.films, '?channels=stereo'))).toEqual(['Amélie', 'Paddington 2', 'Up']);
    expect(titles(await lib(s.libs.tv, '?resolution=4K'))).toEqual(['Severance']);
  });

  it('filters by watched state and sorts by other keys', async () => {
    await watched(s.movies.up);
    await progress(s.movies.zodiac, 2826, 9420);
    expect(titles(await lib(s.libs.films, '?watched=watched'))).toEqual(['Up']);
    expect(titles(await lib(s.libs.films, '?watched=inprogress'))).toEqual(['Zodiac']);
    expect((await lib(s.libs.films, '?watched=unwatched')).total).toBe(7);
    expect(titles(await lib(s.libs.films, '?sort=lastWatched&order=desc&limit=2'))).toEqual(['Zodiac', 'Up']);
    expect(titles(await lib(s.libs.films, '?sort=rating&order=desc&limit=2'))).toEqual(['The Dark Knight', 'Inception']);
    expect(titles(await lib(s.libs.films, '?sort=year&limit=2'))).toEqual(['Amélie', 'Zodiac']);
    expect(titles(await lib(s.libs.films, '?sort=runtime&order=desc&limit=1'))).toEqual(['Zodiac']);
    expect(titles(await lib(s.libs.films, '?sort=added&order=desc&limit=2'))).toEqual(['Mad Max: Fury Road', 'Inception']);
    expect((await lib(s.libs.films, '?sort=year')).letters).toEqual({});

    // Shows: watched = every episode watched.
    await watched(s.episodes.bb101);
    expect(titles(await lib(s.libs.tv, '?watched=inprogress'))).toEqual(['Breaking Bad']);
    expect(titles(await lib(s.libs.tv, '?watched=watched'))).toEqual([]);
    await watched(s.shows.bb);
    expect(titles(await lib(s.libs.tv, '?watched=watched'))).toEqual(['Breaking Bad']);
    expect(titles(await lib(s.libs.tv, '?watched=unwatched'))).toEqual(['Severance']);
  });

  it('shows an all-missing item only once it has user state', async () => {
    expect((await call(env, 'GET', `/api/items/${s.movies.missing}`)).status).toBe(404);
    env.ctx.db.insert(userItemState).values({ userId: env.adminId, itemId: s.movies.missing, watched: true }).run();
    expect((await call(env, 'GET', `/api/items/${s.movies.missing}`)).status).toBe(200);
    expect((await lib(s.libs.films)).total).toBe(9);
  });
});

describe('GET /items/:id', () => {
  it('returns film detail with badges, labelled streams, cast and crew', async () => {
    const { status, body } = await call<ItemDetail>(env, 'GET', `/api/items/${s.movies.inception}`);
    expect(status).toBe(200);
    expect(body.badges).toEqual({ resolution: '4K', hdr: 'HDR10', audio: '7.1', atmos: true, cc: true, sdh: true });
    expect(body).toMatchObject({ tagline: 'Your mind is the scene of the crime.', studios: ['Warner Bros.'], tmdbId: 27205, matchState: 'matched' });
    expect(body.cast.map((c) => [c.name, c.character])).toEqual([
      ['Leonardo DiCaprio', 'Cobb'],
      ['Tom Hardy', 'Eames'],
    ]);
    expect(body.cast[0]!.profile).not.toBeNull();
    expect(body.crew.map((c) => [c.name, c.job])).toEqual([['Christopher Nolan', 'Director']]);
    const labels = body.files[0]!.streams.map((st) => st.label);
    expect(labels).toEqual(['4K HEVC HDR10', 'English · TrueHD 7.1 Atmos', 'English · PGS', 'English (SDH) · SRT']);
    expect(body.files[0]!.streams[3]!.external).toBe(true);
    expect(body.files[0]!.chapters).toHaveLength(1);
    expect(body.playTarget?.id).toBe(s.movies.inception);
    expect(body.seasons).toEqual([]);

    const dk = (await call<ItemDetail>(env, 'GET', `/api/items/${s.movies.darkKnight}`)).body;
    expect(dk.badges).toEqual({ resolution: '1080p', hdr: null, audio: '5.1', atmos: false, cc: true, sdh: false });
    expect(dk.files[0]!.streams[1]!.label).toBe('English · AAC 5.1');
    const mm = (await call<ItemDetail>(env, 'GET', `/api/items/${s.movies.madMax}`)).body;
    expect(mm.badges).toMatchObject({ hdr: 'DV', cc: false });
    expect((await call(env, 'GET', '/api/items/987654')).status).toBe(404);
  });

  it('returns show detail with seasons and a playTarget that follows progress', async () => {
    const get = async () => (await call<ItemDetail>(env, 'GET', `/api/items/${s.shows.bb}`)).body;
    let bb = await get();
    expect(bb.seasons.map((x) => [x.seasonNumber, x.episodeCount, x.title])).toEqual([
      [1, 3, 'Season 1'],
      [2, 2, 'Season 2'],
      [0, 1, 'Specials'],
    ]);
    expect(bb.seasons[0]!.airYear).toBe(2009);
    expect(bb.playTarget?.id).toBe(s.episodes.bb101);
    expect(bb.cast.map((c) => c.name)).toEqual(['Bryan Cranston', 'Aaron Paul']);
    expect(bb.badges.resolution).toBe('1080p');

    await watched(s.episodes.bb101);
    await watched(s.episodes.bb102);
    bb = await get();
    expect(bb.playTarget?.id).toBe(s.episodes.bb103);
    await progress(s.episodes.bb201, 600, 2700);
    bb = await get();
    expect(bb.playTarget?.id).toBe(s.episodes.bb201);
    expect(bb.seasons[0]!.unwatchedCount).toBe(1);

    const season = (await call<ItemDetail>(env, 'GET', `/api/items/${s.seasons.bb1}`)).body;
    expect(season.playTarget?.id).toBe(s.episodes.bb103);
  });

  it('links previous/next episodes', async () => {
    const ep = (await call<ItemDetail>(env, 'GET', `/api/items/${s.episodes.bb103}`)).body;
    expect(ep.previousEpisode?.id).toBe(s.episodes.bb102);
    expect(ep.nextEpisode?.id).toBe(s.episodes.bb201);
    expect(ep.playTarget?.id).toBe(s.episodes.bb103);
    // Episode without its own credits falls back to the show's.
    expect(ep.cast.map((c) => c.name)).toContain('Aaron Paul');
    const first = (await call<ItemDetail>(env, 'GET', `/api/items/${s.episodes.bb101}`)).body;
    expect(first.previousEpisode).toBeNull();
    expect(first.cast.map((c) => c.name)).toEqual(['Bryan Cranston']);
  });
});

describe('seasons, episodes and people', () => {
  it('lists seasons and episodes in order', async () => {
    const seasons = (await call<SeasonSummary[]>(env, 'GET', `/api/items/${s.shows.bb}/seasons`)).body;
    expect(seasons.map((x) => x.id)).toEqual([s.seasons.bb1, s.seasons.bb2, s.seasons.bb0]);
    const e = s.episodes;
    const s1 = (await call<ItemSummary[]>(env, 'GET', `/api/items/${s.shows.bb}/episodes?season=1`)).body;
    expect(s1.map((x) => x.id)).toEqual([e.bb101, e.bb102, e.bb103]);
    const viaSeason = (await call<ItemSummary[]>(env, 'GET', `/api/items/${s.seasons.bb2}/episodes`)).body;
    expect(viaSeason.map((x) => x.id)).toEqual([e.bb201, e.bb202]);
    const all = (await call<ItemSummary[]>(env, 'GET', `/api/items/${s.shows.bb}/episodes`)).body;
    expect(all.map((x) => x.id)).toEqual([e.bb101, e.bb102, e.bb103, e.bb201, e.bb202, e.bb001]);
    expect((await call(env, 'GET', `/api/items/${s.movies.up}/episodes`)).status).toBe(400);
  });

  it('returns a person with their items in the library', async () => {
    const hardy = (await call<PersonDetail>(env, 'GET', `/api/people/${s.people.hardy}`)).body;
    expect(hardy).toMatchObject({ name: 'Tom Hardy', biography: 'Tom Hardy bio', knownFor: 'Acting' });
    expect(hardy.items.map((i) => [i.title, i.character])).toEqual([
      ['Mad Max: Fury Road', 'Max Rockatansky'],
      ['Inception', 'Eames'],
    ]);
    const nolan = (await call<PersonDetail>(env, 'GET', `/api/people/${s.people.nolan}`)).body;
    expect(nolan.items.map((i) => [i.title, i.job])).toEqual([
      ['1917', 'Producer'],
      ['Inception', 'Director'],
      ['The Dark Knight', 'Director'],
    ]);
    // An episode credit maps to its show.
    const cranston = (await call<PersonDetail>(env, 'GET', `/api/people/${s.people.cranston}`)).body;
    expect(cranston.items.map((i) => i.id)).toEqual([s.shows.bb]);
    expect((await call(env, 'GET', '/api/people/99999')).status).toBe(404);
  });
});

describe('GET /items/:id/similar', () => {
  let env: TestEnv;
  let s: SeededLibrary;
  beforeAll(async () => {
    env = await createTestEnv();
    s = seedBrowseLibrary(env.ctx);
  });
  afterAll(() => env.close());

  it('ranks library titles by shared genres, then rating and era', async () => {
    const r = await call<ItemSummary[]>(env, 'GET', `/api/items/${s.movies.inception}/similar`);
    expect(r.status).toBe(200);
    const ids = r.body.map((x) => x.id);
    expect(ids[0]).toBe(s.movies.madMax); // Action + Science Fiction
    expect(ids).toContain(s.movies.darkKnight); // Action
    expect(ids).not.toContain(s.movies.inception);
    expect(ids).not.toContain(s.movies.amelie); // nothing shared
    expect((await call<ItemSummary[]>(env, 'GET', `/api/items/${s.episodes.bb101}/similar`)).body).toEqual([]);
  });
});
