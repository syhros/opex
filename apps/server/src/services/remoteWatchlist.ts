/**
 * Your watchlist for friends' titles. Watching a friend's title keeps its progress and watched
 * state on their server (that's where it plays), but the watchlist is yours, so it lives here:
 * the friend's item id plus a copy of its card, refreshed whenever the title passes through
 * (their pages, joined lists, the joined Home). The Watchlist and the Home row show these with
 * a friend badge even while the friend is offline.
 */
import type { ItemSummary } from '@opex/shared';
import type { AuthUser } from '../auth/auth';
import { HttpError } from '../auth/auth';
import type { Ctx } from '../context';
import { nowIso, rows, run } from '../dto/queries';
import { fetchForRemote } from '../federation/remoteFetch';
import { FriendAnswered, friendsAllowed, getRemoteFor, noteFriendFailure, noteRemoteResult } from '../federation/service';
import type { RemoteServer } from '../db/schema';

type RwCtx = Pick<Ctx, 'db'>;

/** The card fields kept for a friend's title (a detail response carries much more). */
const CARD_KEYS = [
  'id', 'kind', 'libraryId', 'title', 'year', 'sortTitle', 'poster', 'backdrop', 'still', 'logo', 'runtimeMin', 'rating',
  'certification', 'genres', 'overview', 'addedAt', 'isNew', 'state', 'unwatchedCount', 'episodeCount', 'seasonCount',
  'tmdbId', 'showId', 'showTitle', 'seasonNumber', 'episodeNumber', 'episodeEnd', 'airDate', 'resolution', 'hdr',
] as const;

function card(o: Record<string, unknown>): ItemSummary {
  const out: Record<string, unknown> = {};
  for (const k of CARD_KEYS) out[k] = o[k] ?? null;
  out.genres = Array.isArray(o.genres) ? o.genres : [];
  out.isNew = o.isNew === true;
  out.inWatchlist = true;
  return out as unknown as ItemSummary;
}

function isTitle(o: Record<string, unknown>): boolean {
  return typeof o.id === 'number' && (o.kind === 'movie' || o.kind === 'show') && typeof o.title === 'string' && 'inWatchlist' in o;
}

export function remoteWatchlistIds(ctx: RwCtx, userId: number, serverId: number): Set<number> {
  return new Set(rows<{ itemId: number }>(ctx, `SELECT item_id AS itemId FROM remote_watchlist WHERE user_id = ? AND server_id = ?`, userId, serverId).map((r) => r.itemId));
}

/**
 * A friend's response as this person sees it: `inWatchlist` on its titles says whether they're
 * on your watchlist here (the friend's own answer is about their server), and the saved cards
 * of those that are get refreshed.
 */
export function markRemoteWatchlist<T>(ctx: RwCtx, userId: number, serverId: number, value: T): T {
  const ids = remoteWatchlistIds(ctx, userId, serverId);
  const fresh = new Map<number, ItemSummary>();
  const walk = (v: unknown, depth: number): void => {
    if (v === null || typeof v !== 'object' || depth > 8) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    if (isTitle(o)) {
      o.inWatchlist = ids.has(o.id as number);
      if (o.inWatchlist && !fresh.has(o.id as number)) fresh.set(o.id as number, card(o));
    }
    for (const x of Object.values(o)) if (x !== null && typeof x === 'object') walk(x, depth + 1);
  };
  walk(value, 0);
  for (const [id, c] of fresh) {
    run(ctx, `UPDATE remote_watchlist SET summary = ? WHERE user_id = ? AND server_id = ? AND item_id = ?`, JSON.stringify(c), userId, serverId, id);
  }
  return value;
}

/** GET a friend's /api path as this person. */
export async function fetchRemoteJson<T>(remote: RemoteServer, user: AuthUser, path: string, fetchImpl: typeof fetch = fetch, timeoutMs = 10_000): Promise<T> {
  const res = await fetchForRemote(remote, fetchImpl)(`${remote.url}${path}`, {
    headers: {
      authorization: `Bearer ${remote.token}`,
      'x-opex-remote-user-id': String(user.id),
      'x-opex-remote-user-name': encodeURIComponent(user.username),
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new FriendAnswered(res.status);
  return (await res.json()) as T;
}

/** Add a friend's film or show: its card comes from their server, so it must be reachable. */
export async function addRemoteToWatchlist(ctx: Ctx, user: AuthUser, serverId: number, itemId: number, fetchImpl: typeof fetch = fetch): Promise<ItemSummary> {
  const remote = getRemoteFor(ctx, user.id, serverId);
  let item: Record<string, unknown>;
  try {
    item = await fetchRemoteJson<Record<string, unknown>>(remote, user, `/api/items/${itemId}`, fetchImpl);
    noteRemoteResult(ctx, serverId, null);
  } catch (err) {
    noteFriendFailure(ctx, serverId, err);
    if (err instanceof FriendAnswered && err.status === 404) throw new HttpError(404, 'not_found', `That title is no longer on ${remote.name}`);
    throw new HttpError(502, 'friend_unreachable', `${remote.name} isn’t reachable right now`);
  }
  if (item.kind !== 'movie' && item.kind !== 'show') throw new HttpError(400, 'bad_kind', 'Only films and shows can be added to the watchlist');
  const c = card(item);
  run(
    ctx,
    `INSERT INTO remote_watchlist (user_id, server_id, item_id, summary, added_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id, server_id, item_id) DO UPDATE SET summary = excluded.summary`,
    user.id,
    serverId,
    itemId,
    JSON.stringify(c),
    nowIso(),
  );
  return { ...c, remote: { serverId, serverName: remote.name } };
}

export function removeRemoteFromWatchlist(ctx: RwCtx, userId: number, serverId: number, itemId: number): void {
  run(ctx, `DELETE FROM remote_watchlist WHERE user_id = ? AND server_id = ? AND item_id = ?`, userId, serverId, itemId);
}

/** This person's friends' titles on their watchlist, as watchlist entries (finished not yet worked out). */
export function remoteWatchlistItems(ctx: RwCtx, userId: number): { item: ItemSummary; addedAt: string }[] {
  if (!friendsAllowed(ctx, userId)) return [];
  return rows<{ serverId: number; serverName: string; summary: string; addedAt: string }>(
    ctx,
    `SELECT w.server_id AS serverId, s.name AS serverName, w.summary, w.added_at AS addedAt
       FROM remote_watchlist w JOIN remote_servers s ON s.id = w.server_id WHERE w.user_id = ?`,
    userId,
  ).flatMap((r) => {
    try {
      const item = JSON.parse(r.summary) as ItemSummary;
      return [{ item: { ...item, inWatchlist: true, remote: { serverId: r.serverId, serverName: r.serverName } }, addedAt: r.addedAt }];
    } catch {
      return [];
    }
  });
}
