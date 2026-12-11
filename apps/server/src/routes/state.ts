import { progressSchema, watchedSchema, type ItemSummary } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { recordPlaylistProgress } from '../services/playlists';
import { getContinueWatching, getUpNext, hideFromContinue, recordProgress, setWatched } from '../services/watch';
import { viewerOf } from '../access/viewer';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const itemIdParams = z.object({ itemId: z.coerce.number().int().positive() });

export async function stateRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** Items outside the user's libraries don't exist as far as they are concerned. */
  const mustAccess = (userId: number, itemId: number) => {
    if (!viewerOf(ctx, userId).canSee({ item: itemId })) throw new HttpError(404, 'not_found', 'Item not found');
  };

  /** → ProgressResult (UserItemState + itemId + becameWatched). */
  app.post('/progress', async (req) => {
    const user = requireUser(req);
    const input = progressSchema.parse(req.body);
    mustAccess(user.id, input.itemId);
    if (input.playlistId) {
      // Played from a playlist: the playlist keeps its own place. Finishing it still counts
      // in the title's history (watched), without leaving it in Continue Watching midway.
      const r = recordPlaylistProgress(ctx, user.id, { ...input, playlistId: input.playlistId });
      if (r.reached) setWatched(ctx, user.id, input.itemId, true);
      return {
        itemId: input.itemId,
        positionS: r.positionS,
        durationS: r.durationS,
        progress: r.durationS > 0 ? Math.min(1, r.positionS / r.durationS) : 0,
        watched: r.watched,
        lastPlayedAt: new Date().toISOString(),
        becameWatched: r.reached,
      };
    }
    return recordProgress(ctx, user.id, input);
  });

  /** → { itemIds, watched } (itemIds: the item plus every episode it covers). */
  app.post('/items/:id/watched', async (req) => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    const { watched } = watchedSchema.parse(req.body);
    mustAccess(user.id, id);
    return setWatched(ctx, user.id, id, watched);
  });

  app.get('/continue', async (req): Promise<ItemSummary[]> => getContinueWatching(ctx, requireUser(req).id));

  app.delete('/continue/:itemId', async (req) => {
    const user = requireUser(req);
    const { itemId } = itemIdParams.parse(req.params);
    hideFromContinue(ctx, user.id, itemId);
    return { ok: true };
  });

  app.get('/items/:id/next', async (req): Promise<ItemSummary | null> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    mustAccess(user.id, id);
    return getUpNext(ctx, user.id, id);
  });
}
