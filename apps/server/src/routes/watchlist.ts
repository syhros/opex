import { watchlistQuerySchema, type WatchlistEntry } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { addToWatchlist, getWatchlist, removeFromWatchlist } from '../services/watchlist';

const params = z.object({ itemId: z.coerce.number().int().positive() });

export async function watchlistRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/watchlist', async (req): Promise<WatchlistEntry[]> => {
    const user = requireUser(req);
    const q = watchlistQuerySchema.parse(req.query);
    return getWatchlist(ctx, user.id, q.filter, q.sort);
  });

  /** → { itemId, inWatchlist: true } */
  app.put('/watchlist/:itemId', async (req) => {
    const user = requireUser(req);
    const { itemId } = params.parse(req.params);
    addToWatchlist(ctx, user.id, itemId);
    return { itemId, inWatchlist: true };
  });

  /** → { itemId, inWatchlist: false } */
  app.delete('/watchlist/:itemId', async (req) => {
    const user = requireUser(req);
    const { itemId } = params.parse(req.params);
    removeFromWatchlist(ctx, user.id, itemId);
    return { itemId, inWatchlist: false };
  });
}
