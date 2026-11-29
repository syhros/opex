import { recentSearchSchema, searchQuerySchema, type RecentSearch, type SearchResponse } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { nowIso, rows, run } from '../dto/queries';
import { ensureSearchIndex, searchLibrary } from '../services/search-index';

const RECENT_KEEP = 10;

export async function searchRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  try {
    ensureSearchIndex(ctx);
  } catch (err) {
    ctx.log.warn({ err }, 'search index check failed');
  }

  app.get('/search', async (req): Promise<SearchResponse> => {
    const user = requireUser(req);
    const q = searchQuerySchema.parse(req.query);
    return searchLibrary(ctx, user.id, q.q, q.type, q.limit);
  });

  app.get('/search/recent', async (req): Promise<RecentSearch[]> => {
    const user = requireUser(req);
    return rows<RecentSearch>(
      ctx,
      `SELECT query, searched_at AS searchedAt FROM search_history WHERE user_id = ? ORDER BY searched_at DESC LIMIT ?`,
      user.id,
      RECENT_KEEP,
    );
  });

  app.post('/search/recent', async (req): Promise<RecentSearch[]> => {
    const user = requireUser(req);
    const { query } = recentSearchSchema.parse(req.body);
    ctx.db.$client.transaction(() => {
      run(
        ctx,
        `INSERT INTO search_history (user_id, query, searched_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id, query) DO UPDATE SET searched_at = excluded.searched_at`,
        user.id,
        query,
        nowIso(),
      );
      run(
        ctx,
        `DELETE FROM search_history WHERE user_id = ? AND query NOT IN (
           SELECT query FROM search_history WHERE user_id = ? ORDER BY searched_at DESC LIMIT ?)`,
        user.id,
        user.id,
        RECENT_KEEP,
      );
    })();
    return rows<RecentSearch>(
      ctx,
      `SELECT query, searched_at AS searchedAt FROM search_history WHERE user_id = ? ORDER BY searched_at DESC`,
      user.id,
    );
  });

  /** Clears all recent searches, or just one with `?q=` (alias `?query=`). */
  app.delete('/search/recent', async (req) => {
    const user = requireUser(req);
    const parsed = z.object({ q: z.string().max(200).optional(), query: z.string().max(200).optional() }).parse(req.query);
    const query = parsed.q ?? parsed.query;
    if (query) run(ctx, `DELETE FROM search_history WHERE user_id = ? AND query = ?`, user.id, query);
    else run(ctx, `DELETE FROM search_history WHERE user_id = ?`, user.id);
    return { ok: true };
  });
}
