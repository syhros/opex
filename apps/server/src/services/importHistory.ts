/**
 * Import watch state from another server (e.g. Plex): match by TMDB/IMDb id, then title and
 * year; episodes by their show and season/episode number. Never overwrites a newer play in
 * opex, never un-watches anything.
 */
import type { HistoryEntry, HistoryImportResult } from '@opex/shared';
import type { Ctx } from '../context';
import { normalizeTitleKey } from '../library/parser';

interface Top {
  id: number;
  kind: string;
  title: string;
  year: number | null;
  tmdb_id: number | null;
  imdb_id: string | null;
}

/** `unmatchedOut`, when given, collects the entries no title matched (to try again later). */
export function importWatchHistory(
  ctx: Pick<Ctx, 'db'>,
  userId: number,
  entries: HistoryEntry[],
  dryRun = false,
  unmatchedOut?: HistoryEntry[],
): HistoryImportResult {
  const sqlite = ctx.db.$client;
  const tops = sqlite.prepare(`SELECT id, kind, title, year, tmdb_id, imdb_id FROM items WHERE kind IN ('movie', 'show')`).all() as Top[];
  const index = (kind: string) => {
    const byTmdb = new Map<number, number>();
    const byImdb = new Map<string, number>();
    const byTitle = new Map<string, number>();
    for (const t of tops.filter((x) => x.kind === kind)) {
      if (t.tmdb_id && !byTmdb.has(t.tmdb_id)) byTmdb.set(t.tmdb_id, t.id);
      if (t.imdb_id && !byImdb.has(t.imdb_id)) byImdb.set(t.imdb_id, t.id);
      const key = normalizeTitleKey(t.title);
      if (!byTitle.has(`${key}|${t.year ?? ''}`)) byTitle.set(`${key}|${t.year ?? ''}`, t.id);
      if (!byTitle.has(key)) byTitle.set(key, t.id);
    }
    return (tmdb: number | null | undefined, imdb: string | null | undefined, title: string, year: number | null | undefined) =>
      (tmdb ? byTmdb.get(tmdb) : undefined) ??
      (imdb ? byImdb.get(imdb) : undefined) ??
      byTitle.get(`${normalizeTitleKey(title)}|${year ?? ''}`) ??
      (year ? undefined : byTitle.get(normalizeTitleKey(title)));
  };
  const movie = index('movie');
  const show = index('show');
  const episodeOf = sqlite.prepare(
    `SELECT id FROM items WHERE kind = 'episode' AND show_id = ? AND season_number = ?
       AND (episode_number = ? OR (episode_end IS NOT NULL AND episode_number <= ? AND episode_end >= ?))
     ORDER BY id LIMIT 1`,
  );
  const stateOf = sqlite.prepare(`SELECT watched, last_played_at AS lastPlayedAt, play_count AS playCount FROM user_item_state WHERE user_id = ? AND item_id = ?`);
  const upsert = sqlite.prepare(
    `INSERT INTO user_item_state (user_id, item_id, position_s, duration_s, watched, watched_at, play_count, last_played_at, hidden_from_continue, updated_at)
     VALUES (@userId, @itemId, @positionS, @durationS, @watched, @watchedAt, @playCount, @lastPlayedAt, 0, @now)
     ON CONFLICT(user_id, item_id) DO UPDATE SET position_s = excluded.position_s, duration_s = excluded.duration_s,
       watched = MAX(watched, excluded.watched), watched_at = COALESCE(excluded.watched_at, watched_at),
       play_count = MAX(play_count, excluded.play_count), last_played_at = excluded.last_played_at, updated_at = excluded.updated_at`,
  );
  const fileDuration = sqlite.prepare(`SELECT MAX(duration) AS d FROM media_files WHERE item_id = ?`);

  const res: HistoryImportResult = { matched: 0, applied: 0, keptNewer: 0, unmatched: [] };
  const now = new Date().toISOString();
  const run = sqlite.transaction(() => {
    for (const e of entries) {
      let itemId: number | undefined;
      if (e.kind === 'movie') {
        itemId = movie(e.tmdbId, e.imdbId, e.title, e.year);
      } else {
        const showId = show(e.showTmdbId, e.showImdbId, e.showTitle, e.showYear);
        if (showId) itemId = (episodeOf.get(showId, e.season, e.episode, e.episode, e.episode) as { id: number } | undefined)?.id;
      }
      if (!itemId) {
        unmatchedOut?.push(e);
        if (res.unmatched.length < 200) res.unmatched.push(e.kind === 'movie' ? `${e.title}${e.year ? ` (${e.year})` : ''}` : `${e.showTitle} S${e.season}E${e.episode}`);
        continue;
      }
      res.matched++;
      const cur = stateOf.get(userId, itemId) as { watched: number; lastPlayedAt: string | null; playCount: number } | undefined;
      const when = e.lastViewedAt ?? null;
      if (cur?.lastPlayedAt && (!when || cur.lastPlayedAt >= when)) {
        res.keptNewer++;
        continue;
      }
      if (!e.watched && e.positionS <= 0) continue;
      const durationS = e.durationS || (fileDuration.get(itemId) as { d: number | null } | undefined)?.d || 0;
      if (!dryRun) {
        upsert.run({
          userId,
          itemId,
          positionS: e.watched ? 0 : e.positionS,
          durationS,
          watched: e.watched ? 1 : 0,
          watchedAt: e.watched ? (when ?? now) : null,
          playCount: e.watched ? Math.max(1, cur?.playCount ?? 0) : (cur?.playCount ?? 0),
          lastPlayedAt: when ?? now,
          now,
        });
      }
      res.applied++;
    }
  });
  run();
  return res;
}
