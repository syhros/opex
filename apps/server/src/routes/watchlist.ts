import { watchlistQuerySchema, type WatchlistEntry } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireViewer } from '../access/viewer';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { addRemoteToWatchlist, removeRemoteFromWatchlist } from '../services/remoteWatchlist';
import { addToWatchlist, getWatchlist, removeFromWatchlist } from '../services/watchlist';

const params = z.object({ itemId: z.coerce.number().int().positive() });
const remoteParams = z.object({ serverId: z.coerce.number().int().positive(), itemId: z.coerce.number().int().positive() });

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
    // Only what this user may see (their libraries and age limit), like every item route.
    if (!requireViewer(ctx, req).canSee({ item: itemId })) throw new HttpError(404, 'not_found', 'Item not found');
    addToWatchlist(ctx, user.id, itemId);
    return { itemId, inWatchlist: true };
  });

  /** A friend's title (joined libraries or their pages): kept on this server. → { item } */
  app.put('/watchlist/remote/:serverId/:itemId', async (req) => {
    const user = requireUser(req);
    const { serverId, itemId } = remoteParams.parse(req.params);
    return { item: await addRemoteToWatchlist(ctx, user, serverId, itemId), inWatchlist: true };
  });

  app.delete('/watchlist/remote/:serverId/:itemId', async (req) => {
    const user = requireUser(req);
    const { serverId, itemId } = remoteParams.parse(req.params);
    removeRemoteFromWatchlist(ctx, user.id, serverId, itemId);
    return { serverId, itemId, inWatchlist: false };
  });

  /** → { itemId, inWatchlist: false } */
  app.delete('/watchlist/:itemId', async (req) => {
    const user = requireUser(req);
    const { itemId } = params.parse(req.params);
    removeFromWatchlist(ctx, user.id, itemId);
    return { itemId, inWatchlist: false };
  });
}
