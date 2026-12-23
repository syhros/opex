/**
 * Discover: search TMDB for films and shows (in a library or not) and keep a watchlist of
 * wanted titles that aren't in a library yet. When a wanted title turns up in a library
 * (same TMDB id), entries link to it.
 */
import { discoverListSchema, pickTrailer, wantedInputSchema, type AnimeDiscoverResponse, type AnimeSearchResult, type DiscoverResult, type TmdbArtwork, type TmdbTitle, type Trailer, type WantedEntry } from '@opex/shared';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { items, wanted } from '../db/schema';
import { adoptWantedTitles } from '../services/watchlist';
import { normalizeTitleKey } from '../library/parser';
import { certificationFromMovie, certificationFromTv, pickImage, titleSimilarity } from '../metadata/matcher';
import { getTmdb, tmdbHttpError, type TmdbCredits, type TmdbSearchMovie, type TmdbSearchTv } from '../metadata/tmdb';
import { animeIds, discoverAnilist } from '../metadata/anime';
import { requireViewer, viewerOf } from '../access/viewer';
import { friendsWith } from '../services/joined';

const yearOf = (d: string | null | undefined): number | null => {
  const y = d ? Number(d.slice(0, 4)) : NaN;
  return Number.isFinite(y) && y > 1800 ? y : null;
};

/** Library items by TMDB id per kind (top-level movies/shows only), in the user's libraries and age limit. */
function libraryIds(ctx: Ctx, userId: number, kind: 'movie' | 'show', tmdbIds: number[]): Map<number, number> {
  if (!tmdbIds.length) return new Map();
  const viewer = viewerOf(ctx, userId);
  const rows = ctx.db
    .select({ id: items.id, tmdbId: items.tmdbId, libraryId: items.libraryId, certification: items.certification })
    .from(items)
    .where(and(eq(items.kind, kind), isNotNull(items.tmdbId), inArray(items.tmdbId, tmdbIds)))
    .orderBy(items.id)
    .all()
    .filter((r) => viewer.canSee({ library: r.libraryId }) && viewer.allowsRating(r.certification));
  const out = new Map<number, number>();
  for (const r of rows) if (r.tmdbId && !out.has(r.tmdbId)) out.set(r.tmdbId, r.id);
  return out;
}

/** Your wanted titles, as `kind:tmdbId`. */
function wantedKeys(ctx: Ctx, userId: number): Set<string> {
  return new Set(ctx.db.select({ kind: wanted.kind, tmdbId: wanted.tmdbId }).from(wanted).where(eq(wanted.userId, userId)).all().map((w) => `${w.kind}:${w.tmdbId}`));
}

type Found = Omit<DiscoverResult, 'inLibraryItemId' | 'wanted'> & { popularity: number };
const rating = (v: number | undefined) => (v ? Math.round(v * 10) / 10 : null);
const fromMovie = (m: TmdbSearchMovie, poster: (p: string | null | undefined) => string | null): Found => ({
  kind: 'movie',
  tmdbId: m.id,
  title: m.title,
  year: yearOf(m.release_date),
  overview: m.overview || null,
  posterPath: m.poster_path ?? null,
  posterUrl: poster(m.poster_path),
  rating: rating(m.vote_average),
  popularity: m.popularity ?? 0,
});
const fromTv = (t: TmdbSearchTv, poster: (p: string | null | undefined) => string | null): Found => ({
  kind: 'show',
  tmdbId: t.id,
  title: t.name,
  year: yearOf(t.first_air_date),
  overview: t.overview || null,
  posterPath: t.poster_path ?? null,
  posterUrl: poster(t.poster_path),
  rating: rating(t.vote_average),
  popularity: t.popularity ?? 0,
});

/** TMDB's lists change slowly: each is asked for at most every few hours. */
export const LIST_TTL_MS = 3 * 60 * 60_000;
const listCaches = new WeakMap<Ctx, Map<string, { at: number; found: Found[] }>>();
function listCache(ctx: Ctx): Map<string, { at: number; found: Found[] }> {
  let c = listCaches.get(ctx);
  if (!c) listCaches.set(ctx, (c = new Map()));
  return c;
}

const trailerCaches = new WeakMap<Ctx, Map<string, { at: number; trailer: Trailer }>>();
function trailerCache(ctx: Ctx): Map<string, { at: number; trailer: Trailer }> {
  let c = trailerCaches.get(ctx);
  if (!c) trailerCaches.set(ctx, (c = new Map()));
  return c;
}

export async function discoverRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/discover/search', async (req): Promise<DiscoverResult[]> => {
    const user = requireUser(req);
    const { q } = z.object({ q: z.string().trim().min(1).max(200) }).parse(req.query);
    const tmdb = getTmdb(ctx);
    if (!tmdb.hasKey()) throw new HttpError(409, 'no_tmdb_key', 'TMDB isn’t set up on this server');
    let movies, shows;
    try {
      [movies, shows] = await Promise.all([tmdb.searchMovie(q), tmdb.searchTv(q)]);
    } catch (err) {
      throw tmdbHttpError(err);
    }
    const poster = (p: string | null | undefined) => (p ? tmdb.imageUrl(p, 'w342') : null);
    const list = [...movies.results.slice(0, 20).map((m) => fromMovie(m, poster)), ...shows.results.slice(0, 20).map((t) => fromTv(t, poster))].sort(
      (a, b) => b.popularity - a.popularity,
    );
    const inLib = {
      movie: libraryIds(ctx, user.id, 'movie', list.filter((x) => x.kind === 'movie').map((x) => x.tmdbId)),
      show: libraryIds(ctx, user.id, 'show', list.filter((x) => x.kind === 'show').map((x) => x.tmdbId)),
    };
    const mine = wantedKeys(ctx, user.id);
    // TMDB also matches alternative titles and overviews ("Dune" → "Anatomy of a Fall"):
    // keep titles that contain the search, unless that leaves almost nothing.
    const key = normalizeTitleKey(q);
    const relevant = list.filter((x) => normalizeTitleKey(x.title).includes(key) || titleSimilarity(q, x.title) >= 0.5);
    let shown = (relevant.length >= 3 ? relevant : list.slice(0, 6)).slice(0, 12);
    // Someone with an age limit searches only what's already here for them: TMDB's search
    // results don't carry a rating to check.
    if (requireViewer(ctx, req).hasAgeLimit) shown = relevant.filter((x) => inLib[x.kind].has(x.tmdbId)).slice(0, 12);
    return shown.map(({ popularity: _p, ...x }) => ({ ...x, inLibraryItemId: inLib[x.kind].get(x.tmdbId) ?? null, wanted: mine.has(`${x.kind}:${x.tmdbId}`) }));
  });

  /**
   * A TMDB list to browse (trending this week, popular, top rated) of films or shows, whether
   * you have them or not. Someone with an age limit sees only those already here for them:
   * the lists carry no rating to check.
   */
  app.get('/discover/lists/:list', async (req): Promise<DiscoverResult[]> => {
    const user = requireUser(req);
    const { list } = z.object({ list: discoverListSchema }).parse(req.params);
    // joined=1 (joined libraries): also say which friends have the titles you don't.
    const { kind, joined } = z.object({ kind: z.enum(['movie', 'show']), joined: z.enum(['0', '1']).optional() }).parse(req.query);
    const tmdb = getTmdb(ctx);
    if (!tmdb.hasKey()) throw new HttpError(409, 'no_tmdb_key', 'TMDB isn’t set up on this server');
    const key = `${list}:${kind}:${ctx.settings.get().metadataLanguage}`;
    const cache = listCache(ctx);
    let hit = cache.get(key);
    if (!hit || Date.now() - hit.at > LIST_TTL_MS) {
      const poster = (p: string | null | undefined) => (p ? tmdb.imageUrl(p, 'w342') : null);
      try {
        const found = kind === 'movie' ? (await tmdb.movieList(list)).results.map((m) => fromMovie(m, poster)) : (await tmdb.tvList(list)).results.map((t) => fromTv(t, poster));
        hit = { at: Date.now(), found: found.slice(0, 20) };
        cache.set(key, hit);
      } catch (err) {
        // TMDB down: the last answer, however old, beats an empty row.
        if (!hit) throw tmdbHttpError(err);
      }
    }
    const inLib = libraryIds(ctx, user.id, kind, hit.found.map((x) => x.tmdbId));
    const mine = wantedKeys(ctx, user.id);
    const limited = requireViewer(ctx, req).hasAgeLimit;
    const shown = hit.found.filter((x) => !limited || inLib.has(x.tmdbId));
    const notHere = shown.filter((x) => !inLib.has(x.tmdbId)).map((x) => ({ kind, title: x.title, sortTitle: x.title, year: x.year, tmdbId: x.tmdbId }));
    const friends = joined === '1' && !req.federationLink && !limited ? await friendsWith(ctx, user, kind, notHere) : null;
    return shown.map(({ popularity: _p, ...x }) => {
      const out: DiscoverResult = { ...x, inLibraryItemId: inLib.get(x.tmdbId) ?? null, wanted: mine.has(`${x.kind}:${x.tmdbId}`) };
      const names = friends?.get(x.tmdbId);
      if (names?.length) out.friends = names;
      return out;
    });
  });

  // AniList's answer to the same search, when "Anime from AniList" is on: anime TMDB knows by
  // another name (romaji titles), tied to TMDB through the anime ID list, plus what the list
  // can't tie (shown with a link only). Its own request, as AniList is paced to 1 per 2.5 s.
  app.get('/discover/anime', async (req, reply): Promise<AnimeDiscoverResponse> => {
    const user = requireUser(req);
    const { q } = z.object({ q: z.string().trim().min(1).max(200) }).parse(req.query);
    // Someone with an age limit gets TMDB's answer only (see above): AniList's carry no rating.
    if (!ctx.settings.get().animeMetadata || q.length < 3 || requireViewer(ctx, req).hasAgeLimit) return { enabled: false, mapped: [], other: [] };
    // A search typed past (the page moved on) shouldn't hold the queue.
    const gone = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) gone.abort();
    });
    let media;
    try {
      media = await discoverAnilist(ctx, q, gone.signal);
    } catch (err) {
      if (gone.signal.aborted) return { enabled: true, mapped: [], other: [] };
      ctx.log.warn({ err: (err as Error).message }, 'AniList search failed');
      throw new HttpError(502, 'anilist_unreachable', 'AniList isn’t answering right now');
    }
    const tmdb = getTmdb(ctx);
    const toTmdb = new Map((tmdb.hasKey() ? await animeIds(ctx) : []).map((e) => [e.anilistId, e.tmdbTv]));
    const asAnilist = (m: (typeof media)[number]): AnimeSearchResult | null => {
      const title = m.title.english || m.title.romaji || m.title.native;
      if (!title) return null;
      return {
        anilistId: m.id,
        title,
        altTitle: [m.title.romaji, m.title.english].find((t) => t && t !== title) ?? null,
        year: m.seasonYear ?? null,
        format: m.format ?? null,
        episodes: m.episodes ?? null,
        posterUrl: m.coverImage?.large ?? null,
        url: m.siteUrl ?? `https://anilist.co/anime/${m.id}`,
      };
    };
    // Several AniList entries (seasons, films) are often one TMDB show.
    const byTv = new Map<number, typeof media>();
    const untied: typeof media = [];
    for (const m of media) {
      const tv = toTmdb.get(m.id);
      if (tv) byTv.set(tv, [...(byTv.get(tv) ?? []), m]);
      else untied.push(m);
    }
    // The first few shows; one TMDB can't describe goes back to being an AniList result.
    const tvIds = [...byTv.keys()];
    const found = await Promise.all(tvIds.slice(0, 5).map((id) => tmdb.tv(id).catch(() => null)));
    const shows = found.filter((t) => t !== null);
    tvIds.forEach((id, i) => {
      if (i >= 5 || found[i] === null) untied.push(byTv.get(id)![0]!);
    });
    const order = new Map(media.map((m, i) => [m.id, i]));
    const other = untied
      .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
      .map(asAnilist)
      .filter((x) => x !== null);
    const inLib = libraryIds(ctx, user.id, 'show', shows.map((t) => t.id));
    const mine = wantedKeys(ctx, user.id);
    const mapped: DiscoverResult[] = shows.map((t) => ({
      kind: 'show',
      tmdbId: t.id,
      title: t.name,
      year: yearOf(t.first_air_date),
      overview: t.overview || null,
      posterPath: t.poster_path ?? null,
      posterUrl: t.poster_path ? tmdb.imageUrl(t.poster_path, 'w342') : null,
      rating: t.vote_average ? Math.round(t.vote_average * 10) / 10 : null,
      inLibraryItemId: inLib.get(t.id) ?? null,
      wanted: mine.has(`show:${t.id}`),
      via: 'anilist',
    }));
    return { enabled: true, mapped, other: other.slice(0, 8) };
  });

  // A film's or show's trailer (Watch trailer on its page). Kept a day: trailers rarely change.
  app.get('/discover/trailer/:kind/:tmdbId', async (req): Promise<Trailer> => {
    requireUser(req);
    const { kind, tmdbId } = z.object({ kind: z.enum(['movie', 'show']), tmdbId: z.coerce.number().int().positive() }).parse(req.params);
    const tmdb = getTmdb(ctx);
    if (!tmdb.hasKey()) return { key: null, name: null };
    const lang = ctx.settings.get().metadataLanguage;
    const cache = trailerCache(ctx);
    const ck = `${lang}:${kind}:${tmdbId}`;
    const hit = cache.get(ck);
    if (hit && Date.now() - hit.at < 86_400_000) return hit.trailer;
    try {
      const trailer = pickTrailer((await tmdb.videos(kind === 'show' ? 'tv' : 'movie', tmdbId)).results, lang);
      if (cache.size > 2000) cache.clear();
      cache.set(ck, { at: Date.now(), trailer });
      return trailer;
    } catch (err) {
      throw tmdbHttpError(err);
    }
  });

  // Info page for a title that may not be in a library (watchlist "Not in library" cards).
  app.get('/discover/title/:kind/:tmdbId', async (req): Promise<TmdbTitle> => {
    const user = requireUser(req);
    const p = z.object({ kind: z.enum(['movie', 'show']), tmdbId: z.coerce.number().int().positive() }).parse(req.params);
    const tmdb = getTmdb(ctx);
    if (!tmdb.hasKey()) throw new HttpError(409, 'no_tmdb_key', 'TMDB isn’t set up on this server');
    const settings = ctx.settings.get();
    const lang = settings.metadataLanguage;
    const img = (path: string | null | undefined, size: string) => (path ? tmdb.imageUrl(path, size) : null);
    const isWanted = !!ctx.db
      .select({ id: wanted.tmdbId })
      .from(wanted)
      .where(and(eq(wanted.userId, user.id), eq(wanted.kind, p.kind), eq(wanted.tmdbId, p.tmdbId)))
      .get();
    const inLibraryItemId = libraryIds(ctx, user.id, p.kind, [p.tmdbId]).get(p.tmdbId) ?? null;
    const viewer = requireViewer(ctx, req);
    const withinLimit = (t: TmdbTitle): TmdbTitle => {
      if (!viewer.allowsRating(t.certification)) throw new HttpError(403, 'age_limit', 'This title is above your age limit');
      return t;
    };
    const castOf = (c: TmdbCredits | undefined) =>
      (c?.cast ?? [])
        .slice()
        .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
        .slice(0, 15)
        .map((x) => ({ tmdbId: x.id, name: x.name, character: x.character || null, profileUrl: img(x.profile_path, 'w185') }));
    try {
      if (p.kind === 'movie') {
        const m = await tmdb.movie(p.tmdbId);
        return withinLimit({
          kind: 'movie',
          tmdbId: m.id,
          title: m.title,
          year: yearOf(m.release_date),
          overview: m.overview || null,
          tagline: m.tagline || null,
          genres: (m.genres ?? []).map((g) => g.name),
          runtimeMin: m.runtime || null,
          certification: certificationFromMovie(m, settings.metadataRegion),
          rating: m.vote_average ? Math.round(m.vote_average * 10) / 10 : null,
          seasonCount: null,
          credit: (m.credits?.crew ?? []).filter((c) => c.job === 'Director').map((c) => c.name).join(', ') || null,
          posterPath: m.poster_path ?? null,
          posterUrl: img(m.poster_path, 'w500'),
          backdropUrl: img(m.backdrop_path ?? pickImage(m.images?.backdrops, lang)?.file_path, 'w1280'),
          logoUrl: img(pickImage(m.images?.logos, lang)?.file_path, 'w500'),
          cast: castOf(m.credits),
          inLibraryItemId,
          wanted: isWanted,
        });
      }
      const t = await tmdb.tv(p.tmdbId);
      return withinLimit({
        kind: 'show',
        tmdbId: t.id,
        title: t.name,
        year: yearOf(t.first_air_date),
        overview: t.overview || null,
        tagline: t.tagline || null,
        genres: (t.genres ?? []).map((g) => g.name),
        runtimeMin: t.episode_run_time?.[0] ?? null,
        certification: certificationFromTv(t, settings.metadataRegion),
        rating: t.vote_average ? Math.round(t.vote_average * 10) / 10 : null,
        seasonCount: (t.seasons ?? []).filter((s) => (s.season_number ?? 0) > 0).length || null,
        credit: ((t as { created_by?: { name: string }[] }).created_by ?? []).map((c) => c.name).join(', ') || null,
        posterPath: t.poster_path ?? null,
        posterUrl: img(t.poster_path, 'w500'),
        backdropUrl: img(t.backdrop_path ?? pickImage(t.images?.backdrops, lang)?.file_path, 'w1280'),
        logoUrl: img(pickImage(t.images?.logos, lang)?.file_path, 'w500'),
        cast: castOf(t.credits),
        inLibraryItemId,
        wanted: isWanted,
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw tmdbHttpError(err);
    }
  });

  // Backdrops and logos of any TMDB title (to dress a playlist).
  app.get('/discover/artwork/:kind/:tmdbId', async (req): Promise<TmdbArtwork> => {
    requireUser(req);
    const p = z.object({ kind: z.enum(['movie', 'show']), tmdbId: z.coerce.number().int().positive() }).parse(req.params);
    const tmdb = getTmdb(ctx);
    if (!tmdb.hasKey()) throw new HttpError(409, 'no_tmdb_key', 'TMDB isn’t set up on this server');
    let imgs;
    try {
      imgs = p.kind === 'movie' ? await tmdb.movieImages(p.tmdbId) : await tmdb.tvImages(p.tmdbId);
    } catch (err) {
      throw tmdbHttpError(err);
    }
    const map = (list: typeof imgs.backdrops, size: string) =>
      (list ?? [])
        .slice()
        .sort((a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0))
        .slice(0, 30)
        .map((i) => ({ path: i.file_path, url: tmdb.imageUrl(i.file_path, size), width: i.width ?? 0, height: i.height ?? 0, language: i.iso_639_1 ?? null }));
    return { posters: map(imgs.posters, 'w342'), backdrops: map(imgs.backdrops, 'w780'), logos: map(imgs.logos, 'w500') };
  });

  app.get('/wanted', async (req): Promise<WantedEntry[]> => {
    const user = requireUser(req);
    adoptWantedTitles(ctx, { userId: user.id });
    const rows = ctx.db.select().from(wanted).where(eq(wanted.userId, user.id)).all();
    const tmdb = getTmdb(ctx);
    const inLib = {
      movie: libraryIds(ctx, user.id, 'movie', rows.filter((r) => r.kind === 'movie').map((r) => r.tmdbId)),
      show: libraryIds(ctx, user.id, 'show', rows.filter((r) => r.kind === 'show').map((r) => r.tmdbId)),
    };
    return rows
      .map((r) => ({
        kind: r.kind,
        tmdbId: r.tmdbId,
        title: r.title,
        year: r.year,
        overview: r.overview,
        posterUrl: r.posterPath ? tmdb.imageUrl(r.posterPath, 'w342') : null,
        addedAt: r.addedAt,
        inLibraryItemId: inLib[r.kind].get(r.tmdbId) ?? null,
      }))
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  });

  app.put('/wanted', async (req) => {
    const user = requireUser(req);
    const b = wantedInputSchema.parse(req.body);
    ctx.db
      .insert(wanted)
      .values({ userId: user.id, kind: b.kind, tmdbId: b.tmdbId, title: b.title, year: b.year ?? null, overview: b.overview ?? null, posterPath: b.posterPath ?? null })
      .onConflictDoNothing()
      .run();
    return { kind: b.kind, tmdbId: b.tmdbId, wanted: true };
  });

  app.delete('/wanted/:kind/:tmdbId', async (req) => {
    const user = requireUser(req);
    const p = z.object({ kind: z.enum(['movie', 'show']), tmdbId: z.coerce.number().int().positive() }).parse(req.params);
    ctx.db.delete(wanted).where(and(eq(wanted.userId, user.id), eq(wanted.kind, p.kind), eq(wanted.tmdbId, p.tmdbId))).run();
    return { kind: p.kind, tmdbId: p.tmdbId, wanted: false };
  });
}
