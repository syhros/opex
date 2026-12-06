/**
 * Joined libraries: one Films (or TV) list with this server's titles and the same kind of
 * library from every linked friend's server.
 *
 * A title on several servers shows once. This server's copy always wins (it plays from home,
 * at full quality); among friends, the copy with the best resolution does. Friends' titles
 * carry `remote` so the app shows a friend badge and opens and plays them through that
 * friend's server. A friend who can't be reached simply drops out of the list for now.
 */
import { eq } from 'drizzle-orm';
import type { HomeResponse, HomeRow, HomeRowKind, ItemSummary, LibraryItemsQuery, LibraryItemsResponse } from '@opex/shared';
import type { AuthUser } from '../auth/auth';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { libraries, remoteServers, type RemoteServer } from '../db/schema';
import { noteRemoteResult } from '../federation/service';
import { fetchForRemote } from '../federation/remoteFetch';
import { getHome, listLibraryItems } from './browse';
import { fetchRemoteJson, markRemoteWatchlist } from './remoteWatchlist';

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const CACHE_MS = 60_000;
const RES_RANK: Record<string, number> = { '4K': 4, '2160p': 4, '1080p': 3, '720p': 2, SD: 1 };

type Fetcher = typeof fetch;
const cache = new Map<string, { at: number; items: ItemSummary[]; genres: string[]; decades: number[] }>();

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
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const page = (await res.json()) as LibraryItemsResponse;
    items.push(...page.items.map((i) => ({ ...i, remote: { serverId: remote.id, serverName: remote.name } })));
    genres = page.genres ?? genres;
    decades = page.decades ?? decades;
    cursor = page.nextCursor;
  } while (cursor && items.length < 20_000);
  const out = { at: Date.now(), items, genres, decades };
  cache.set(key, out);
  return out;
}

const identity = (i: ItemSummary) => (i.tmdbId ? `t${i.tmdbId}` : `n${i.sortTitle.toLowerCase()}|${i.year ?? ''}`);

/** Merge friends' titles into this server's list: one per title, home first, then best resolution. */
export function mergeJoined(local: ItemSummary[], remote: ItemSummary[]): ItemSummary[] {
  const home = new Set(local.map(identity));
  const best = new Map<string, ItemSummary>();
  for (const r of remote) {
    const id = identity(r);
    if (home.has(id)) continue;
    const cur = best.get(id);
    if (!cur || (RES_RANK[r.resolution ?? ''] ?? 0) > (RES_RANK[cur.resolution ?? ''] ?? 0)) best.set(id, r);
  }
  return [...local, ...best.values()];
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

  const remotes = ctx.db.select().from(remoteServers).all();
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
            noteRemoteResult(ctx, r.id, `Unreachable: ${(err as Error).message}`);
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
export function mergeHomes(local: HomeResponse, friends: { remote: RemoteServer; home: HomeResponse }[]): HomeResponse {
  if (!friends.length) return local;
  // Titles here (a friend's on your Watchlist row is still theirs).
  const mine = new Set([...local.hero, ...local.rows.flatMap((r) => r.items)].filter((i) => !i.remote && (i.kind === 'movie' || i.kind === 'show')).map(identity));
  const theirs = (i: ItemSummary) => !((i.kind === 'movie' || i.kind === 'show') && mine.has(identity(i)));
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
    const seen = new Set<string>();
    const items = [...(own?.items ?? []), ...others]
      .sort(sort)
      .filter((i) => {
        // The same film from two friends shows once.
        if (i.kind !== 'movie') return true;
        const k = identity(i);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, HOME_ROW_LIMIT);
    rowsOut.push({ ...template, items, href: own?.href });
  }
  for (const r of local.rows) if (!SHARED_ROWS.includes(r.kind)) rowsOut.push(r);
  // Hero: yours and theirs taking turns.
  const pools = [local.hero, ...friends.map((f) => tagged(f.home.hero, f.remote).filter(theirs))];
  const hero: ItemSummary[] = [];
  for (let i = 0; hero.length < HOME_HERO && pools.some((p) => i < p.length); i++) {
    for (const p of pools) if (p[i] && hero.length < HOME_HERO) hero.push(p[i]!);
  }
  return { hero, rows: rowsOut };
}

export async function getJoinedHome(ctx: Ctx, user: AuthUser, fetchImpl: Fetcher = fetch): Promise<HomeResponse> {
  const local = getHome(ctx, user.id);
  const remotes = ctx.db.select().from(remoteServers).all();
  const friends = (
    await Promise.all(
      remotes.map(async (remote) => {
        try {
          const home = await remoteHome(user, remote, fetchImpl);
          noteRemoteResult(ctx, remote.id, null);
          return { remote, home: markRemoteWatchlist(ctx, user.id, remote.id, structuredClone(home)) };
        } catch (err) {
          ctx.log.warn({ server: remote.name, err: (err as Error).message }, 'friend left out of the joined Home');
          noteRemoteResult(ctx, remote.id, `Unreachable: ${(err as Error).message}`);
          return null;
        }
      }),
    )
  ).filter((f): f is NonNullable<typeof f> => !!f);
  return mergeHomes(local, friends);
}
