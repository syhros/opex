/**
 * Seeds a small, realistic library straight into the DB (no scanner, no TMDB) for
 * the browse/search/watch-state/playlist tests. Named distinctly from the library
 * agent's helpers.
 */
import {
  images,
  itemPeople,
  items,
  libraries,
  mediaFiles,
  mediaStreams,
  people,
  users,
  type Item,
} from '../src/db/schema';
import type { Ctx } from '../src/context';
import { rebuildSearchIndex } from '../src/services/search-index';
import type { TestEnv } from './helpers';

const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();

type StreamSpec = Partial<typeof mediaStreams.$inferInsert> & { type: 'video' | 'audio' | 'subtitle'; codec: string };

const V4K_HDR: StreamSpec = { type: 'video', codec: 'hevc', width: 3840, height: 2160, bitDepth: 10, hdr: 'hdr10', profile: 'Main 10' };
const V4K_DV: StreamSpec = { type: 'video', codec: 'hevc', width: 3840, height: 2160, bitDepth: 10, hdr: 'dv', profile: 'Main 10' };
const V1080: StreamSpec = { type: 'video', codec: 'h264', width: 1920, height: 1080, bitDepth: 8, hdr: 'sdr', profile: 'High' };
const V720: StreamSpec = { type: 'video', codec: 'h264', width: 1280, height: 720, bitDepth: 8, hdr: 'sdr', profile: 'High' };
const A_TRUEHD_71: StreamSpec = { type: 'audio', codec: 'truehd', channels: 8, channelLayout: '7.1', language: 'eng', title: 'TrueHD Atmos 7.1', isDefault: true };
const A_AAC_STEREO: StreamSpec = { type: 'audio', codec: 'aac', channels: 2, channelLayout: 'stereo', language: 'eng', isDefault: true };
const A_AAC_51: StreamSpec = { type: 'audio', codec: 'aac', channels: 6, channelLayout: '5.1', language: 'eng', isDefault: true };
const A_EAC3_51: StreamSpec = { type: 'audio', codec: 'eac3', channels: 6, channelLayout: '5.1(side)', language: 'eng', isDefault: true };
const S_PGS: StreamSpec = { type: 'subtitle', codec: 'hdmv_pgs_subtitle', language: 'eng' };
const S_SRT_SDH: StreamSpec = { type: 'subtitle', codec: 'subrip', language: 'eng', isSdh: true, externalPath: '/media/x.en.sdh.srt' };
const S_SRT: StreamSpec = { type: 'subtitle', codec: 'subrip', language: 'eng' };

export interface SeededLibrary {
  libs: { films: number; tv: number };
  movies: Record<'inception' | 'darkKnight' | 'amelie' | 'madMax' | 'up' | 'paddington' | 'zodiac' | 'film1917' | 'missing', number>;
  shows: { bb: number; sev: number };
  seasons: { bb0: number; bb1: number; bb2: number; sev1: number };
  episodes: Record<'bb101' | 'bb102' | 'bb103' | 'bb201' | 'bb202' | 'bb001' | 'sev101' | 'sev102', number>;
  people: Record<'nolan' | 'dicaprio' | 'hardy' | 'bale' | 'cranston' | 'paul' | 'scott', number>;
  images: { bbPoster: number; bb101Still: number };
}

export function seedBrowseLibrary(ctx: Pick<Ctx, 'db'>): SeededLibrary {
  const db = ctx.db;
  let imgN = 0;
  const image = (type: 'poster' | 'backdrop' | 'still' | 'profile' | 'logo') =>
    db
      .insert(images)
      .values({ type, sourcePath: `/seed-${type}-${++imgN}.jpg`, width: type === 'poster' ? 500 : 1280, height: type === 'poster' ? 750 : 720, blurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj' })
      .returning()
      .get().id;

  const films = db.insert(libraries).values({ name: 'Films', type: 'movies', paths: ['/media/films'] }).returning().get().id;
  const tv = db.insert(libraries).values({ name: 'TV', type: 'shows', paths: ['/media/tv'] }).returning().get().id;

  let fileN = 0;
  const file = (itemId: number, libraryId: number, durationS: number, streams: StreamSpec[], opts: { missing?: boolean } = {}) => {
    const f = db
      .insert(mediaFiles)
      .values({
        itemId,
        libraryId,
        path: `/media/seed/${++fileN}.mkv`,
        size: 1_000_000_000 + fileN,
        mtime: 1,
        container: 'matroska,webm',
        duration: durationS,
        bitrate: 8_000_000,
        chapters: [{ start: 0, end: durationS, title: 'Chapter 1' }],
        probeState: 'done',
        missingSince: opts.missing ? daysAgo(1) : null,
      })
      .returning()
      .get();
    streams.forEach((s, idx) => db.insert(mediaStreams).values({ fileId: f.id, idx: s.externalPath ? -1 : idx, ...s }).run());
    return f.id;
  };

  const item = (v: Partial<typeof items.$inferInsert> & Pick<Item, 'kind' | 'title' | 'libraryId'>) =>
    db
      .insert(items)
      .values({ sortTitle: v.title.toLowerCase().replace(/^the /, ''), matchState: 'matched', ...v })
      .returning()
      .get().id;

  const movie = (
    title: string,
    year: number,
    genres: string[],
    rating: number,
    runtimeMin: number,
    added: number,
    streams: StreamSpec[],
    extra: Partial<typeof items.$inferInsert> = {},
    opts: { missing?: boolean } = {},
  ) => {
    const id = item({
      libraryId: films,
      kind: 'movie',
      title,
      year,
      genres,
      rating,
      runtimeMin,
      releaseDate: `${year}-06-01`,
      overview: `${title} overview`,
      posterId: image('poster'),
      backdropId: image('backdrop'),
      addedAt: daysAgo(added),
      ...extra,
    });
    file(id, films, runtimeMin * 60, streams, opts);
    return id;
  };

  const inception = movie('Inception', 2010, ['Action', 'Science Fiction', 'Thriller'], 8.4, 148, 2, [V4K_HDR, A_TRUEHD_71, S_PGS, S_SRT_SDH], {
    tagline: 'Your mind is the scene of the crime.',
    studios: ['Warner Bros.'],
    certification: '12A',
    tmdbId: 27205,
  });
  const darkKnight = movie('The Dark Knight', 2008, ['Action', 'Crime', 'Drama'], 8.5, 152, 30, [V1080, A_AAC_51, S_SRT], { sortTitle: 'dark knight' });
  const amelie = movie('Amélie', 2001, ['Comedy', 'Romance'], 7.9, 122, 60, [V1080, A_AAC_STEREO], {
    originalTitle: "Le Fabuleux Destin d'Amélie Poulain",
    sortTitle: 'amelie',
  });
  const madMax = movie('Mad Max: Fury Road', 2015, ['Action', 'Adventure', 'Science Fiction'], 7.6, 120, 1, [V4K_DV, A_EAC3_51]);
  const up = movie('Up', 2009, ['Animation', 'Family', 'Adventure'], 8.0, 96, 100, [V1080, A_AAC_STEREO]);
  const paddington = movie('Paddington 2', 2017, ['Comedy', 'Family'], 7.8, 104, 5, [V720, A_AAC_STEREO]);
  const zodiac = movie('Zodiac', 2007, ['Crime', 'Drama', 'Mystery'], 7.7, 157, 200, [V1080, A_AAC_51]);
  const film1917 = movie('1917', 2019, ['War', 'Drama'], 7.9, 119, 10, [V4K_HDR, A_EAC3_51]);
  const missing = movie('Lost Reel', 2000, ['Drama'], 6.0, 90, 3, [V1080, A_AAC_STEREO], {}, { missing: true });

  // ── Shows ──
  const bbPoster = image('poster');
  const bb = item({
    libraryId: tv,
    kind: 'show',
    title: 'Breaking Bad',
    year: 2008,
    genres: ['Drama', 'Crime'],
    rating: 8.9,
    runtimeMin: 47,
    posterId: bbPoster,
    backdropId: image('backdrop'),
    logoId: image('logo'),
    certification: '15',
    addedAt: daysAgo(40),
    overview: 'A chemistry teacher turns to crime.',
  });
  const season = (showId: number, n: number, added: number) =>
    item({ libraryId: tv, kind: 'season', title: n === 0 ? 'Specials' : `Season ${n}`, parentId: showId, showId, seasonNumber: n, addedAt: daysAgo(added) });
  const bb0 = season(bb, 0, 40);
  const bb1 = season(bb, 1, 40);
  const bb2 = season(bb, 2, 40);
  const episode = (
    showId: number,
    seasonId: number,
    s: number,
    e: number,
    title: string,
    added: number,
    streams: StreamSpec[],
    extra: Partial<typeof items.$inferInsert> = {},
  ) => {
    const id = item({
      libraryId: tv,
      kind: 'episode',
      title,
      parentId: seasonId,
      showId,
      seasonNumber: s,
      episodeNumber: e,
      runtimeMin: 45,
      releaseDate: `20${String(8 + s).padStart(2, '0')}-0${Math.min(9, e)}-10`,
      addedAt: daysAgo(added),
      ...extra,
    });
    file(id, tv, 2700, streams);
    return id;
  };
  const bbStreams = [V1080, A_AAC_STEREO, S_SRT];
  const bb101Still = image('still');
  const bb101 = episode(bb, bb1, 1, 1, 'Pilot', 40, bbStreams, { stillId: bb101Still });
  const bb102 = episode(bb, bb1, 1, 2, "Cat's in the Bag...", 40, bbStreams);
  const bb103 = episode(bb, bb1, 1, 3, "...And the Bag's in the River", 40, bbStreams);
  const bb201 = episode(bb, bb2, 2, 1, 'Seven Thirty-Seven', 12, bbStreams);
  const bb202 = episode(bb, bb2, 2, 2, 'Grilled / Bit by a Dead Bee', 12, bbStreams, { episodeEnd: 3 });
  const bb001 = episode(bb, bb0, 0, 1, 'Good Cop Bad Cop', 40, bbStreams);

  const sev = item({
    libraryId: tv,
    kind: 'show',
    title: 'Severance',
    year: 2022,
    genres: ['Drama', 'Mystery', 'Science Fiction'],
    rating: 8.7,
    posterId: image('poster'),
    backdropId: image('backdrop'),
    addedAt: daysAgo(3),
  });
  const sev1 = season(sev, 1, 3);
  const sevStreams = [V4K_HDR, A_EAC3_51, S_SRT];
  const sev101 = episode(sev, sev1, 1, 1, 'Good News About Hell', 3, sevStreams);
  const sev102 = episode(sev, sev1, 1, 2, 'Half Loop', 1, sevStreams);

  // ── People ──
  const person = (name: string, knownFor: string) =>
    db.insert(people).values({ name, knownFor, profileImageId: image('profile'), biography: `${name} bio`, birthday: '1970-01-01' }).returning().get().id;
  const nolan = person('Christopher Nolan', 'Directing');
  const dicaprio = person('Leonardo DiCaprio', 'Acting');
  const hardy = person('Tom Hardy', 'Acting');
  const bale = person('Christian Bale', 'Acting');
  const cranston = person('Bryan Cranston', 'Acting');
  const paul = person('Aaron Paul', 'Acting');
  const scott = person('Adam Scott', 'Acting');
  const credit = (itemId: number, personId: number, kind: 'cast' | 'crew', ord: number, character: string | null, job: string | null = null) =>
    db.insert(itemPeople).values({ itemId, personId, kind, ord, character, job }).run();
  credit(inception, dicaprio, 'cast', 0, 'Cobb');
  credit(inception, hardy, 'cast', 1, 'Eames');
  credit(inception, nolan, 'crew', 0, null, 'Director');
  credit(darkKnight, bale, 'cast', 0, 'Bruce Wayne');
  credit(darkKnight, nolan, 'crew', 0, null, 'Director');
  credit(madMax, hardy, 'cast', 0, 'Max Rockatansky');
  credit(film1917, nolan, 'crew', 5, null, 'Producer'); // fictional, for overlap tests
  credit(bb, cranston, 'cast', 0, 'Walter White');
  credit(bb, paul, 'cast', 1, 'Jesse Pinkman');
  credit(sev, scott, 'cast', 0, 'Mark Scout');
  credit(bb101, cranston, 'cast', 0, 'Walter White');

  rebuildSearchIndex(ctx);

  return {
    libs: { films, tv },
    movies: { inception, darkKnight, amelie, madMax, up, paddington, zodiac, film1917, missing },
    shows: { bb, sev },
    seasons: { bb0, bb1, bb2, sev1 },
    episodes: { bb101, bb102, bb103, bb201, bb202, bb001, sev101, sev102 },
    people: { nolan, dicaprio, hardy, bale, cranston, paul, scott },
    images: { bbPoster, bb101Still },
  };
}

/** A second signed-in user (for isolation tests). */
export function addUser(env: TestEnv, username: string): { id: number; cookie: string } {
  const u = env.ctx.db.insert(users).values({ username, passwordHash: null, isAdmin: false }).returning().get();
  const { token } = env.ctx.auth.createSession(u.id, 'vitest');
  return { id: u.id, cookie: `opex_session=${token}` };
}

/** app.inject wrapper: returns status + parsed JSON body. */
export async function call<T = unknown>(
  env: TestEnv,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown,
  cookie = env.cookie,
): Promise<{ status: number; body: T }> {
  const res = await env.app.inject({
    method,
    url,
    headers: { cookie },
    ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
  });
  let parsed: unknown = null;
  try {
    parsed = res.body ? JSON.parse(res.body) : null;
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}
