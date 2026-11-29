import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeTitle, startMockTmdb, titleScore } from './server';

let base = '';
let close: () => Promise<void> = async () => undefined;

beforeAll(async () => {
  const s = await startMockTmdb(0);
  base = s.url;
  close = s.close;
});
afterAll(() => close());

type Json = Record<string, unknown> & { results?: Json[] };

async function api(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: Json; res: Response }> {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${base}${path}${init ? '' : `${sep}api_key=test`}`, init);
  return { status: res.status, body: (await res.json()) as Json, res };
}

const ids = (body: Json) => (body.results ?? []).map((r) => r.id);

describe('title normalisation', () => {
  it('ignores case, punctuation, "the" and & vs and', () => {
    expect(normalizeTitle('The Long Field')).toBe('long field');
    expect(normalizeTitle('Ember & Ash')).toBe(normalizeTitle('ember and ash'));
    expect(normalizeTitle('Glass Harbor: Undertow')).toBe('glass harbor undertow');
    expect(titleScore('Lost Signal', 'Signal Lost')).toBeLessThan(
      titleScore('Signal Lost', 'Signal Lost'),
    );
  });
});

describe('auth', () => {
  it('accepts any key via query or bearer, rejects "invalid" and missing keys', async () => {
    expect((await api('/3/authentication')).body).toEqual({
      success: true,
      status_code: 1,
      status_message: 'Success.',
    });
    const bearer = await api('/3/authentication', {
      headers: { Authorization: 'Bearer eyJhbGciOi.test' },
    });
    expect(bearer.status).toBe(200);
    const bad = await fetch(`${base}/3/authentication?api_key=invalid`);
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({
      status_code: 7,
      status_message: 'Invalid API key: You must be granted a valid key.',
      success: false,
    });
    expect((await api('/3/authentication', { headers: {} })).status).toBe(401);
  });

  it('sends rate-limit headers', async () => {
    const { res } = await api('/3/configuration');
    expect(Number(res.headers.get('x-ratelimit-limit'))).toBeGreaterThan(0);
    expect(res.headers.get('x-ratelimit-remaining')).not.toBeNull();
    expect(res.headers.get('x-ratelimit-reset')).not.toBeNull();
  });
});

describe('configuration', () => {
  it('points image base urls at the mock itself', async () => {
    const { body } = await api('/3/configuration');
    const images = body.images as Record<string, unknown>;
    expect(images.secure_base_url).toBe(`${base}/t/p/`);
    expect(images.poster_sizes).toContain('w500');
  });
});

describe('search ranking', () => {
  it('uses the year to pick the right film among same-title decoys', async () => {
    const noYear = await api('/3/search/movie?query=Orbit');
    expect(ids(noYear.body)).toEqual([900101, 900003]); // popular 1997 decoy first
    expect((await api('/3/search/movie?query=Orbit&year=2022')).body.results![0]!.id).toBe(900003);
    expect(ids((await api('/3/search/movie?query=orbit&primary_release_year=1997')).body)).toEqual([
      900101,
    ]);
    expect(ids((await api('/3/search/movie?query=Night%20Market&year=2019')).body)).toEqual([
      900004,
    ]);
  });

  it('matches fuzzily (case, "the", punctuation, & / and)', async () => {
    expect(ids((await api('/3/search/movie?query=long%20field')).body)[0]).toBe(900006);
    expect(ids((await api('/3/search/movie?query=ember%20and%20ash')).body)[0]).toBe(900011);
    expect(ids((await api('/3/search/movie?query=EMBER%20%26%20ASH&year=2024')).body)).toEqual([
      900011,
    ]);
    const glass = ids((await api('/3/search/movie?query=Glass%20Harbor')).body);
    expect(glass.slice(0, 2)).toEqual([900008, 900105]);
  });

  it('returns TMDB search shapes', async () => {
    const { body } = await api('/3/search/movie?query=Chroma%20Peak');
    expect(body).toMatchObject({ page: 1, total_pages: 1, total_results: 1 });
    const r = body.results![0]!;
    expect(r).toMatchObject({
      id: 900002,
      title: 'Chroma Peak',
      original_title: 'Chroma Peak',
      release_date: '2021-10-08',
    });
    expect(r.poster_path).toMatch(/^\/\w{27}\.jpg$/);
    expect(r.genre_ids).toEqual([12, 18, 53]);
  });

  it('returns nothing for the unmatched home video', async () => {
    for (const q of ['Untitled Home Video', 'clip01', '']) {
      expect((await api(`/3/search/movie?query=${encodeURIComponent(q)}`)).body.total_results).toBe(
        0,
      );
      expect((await api(`/3/search/tv?query=${encodeURIComponent(q)}`)).body.total_results).toBe(0);
    }
  });

  it('ranks TV with first_air_date_year and exact titles first', async () => {
    const harbour = await api('/3/search/tv?query=Harbour%20Lights');
    expect(ids(harbour.body)).toEqual([910002, 910101]);
    expect(
      ids((await api('/3/search/tv?query=Harbour%20Lights&first_air_date_year=1999')).body),
    ).toEqual([910101]);
    const signal = ids((await api('/3/search/tv?query=Signal%20Lost')).body);
    expect(signal[0]).toBe(910001);
    expect(signal).toContain(910102);
    const r = (await api('/3/search/tv?query=signal%20lost')).body.results![0]!;
    expect(r).toMatchObject({
      name: 'Signal Lost',
      original_name: 'Signal Lost',
      first_air_date: '2019-09-15',
    });
  });
});

describe('details', () => {
  it('movie with append_to_response', async () => {
    const { body } = await api(
      '/3/movie/900002?append_to_response=credits,images,release_dates,external_ids',
    );
    expect(body).toMatchObject({
      id: 900002,
      title: 'Chroma Peak',
      runtime: 128,
      imdb_id: 'tt0900002',
      tagline: expect.any(String),
    });
    expect(body.genres).toEqual([
      { id: 12, name: 'Adventure' },
      { id: 18, name: 'Drama' },
      { id: 53, name: 'Thriller' },
    ]);
    const credits = body.credits as { cast: Json[]; crew: Json[] };
    expect(credits.cast.length).toBeGreaterThanOrEqual(3);
    expect(credits.cast[0]).toMatchObject({
      id: 920001,
      name: 'Mara Lindqvist',
      character: 'Signe Halvorsen',
      order: 0,
    });
    expect(credits.crew.find((c) => c.job === 'Director')).toMatchObject({
      id: 920011,
      department: 'Directing',
    });
    const gb = (
      body.release_dates as { results: { iso_3166_1: string; release_dates: Json[] }[] }
    ).results.find((r) => r.iso_3166_1 === 'GB');
    expect(gb!.release_dates[0]!.certification).toBe('12A');
    expect((body.external_ids as Json).imdb_id).toBe('tt0900002');
    // Appended images follow the request language (en) like real TMDB: null-language backdrops drop out.
    const images = body.images as Record<string, Json[]>;
    expect(images.logos!.length).toBe(2);
    expect(images.posters!.every((p) => p.iso_639_1 === 'en')).toBe(true);
    const all = await api(
      '/3/movie/900002?append_to_response=images&include_image_language=en,null',
    );
    const allImages = all.body.images as Record<string, Json[]>;
    expect(allImages.posters!.length).toBe(3);
    expect(allImages.backdrops!.length).toBe(3);
    expect(allImages.logos![0]).toMatchObject({ width: 800, height: 240, iso_639_1: 'en' });
  });

  it('tv with content ratings, seasons and separate S01E03/S01E04 episodes', async () => {
    const { body } = await api(
      '/3/tv/910001?append_to_response=credits,images,content_ratings,external_ids',
    );
    expect(body).toMatchObject({
      id: 910001,
      name: 'Signal Lost',
      episode_run_time: [42],
      number_of_seasons: 2,
    });
    expect((body.seasons as Json[]).map((s) => s.season_number)).toEqual([0, 1, 2]);
    expect((body.networks as Json[])[0]).toMatchObject({ name: 'Northlight' });
    const ratings = (body.content_ratings as { results: Json[] }).results;
    expect(ratings).toContainEqual(expect.objectContaining({ iso_3166_1: 'GB', rating: '15' }));
    expect((body.external_ids as Json).imdb_id).toBe('tt0910001');

    const s1 = (await api('/3/tv/910001/season/1')).body;
    const eps = s1.episodes as Json[];
    expect(eps.map((e) => e.name)).toEqual([
      'Pilot',
      'The Tower',
      'Two Nights (Part 1)',
      'Two Nights (Part 2)',
    ]);
    expect(eps[0]).toMatchObject({
      episode_number: 1,
      season_number: 1,
      runtime: 48,
      air_date: '2019-09-15',
    });
    expect(eps[0]!.still_path).toMatch(/\.jpg$/);
    expect(((await api('/3/tv/910001/season/0')).body.episodes as Json[])[0]!.name).toBe(
      'Behind the Scenes',
    );
    expect(
      ((await api('/3/tv/910001/season/2')).body.episodes as Json[]).map((e) => e.name),
    ).toEqual(['Return', 'Static']);
    expect((await api('/3/tv/910002')).body.first_air_date).toBe('2016-03-06');
    expect((await api('/3/tv/910001/season/9')).status).toBe(404);
  });

  it('person and genres', async () => {
    const { body } = await api('/3/person/920001?append_to_response=combined_credits');
    expect(body).toMatchObject({ id: 920001, name: 'Mara Lindqvist', birthday: '1984-03-12' });
    const cast = (body.combined_credits as { cast: Json[] }).cast;
    expect(cast.map((c) => c.id)).toEqual(expect.arrayContaining([900002, 900003, 910001]));
    const genres = (await api('/3/genre/movie/list')).body.genres as Json[];
    expect(genres).toContainEqual({ id: 878, name: 'Science Fiction' });
  });

  it('404s with the TMDB error body', async () => {
    const { status, body } = await api('/3/movie/1');
    expect(status).toBe(404);
    expect(body).toMatchObject({ success: false, status_code: 34 });
  });
});

describe('find', () => {
  it('finds movies and shows by IMDb id', async () => {
    const tide = (await api('/3/find/tt0900010?external_source=imdb_id')).body;
    expect((tide.movie_results as Json[]).map((r) => r.id)).toEqual([900010]);
    expect(tide.tv_results).toEqual([]);
    const show = (await api('/3/find/tt0910001?external_source=imdb_id')).body;
    expect((show.tv_results as Json[])[0]).toMatchObject({ id: 910001, media_type: 'tv' });
    const none = (await api('/3/find/tt9999999?external_source=imdb_id')).body;
    expect(none).toMatchObject({ movie_results: [], tv_results: [], person_results: [] });
  });
});

describe('images', () => {
  async function paths() {
    const { body } = await api(
      '/3/movie/900001?append_to_response=images&include_image_language=en,null',
    );
    const images = body.images as Record<string, Json[]>;
    return {
      poster: body.poster_path as string,
      backdrop: body.backdrop_path as string,
      logo: images.logos![0]!.file_path as string,
      posters: images.posters!.map((p) => p.file_path as string),
    };
  }

  it('serves posters (2:3), backdrops (16:9) and transparent PNG logos', async () => {
    const p = await paths();
    const poster = await fetch(`${base}/t/p/original${p.poster}`);
    expect(poster.status).toBe(200);
    expect(poster.headers.get('content-type')).toBe('image/jpeg');
    const pm = await sharp(Buffer.from(await poster.arrayBuffer())).metadata();
    expect([pm.width, pm.height, pm.format]).toEqual([500, 750, 'jpeg']);

    const back = await sharp(
      Buffer.from(await (await fetch(`${base}/t/p/w1280${p.backdrop}`)).arrayBuffer()),
    ).metadata();
    expect([back.width, back.height]).toEqual([1280, 720]);

    const logoRes = await fetch(`${base}/t/p/original${p.logo}`);
    expect(logoRes.headers.get('content-type')).toBe('image/png');
    const logoBuf = Buffer.from(await logoRes.arrayBuffer());
    const lm = await sharp(logoBuf).metadata();
    expect([lm.width, lm.height, lm.format, lm.hasAlpha]).toEqual([800, 240, 'png', true]);
    const { data } = await sharp(logoBuf).raw().toBuffer({ resolveWithObject: true });
    let transparent = 0;
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] === 0) transparent++;
      else if (data[i] === 255) opaque++;
    }
    expect(transparent).toBeGreaterThan(opaque); // mostly see-through, with real ink
    expect(opaque).toBeGreaterThan(1000);
  });

  it('resizes to the requested width and is deterministic and distinct', async () => {
    const p = await paths();
    const a = Buffer.from(await (await fetch(`${base}/t/p/w185${p.poster}`)).arrayBuffer());
    const b = Buffer.from(await (await fetch(`${base}/t/p/w185${p.poster}`)).arrayBuffer());
    expect(a.equals(b)).toBe(true);
    const m = await sharp(a).metadata();
    expect([m.width, m.height]).toEqual([185, 278]);
    const alt = Buffer.from(await (await fetch(`${base}/t/p/w185${p.posters[1]}`)).arrayBuffer());
    expect(alt.equals(a)).toBe(false);
  });

  it('serves stills and profiles at their base sizes', async () => {
    const s1 = (await api('/3/tv/910001/season/1')).body.episodes as Json[];
    const still = await sharp(
      Buffer.from(await (await fetch(`${base}/t/p/original${s1[0]!.still_path}`)).arrayBuffer()),
    ).metadata();
    expect([still.width, still.height]).toEqual([640, 360]);
    const person = (await api('/3/person/920003')).body;
    const prof = await sharp(
      Buffer.from(await (await fetch(`${base}/t/p/h632${person.profile_path}`)).arrayBuffer()),
    ).metadata();
    expect([prof.width, prof.height]).toEqual([300, 450]);
  });

  it('404s unknown files and sizes', async () => {
    const p = await paths();
    expect((await fetch(`${base}/t/p/w500/doesNotExist.jpg`)).status).toBe(404);
    expect((await fetch(`${base}/t/p/w123${p.poster}`)).status).toBe(404);
    expect((await fetch(`${base}/t/p/w500`)).status).toBe(404);
  });

  it('health endpoint', async () => {
    const res = await fetch(`${base}/__health`);
    expect(res.status).toBe(200);
  });
});
