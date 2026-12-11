import type { FastifyRequest } from 'fastify';
import { ratingAllowed } from '@opex/shared';
import { requireUser } from '../auth/auth';
import { availableFileSql, IN_IDS, idsJson, row, rows, type DbCtx } from '../dto/queries';

/**
 * What one user may see. Every route and service asks this module, so a user's limits apply to
 * every kind of thing the same way:
 *
 * - **Libraries**: an admin can restrict a user to some libraries; admins see all.
 * - **Age limit**: an admin can set the oldest rating a user may watch, and whether unrated
 *   titles are hidden. A season's or episode's rating is its show's.
 * - **Files** follow their item, or their library while unmatched.
 * - **Images** are visible when they belong to a visible item, are a cast photo, or are art of
 *   the user's own playlists. Image ids count up, so without this anyone signed in could page
 *   through every poster.
 *
 * Answers about a missing thing are `false`, so routes can answer 404 for both.
 */
export interface Viewer {
  readonly userId: number;
  /** An age limit applies (some titles are hidden by rating). */
  readonly hasAgeLimit: boolean;
  /** May the user see this library, item, file or image? */
  canSee(thing: Thing): boolean;
  /**
   * The ids worth showing in a list: items they can see that also have a file to play (a show
   * or season: an episode with one), or that carry their own watch state.
   */
  visible(ids: Iterable<number>): Set<number>;
  /** One item worth showing (see {@link visible}): a title page answers 404 otherwise. */
  shows(id: number): boolean;
  /** Is a rating within their age limit? For titles not in a library (TMDB). */
  allowsRating(certification: string | null | undefined): boolean;
  /**
   * For list queries over `items` (aliased `alias`): a condition starting with ` AND`, or empty,
   * and its parameters, limiting rows to what the user may see.
   */
  itemsSql(alias: string): { sql: string; args: unknown[] };
}

export type Thing = { library: number } | { item: number } | { file: number } | { image: number };

interface Limits {
  /** null = every library. */
  libraries: number[] | null;
  /** The oldest rating (as an age) they may watch; null = no limit. */
  maxAge: number | null;
  hideUnrated: boolean;
}

function loadLimits(ctx: DbCtx, userId: number): Limits {
  const u = row<{ isAdmin: number; libraryIds: string | null; maxAge: number | null; hideUnrated: number }>(
    ctx,
    'SELECT is_admin AS isAdmin, library_ids AS libraryIds, max_age AS maxAge, hide_unrated AS hideUnrated FROM users WHERE id = ?',
    userId,
  );
  if (!u) return { libraries: [], maxAge: null, hideUnrated: false };
  if (u.isAdmin) return { libraries: null, maxAge: null, hideUnrated: false };
  const aged = u.maxAge !== null;
  return { libraries: parseLibraries(u.libraryIds), maxAge: u.maxAge, hideUnrated: aged && !!u.hideUnrated };
}

/** A library id that no longer exists simply matches nothing. */
function parseLibraries(raw: string | null): number[] | null {
  if (raw === null) return null;
  try {
    const ids = JSON.parse(raw) as unknown;
    return Array.isArray(ids) ? ids.filter((n): n is number => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

function sqlFor(limits: Limits, alias: string): { sql: string; args: unknown[] } {
  let sql = '';
  const args: unknown[] = [];
  if (limits.libraries !== null) {
    sql += ` AND ${alias}.library_id IN ${IN_IDS}`;
    args.push(idsJson(limits.libraries));
  }
  if (limits.maxAge !== null) {
    const cert = `COALESCE(${alias}.certification, (SELECT rp.certification FROM items rp WHERE rp.id = COALESCE(${alias}.show_id, ${alias}.parent_id)))`;
    const unrated = limits.hideUnrated ? '' : ` OR opex_rating_age(${cert}) IS NULL`;
    sql += ` AND (opex_rating_age(${cert}) <= ?${unrated})`;
    args.push(limits.maxAge);
  }
  return { sql, args };
}

const perRequest = new WeakMap<FastifyRequest, Viewer>();

/** The signed-in user's viewer, made once per request (401 when nobody is signed in). */
export function requireViewer(ctx: DbCtx, req: FastifyRequest): Viewer {
  let v = perRequest.get(req);
  if (!v) perRequest.set(req, (v = viewerOf(ctx, requireUser(req).id)));
  return v;
}

/** The viewer for one user. Their limits are read once, so keep it for the request, not longer. */
export function viewerOf(ctx: DbCtx, userId: number): Viewer {
  const limits = loadLimits(ctx, userId);
  const unlimited = limits.libraries === null && limits.maxAge === null;
  const itemsSql = (alias: string) => sqlFor(limits, alias);
  const library = (id: number) => limits.libraries === null || limits.libraries.includes(id);

  const item = (id: number): boolean => {
    const a = itemsSql('i');
    return !!row(ctx, `SELECT 1 FROM items i WHERE i.id = ?${a.sql}`, id, ...a.args);
  };

  const file = (id: number): boolean => {
    const f = row<{ itemId: number | null; libraryId: number }>(ctx, 'SELECT item_id AS itemId, library_id AS libraryId FROM media_files WHERE id = ?', id);
    if (!f) return false;
    return f.itemId !== null ? item(f.itemId) : library(f.libraryId);
  };

  const image = (id: number): boolean => {
    if (unlimited) return true;
    const a = itemsSql('i');
    // The image and user are bound once (as t.img, t.uid); only the two item limits repeat.
    return !!row(
      ctx,
      `WITH t(img, uid) AS (SELECT ?, ?)
       SELECT 1 FROM t WHERE EXISTS (SELECT 1 FROM people WHERE profile_image_id = t.img)
          OR EXISTS (SELECT 1 FROM playlists WHERE user_id = t.uid AND t.img IN (cover_image_id, logo_image_id))
          OR EXISTS (SELECT 1 FROM items i WHERE t.img IN (i.poster_id, i.backdrop_id, i.logo_id, i.still_id)${a.sql})
          OR EXISTS (SELECT 1 FROM item_images ii JOIN items i ON i.id = ii.item_id WHERE ii.image_id = t.img${a.sql})`,
      id,
      userId,
      ...a.args,
      ...a.args,
    );
  };

  return {
    userId,
    hasAgeLimit: limits.maxAge !== null,
    itemsSql,
    allowsRating: (cert) => ratingAllowed(cert, limits.maxAge, limits.hideUnrated),
    canSee(thing) {
      if ('library' in thing) return library(thing.library);
      if ('item' in thing) return item(thing.item);
      if ('file' in thing) return file(thing.file);
      return image(thing.image);
    },
    shows(id) {
      return this.visible([id]).has(id);
    },
    visible(ids) {
      const list = [...new Set(ids)];
      if (!list.length) return new Set();
      const lib = itemsSql('i');
      const r = rows<{ id: number }>(
        ctx,
        `SELECT i.id FROM items i
          WHERE i.id IN ${IN_IDS}${lib.sql} AND (
            (i.kind IN ('movie', 'episode') AND ${availableFileSql('i')})
            OR EXISTS (SELECT 1 FROM user_item_state s WHERE s.item_id = i.id AND s.user_id = ?)
            OR (i.kind = 'show' AND EXISTS (
                  SELECT 1 FROM items e WHERE e.show_id = i.id AND e.kind = 'episode' AND (${availableFileSql('e')}
                    OR EXISTS (SELECT 1 FROM user_item_state s WHERE s.item_id = e.id AND s.user_id = ?))))
            OR (i.kind = 'season' AND EXISTS (
                  SELECT 1 FROM items e WHERE e.kind = 'episode' AND e.show_id = COALESCE(i.show_id, i.parent_id)
                    AND e.season_number IS i.season_number AND (${availableFileSql('e')}
                    OR EXISTS (SELECT 1 FROM user_item_state s WHERE s.item_id = e.id AND s.user_id = ?))))
          )`,
        idsJson(list),
        ...lib.args,
        userId,
        userId,
        userId,
      );
      return new Set(r.map((x) => x.id));
    },
  };
}
