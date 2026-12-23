/**
 * Joined libraries: one Films (or TV) list with this server's titles and the same kind of
 * library from every linked friend's server.
 *
 * A title on several servers shows once (see sameTitle.ts for how copies are recognised), with
 * every copy listed in `sources` so Play can pick one and the title's page can offer a choice.
 * This server's copy is the card when there is one; among friends, the copy with the best
 * resolution is. Friends' titles carry `remote` so the app shows a friend badge and opens and
 * plays them through that friend's server. A friend who can't be reached simply drops out of
 * the list for now.
 */
import { eq } from 'drizzle-orm';
import { libraryItemsQuerySchema, type HomeResponse, type HomeRow, type HomeRowKind, type ItemSummary, type LibraryItemsQuery, type LibraryItemsResponse, type SearchResponse, type TitleSource } from '@opex/shared';
import type { AuthUser } from '../auth/auth';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { libraries, type RemoteServer } from '../db/schema';
import { friendResting, FriendAnswered, noteFriendFailure, noteRemoteResult, remotesFor } from '../federation/service';
import { fetchForRemote } from '../federation/remoteFetch';
import { getHome, listLibraryItems } from './browse';
import { fetchRemoteJson, markRemoteWatchlist } from './remoteWatchlist';
import { sameTitle, TitleIndex, type TitleLike } from './sameTitle';
import { summariesInOrder } from '../dto/items';
import { viewerOf } from '../access/viewer';

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const CACHE_MS = 60_000;
const RES_RANK: Record<string, number> = { '4K': 4, '2160p': 4, '1080p': 3, '720p': 2, SD: 1 };

type Fetcher = typeof fetch;
const cache = new Map<string, { at: number; items: ItemSummary[]; genres: string[]; decades: number[] }>();
/** Fetches under way, so rows asking at once share one. */
const inflight = new Map<string, Promise<{ at: number; items: ItemSummary[]; genres: string[]; decades: number[] }>>();

function filterQuery(q: LibraryItemsQuery): URLSearchParams {
  const qs = new URLSearchParams();
  for (const k of ['sort', 'order', 'genre', 'decade', 'watched', 'resolution', 'hdr', 'channels'] as const) {
    const v = q[k];
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  return qs;
}

/** Every title of one friend library matching the filters (pages of 500, cached for a minute). */
async function remoteLibrary(ctx: Ctx, user: AuthUser, remote: RemoteServer, libId: number, q: LibraryItemsQuery, fetchImpl: Fetcher) {
  const filters = filterQuery(q);
  const key = `${user.id}:${remote.id}:${libId}:${filters}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;
  const run = fetchRemoteLibrary(user, remote, libId, filters, fetchImpl)
    .then((out) => {
      cache.set(key, out);
      return out;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

async function fetchRemoteLibrary(user: AuthUser, remote: RemoteServer, libId: number, filters: URLSearchParams, fetchImpl: Fetcher) {
  const items: ItemSummary[] = [];
  let genres: string[] = [];
  let decades: number[] = [];
  let cursor: string | null = null;
  const get = fetchForRemote(remote, fetchImpl);
  do {
    const qs = new URLSearchParams(filters);
    qs.set('limit', '500');
    if (cursor) qs.set('cursor', cursor);
    const res = await get(`${remote.url}/api/libraries/${libId}/items?${qs}`, {
      headers: { authorization: `Bearer ${remote.token}`, 'x-opex-remote-user-id': String(user.id), 'x-opex-remote-user-name': encodeURIComponent(user.username), accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new FriendAnswered(res.status);
    const page = (await res.json()) as LibraryItemsResponse;
    items.push(...page.items.map((i) => ({ ...i, remote: { serverId: remote.id, serverName: remote.name } })));
    genres = page.genres ?? genres;
    decades = page.decades ?? decades;
    cursor = page.nextCursor;
  } while (cursor && items.length < 20_000);
  return { at: Date.now(), items, genres, decades };
}

const rank = (i: Pick<ItemSummary, 'resolution'>) => RES_RANK[i.resolution ?? ''] ?? 0;

export function sourceOf(i: ItemSummary): TitleSource {
  return { serverId: i.remote?.serverId ?? null, serverName: i.remote?.serverName ?? null, itemId: i.id, resolution: i.resolution, hdr: i.hdr };
}

/** Add a copy to a title's sources (yours first, then by resolution). */
function addSource(to: ItemSummary, copy: ItemSummary): void {
  const list = to.sources?.length ? to.sources : [sourceOf(to)];
  if (!list.some((s) => s.serverId === (copy.remote?.serverId ?? null) && s.itemId === copy.id)) list.push(sourceOf(copy));
  list.sort((a, b) => (a.serverId === null ? -1 : 0) - (b.serverId === null ? -1 : 0) || (RES_RANK[b.resolution ?? ''] ?? 0) - (RES_RANK[a.resolution ?? ''] ?? 0));
  to.sources = list;
}

/**
 * Merge friends' titles into this server's list: one card per title, carrying every copy in
 * `sources`. Your copy is the card when you have one; otherwise the friend copy with the best
 * resolution.
 */
export function mergeJoined(local: ItemSummary[], remote: ItemSummary[]): ItemSummary[] {
  const out = local.map((i) => ({ ...i }));
  const index = new TitleIndex(out.filter((i) => i.kind === 'movie' || i.kind === 'show'));
  for (const r of [...remote].sort((a, b) => rank(b) - rank(a))) {
    const card = index.find(r);
    if (card) {
      addSource(card, r);
      continue;
    }
    const mine = { ...r };
    out.push(mine);
    index.add(mine);
  }
  return out;
}

function compare(q: LibraryItemsQuery) {
  const dir = q.order === 'desc' ? -1 : 1;
  const nullsLast = <T>(a: T | null | undefined, b: T | null | undefined, cmp: (x: T, y: T) => number): number => {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    return cmp(a, b) * dir;
  };
  const num = (x: number, y: number) => x - y;
  const str = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const byTitle = (a: ItemSummary, b: ItemSummary) => collator.compare(a.sortTitle, b.sortTitle);
  return (a: ItemSummary, b: ItemSummary): number => {
    let p = 0;
    switch (q.sort) {
      case 'year':
        p = nullsLast(a.year, b.year, num);
        break;
      case 'added':
        p = nullsLast(a.addedAt, b.addedAt, str);
        break;
      case 'rating':
        p = nullsLast(a.rating, b.rating, num);
        break;
      case 'runtime':
        p = nullsLast(a.runtimeMin, b.runtimeMin, num);
        break;
      case 'lastWatched':
        p = nullsLast(a.state?.lastPlayedAt, b.state?.lastPlayedAt, str);
        break;
      default:
        p = byTitle(a, b) * dir;
    }
    return p || byTitle(a, b);
  };
}

const letterOf = (t: string) => {
  const c = t.trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
};

export async function listJoinedItems(ctx: Ctx, user: AuthUser, libraryId: number, q: LibraryItemsQuery, fetchImpl: Fetcher = fetch): Promise<LibraryItemsResponse> {
  const lib = ctx.db.select().from(libraries).where(eq(libraries.id, libraryId)).get();
  if (!lib) throw new HttpError(404, 'not_found', 'Library not found');
  const local = listLibraryItems(ctx, user.id, libraryId, { ...q, cursor: undefined, letter: undefined, limit: 1_000_000 });

  const remotes = remotesFor(ctx, user.id).filter((r) => !friendResting(r.id));
  const fetched = await Promise.all(
    remotes.flatMap((r) =>
      r.libraries
        .filter((l) => l.type === lib.type)
        .map(async (l) => {
          try {
            const out = await remoteLibrary(ctx, user, r, l.id, q, fetchImpl);
            noteRemoteResult(ctx, r.id, null);
            return out;
          } catch (err) {
            ctx.log.warn({ server: r.name, err: (err as Error).message }, 'friend library left out of the joined list');
            noteFriendFailure(ctx, r.id, err);
            return null;
          }
        }),
    ),
  );
  const ok = fetched.filter((f): f is NonNullable<typeof f> => !!f);
  for (const r of remotes) markRemoteWatchlist(ctx, user.id, r.id, ok.flatMap((f) => f.items).filter((i) => i.remote?.serverId === r.id));
  const merged = mergeJoined(
    local.items,
    ok.flatMap((f) => f.items),
  ).sort(compare(q));

  const letters: Record<string, number> = {};
  if (q.sort === 'title') merged.forEach((m, i) => (letters[letterOf(m.sortTitle)] ??= i));
  let offset = 0;
  if (q.cursor) offset = Math.max(0, Number.parseInt(Buffer.from(q.cursor, 'base64url').toString(), 10) || 0);
  else if (q.letter && q.sort === 'title') offset = letters[q.letter === '#' ? '#' : letterOf(q.letter)] ?? 0;
  const next = offset + q.limit;
  return {
    items: merged.slice(offset, next),
    total: merged.length,
    nextCursor: next < merged.length ? Buffer.from(String(next)).toString('base64url') : null,
    genres: [...new Set([...local.genres, ...ok.flatMap((f) => f.genres)])].sort((a, b) => collator.compare(a, b)),
    decades: [...new Set([...local.decades, ...ok.flatMap((f) => f.decades)])].sort((a, b) => a - b),
    letters,
  };
}

/**
 * Which friends have each of these titles (keyed by TMDB id): the mark on a Trending card.
 * Uses each friend's whole Films or TV list, as the joined library does (cached for a minute).
 */
export async function friendsWith(ctx: Ctx, user: AuthUser, kind: 'movie' | 'show', titles: TitleLike[], fetchImpl: Fetcher = fetch): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  const libType = kind === 'movie' ? 'movies' : 'shows';
  const remotes = remotesFor(ctx, user.id).filter((r) => !friendResting(r.id) && r.libraries.some((l) => l.type === libType));
  if (!remotes.length || !titles.length) return out;
  const q = libraryItemsQuerySchema.parse({});
  await Promise.all(
    remotes.map(async (r) => {
      try {
        const lists = await Promise.all(r.libraries.filter((l) => l.type === libType).map((l) => remoteLibrary(ctx, user, r, l.id, q, fetchImpl)));
        noteRemoteResult(ctx, r.id, null);
        const theirs = new TitleIndex<TitleLike>(lists.flatMap((l) => l.items));
        for (const t of titles) {
          if (!t.tmdbId || !theirs.find(t)) continue;
          const names = out.get(t.tmdbId) ?? [];
          if (!names.includes(r.name)) names.push(r.name);
          out.set(t.tmdbId, names);
        }
      } catch (err) {
        ctx.log.warn({ server: r.name, err: (err as Error).message }, 'friend left out of a list’s copies');
        noteFriendFailure(ctx, r.id, err);
      }
    }),
  );
  return out;
}

// ── Joined Home ──────────────────────────────────────────────────────────

const homeCache = new Map<string, { at: number; home: HomeResponse }>();
const HOME_ROW_LIMIT = 20;
const HOME_HERO = 5;
/** Rows that take friends' titles too; the rest (watchlist, playlists, picks) are yours alone. */
const SHARED_ROWS: HomeRowKind[] = ['continue', 'recent-movies', 'recent-episodes'];

async function remoteHome(user: AuthUser, remote: RemoteServer, fetchImpl: Fetcher): Promise<HomeResponse> {
  const key = `${user.id}:${remote.id}`;
  const hit = homeCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.home;
  const home = await fetchRemoteJson<HomeResponse>(remote, user, '/api/home', fetchImpl, 6_000);
  homeCache.set(key, { at: Date.now(), home });
  return home;
}

/** Forget cached friends' Homes for someone (after they change progress there). */
export function forgetJoinedHome(userId: number): void {
  for (const k of homeCache.keys()) if (k.startsWith(`${userId}:`)) homeCache.delete(k);
}

const tagged = (items: ItemSummary[], r: RemoteServer) => items.map((i) => ({ ...i, remote: { serverId: r.id, serverName: r.name } }));
const byDesc = (key: (i: ItemSummary) => string | null | undefined) => (a: ItemSummary, b: ItemSummary) => (key(b) ?? '').localeCompare(key(a) ?? '');

/**
 * Your Home with friends' titles in it: their Continue Watching (your progress on their server)
 * and Recently Added rows mixed into yours by date, and some of their featured titles in the
 * hero. A title you have yourself shows once, as yours.
 */
export function mergeHomes(local: HomeResponse, friends: { remote: RemoteServer; home: HomeResponse }[], library: TitleLike[] = []): HomeResponse {
  if (!friends.length) return local;
  // Titles here: your whole library, and what's on your Home (a friend's on your Watchlist row is still theirs).
  const homeTitles = [...local.hero, ...local.rows.flatMap((r) => r.items)].filter((i) => !i.remote && (i.kind === 'movie' || i.kind === 'show'));
  const mine = new TitleIndex<TitleLike>([...library, ...homeTitles]);
  const theirs = (i: ItemSummary) => !((i.kind === 'movie' || i.kind === 'show') && mine.find(i));
  const rowsOut: HomeRow[] = [];
  for (const kind of SHARED_ROWS) {
    const own = local.rows.find((r) => r.kind === kind);
    const others = friends.flatMap((f) => {
      const row = f.home.rows.find((r) => r.kind === kind);
      return row ? tagged(row.items, f.remote).filter(theirs) : [];
    });
    if (!own && !others.length) continue;
    const template = own ?? friends.map((f) => f.home.rows.find((r) => r.kind === kind)).find((r) => !!r)!;
    const sort = kind === 'continue' ? byDesc((i) => i.state?.lastPlayedAt) : byDesc((i) => i.addedAt);
    const seen = new TitleIndex<ItemSummary>();
    const items = [...(own?.items ?? []), ...others]
      .sort(sort)
      .filter((i) => {
        // The same film from two friends shows once, with both copies to play from.
        if (i.kind !== 'movie' || kind === 'continue') return true;
        const first = seen.find(i);
        if (first) {
          addSource(first, i);
          return false;
        }
        seen.add(i);
        return true;
      })
      .slice(0, HOME_ROW_LIMIT);
    rowsOut.push({ ...template, items, href: own?.href });
  }
  for (const r of local.rows) if (!SHARED_ROWS.includes(r.kind)) rowsOut.push(r);
  // Hero: yours and theirs taking turns.
  const pools = [local.hero, ...friends.map((f) => tagged(f.home.hero, f.remote).filter(theirs))];
  const hero: ItemSummary[] = [];
  const inHero = new TitleIndex<ItemSummary>();
  for (let i = 0; hero.length < HOME_HERO && pools.some((p) => i < p.length); i++) {
    for (const p of pools) {
      const h = p[i];
      if (!h || hero.length >= HOME_HERO || inHero.find(h)) continue;
      inHero.add(h);
      hero.push(h);
    }
  }
  return { hero, rows: rowsOut };
}

/** Films and shows in this server's libraries, for spotting friends' copies of them. */
export function libraryTitles(ctx: Ctx): TitleLike[] {
  return ctx.db.$client
    .prepare("SELECT kind, title, sort_title AS sortTitle, year, tmdb_id AS tmdbId FROM items WHERE kind IN ('movie', 'show')")
    .all() as TitleLike[];
}

export async function getJoinedHome(ctx: Ctx, user: AuthUser, fetchImpl: Fetcher = fetch): Promise<HomeResponse> {
  const local = getHome(ctx, user.id);
  const remotes = remotesFor(ctx, user.id).filter((r) => !friendResting(r.id));
  const friends = (
    await Promise.all(
      remotes.map(async (remote) => {
        try {
          const home = await remoteHome(user, remote, fetchImpl);
          noteRemoteResult(ctx, remote.id, null);
          return { remote, home: markRemoteWatchlist(ctx, user.id, remote.id, structuredClone(home)) };
        } catch (err) {
          ctx.log.warn({ server: remote.name, err: (err as Error).message }, 'friend left out of the joined Home');
          noteFriendFailure(ctx, remote.id, err);
          return null;
        }
      }),
    )
  ).filter((f): f is NonNullable<typeof f> => !!f);
  return mergeHomes(local, friends, libraryTitles(ctx));
}

// ── Copies of one title ──────────────────────────────────────────────────

const sourcesCache = new Map<string, { at: number; items: ItemSummary[] }>();

/** A friend's films or shows found by name (their search), cached for a minute. */
async function remoteMatches(user: AuthUser, remote: RemoteServer, kind: 'movie' | 'show', title: string, fetchImpl: Fetcher): Promise<ItemSummary[]> {
  const key = `${user.id}:${remote.id}:${kind}:${title.toLowerCase()}`;
  const hit = sourcesCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.items;
  const qs = new URLSearchParams({ q: title, type: kind === 'movie' ? 'films' : 'tv', limit: '20' });
  const res = await fetchRemoteJson<SearchResponse>(remote, user, `/api/search?${qs}`, fetchImpl, 6_000);
  const items = tagged(kind === 'movie' ? res.films : res.shows, remote);
  sourcesCache.set(key, { at: Date.now(), items });
  return items;
}

/**
 * Every copy of a film or show: this server's (that you can see) and each friend's. Yours come
 * first, then friends' by resolution. A friend who can't be reached is left out.
 */
export async function findTitleSources(ctx: Ctx, user: AuthUser, want: TitleLike, fetchImpl: Fetcher = fetch): Promise<TitleSource[]> {
  const year = want.year ?? null;
  const rows = ctx.db.$client
    .prepare(
      `SELECT id, kind, title, sort_title AS sortTitle, year, tmdb_id AS tmdbId FROM items
       WHERE kind = ? AND (tmdb_id = ? OR ? IS NULL OR year IS NULL OR year BETWEEN ? - 1 AND ? + 1)`,
    )
    .all(want.kind, want.tmdbId ?? -1, year, year, year) as (TitleLike & { id: number })[];
  const ids = rows.filter((r) => sameTitle(r, want)).map((r) => r.id);
  const visible = viewerOf(ctx, user.id).visible(ids);
  const local = summariesInOrder(ctx, user.id, ids.filter((id) => visible.has(id)));

  const libType = want.kind === 'movie' ? 'movies' : 'shows';
  const remotes = remotesFor(ctx, user.id).filter((r) => !friendResting(r.id) && r.libraries.some((l) => l.type === libType));
  const found = await Promise.all(
    remotes.map(async (r) => {
      try {
        const items = await remoteMatches(user, r, want.kind as 'movie' | 'show', want.title, fetchImpl);
        noteRemoteResult(ctx, r.id, null);
        return items.filter((i) => sameTitle(i, want));
      } catch (err) {
        ctx.log.warn({ server: r.name, err: (err as Error).message }, 'friend left out of a title’s copies');
        noteFriendFailure(ctx, r.id, err);
        return [];
      }
    }),
  );
  const sources = [...local.map(sourceOf), ...found.flat().sort((a, b) => rank(b) - rank(a)).map(sourceOf)];
  const seen = new Set<string>();
  return sources.filter((s) => {
    const k = `${s.serverId ?? ''}:${s.itemId}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
