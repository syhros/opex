/**
 * Item summaries for admin views (attention list, match results). Uses the
 * shared DTO loader and falls back to a minimal card for anything it omits.
 */
import type { ItemSummary, Library } from '@opex/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { items, libraries, type Item, type Library as LibraryRow } from '../db/schema';
import { loadItemSummaries, NEW_WINDOW_MS } from '../dto/items';

export function basicSummary(row: Item, showTitle: string | null = null): ItemSummary {
  const added = new Date(row.addedAt);
  return {
    id: row.id,
    kind: row.kind,
    libraryId: row.libraryId,
    title: row.title,
    year: row.year,
    sortTitle: row.sortTitle,
    poster: null,
    backdrop: null,
    still: null,
    logo: null,
    runtimeMin: row.runtimeMin,
    rating: row.rating,
    certification: row.certification,
    genres: row.genres ?? [],
    overview: row.overview,
    addedAt: row.addedAt,
    isNew: Date.now() - added.getTime() <= NEW_WINDOW_MS,
    inWatchlist: false,
    state: null,
    unwatchedCount: null,
    episodeCount: null,
    showId: row.showId,
    showTitle,
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    episodeEnd: row.episodeEnd,
    airDate: row.kind === 'episode' ? row.releaseDate : null,
    resolution: null,
    hdr: null,
  };
}

export function summariesFor(ctx: Ctx, userId: number, ids: number[]): Map<number, ItemSummary> {
  const unique = [...new Set(ids)];
  let map: Map<number, ItemSummary>;
  try {
    map = loadItemSummaries(ctx, userId, unique);
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message }, 'loadItemSummaries failed; using basic summaries');
    map = new Map();
  }
  const missing = unique.filter((id) => !map.has(id));
  if (missing.length) {
    const rows = ctx.db.select().from(items).where(inArray(items.id, missing)).all();
    const showIds = [...new Set(rows.map((r) => r.showId).filter((x): x is number => !!x))];
    const shows = new Map(
      showIds.length ? ctx.db.select({ id: items.id, title: items.title }).from(items).where(inArray(items.id, showIds)).all().map((s) => [s.id, s.title]) : [],
    );
    for (const r of rows) map.set(r.id, basicSummary(r, r.showId ? (shows.get(r.showId) ?? null) : null));
  }
  return map;
}

export function libraryDto(ctx: Ctx, row: LibraryRow): Library {
  const kind = row.type === 'movies' ? 'movie' : 'show';
  const count = ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(items)
    .where(and(eq(items.libraryId, row.id), eq(items.kind, kind)))
    .get();
  const scan = ctx.library.statusFor(row.id);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    paths: row.paths,
    itemCount: count?.n ?? 0,
    lastScannedAt: row.lastScannedAt,
    scan: scan.state === 'idle' && !scan.startedAt ? null : scan,
  };
}

export function listLibraries(ctx: Ctx): Library[] {
  return ctx.db
    .select()
    .from(libraries)
    .orderBy(libraries.id)
    .all()
    .map((l) => libraryDto(ctx, l));
}
