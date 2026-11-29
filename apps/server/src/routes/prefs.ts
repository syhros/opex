import { prefsPatchSchema, seriesSubtitleSchema } from '@opex/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { items } from '../db/schema';
import { getPrefs, getSeriesSubtitles, setPrefs, setSeriesSubtitles } from '../services/prefs';

const showParam = z.object({ id: z.coerce.number().int().positive() });

export async function prefsRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/me/prefs', async (req) => getPrefs(ctx, requireUser(req).id));
  app.put('/me/prefs', async (req) => setPrefs(ctx, requireUser(req).id, prefsPatchSchema.parse(req.body)));

  const show = (id: number) => {
    const row = ctx.db.select({ id: items.id }).from(items).where(and(eq(items.id, id), eq(items.kind, 'show'))).get();
    if (!row) throw new HttpError(404, 'not_found', 'Show not found');
    return row.id;
  };

  /** Subtitles for one series: `{ mode, language }`, or null when it follows your default. */
  app.get('/shows/:id/subtitles', async (req) => {
    const user = requireUser(req);
    return { subtitles: getSeriesSubtitles(ctx, user.id, show(showParam.parse(req.params).id)) };
  });

  app.put('/shows/:id/subtitles', async (req) => {
    const user = requireUser(req);
    const id = show(showParam.parse(req.params).id);
    const pref = seriesSubtitleSchema.parse(req.body);
    setSeriesSubtitles(ctx, user.id, id, pref);
    return { subtitles: pref };
  });

  app.delete('/shows/:id/subtitles', async (req) => {
    const user = requireUser(req);
    setSeriesSubtitles(ctx, user.id, show(showParam.parse(req.params).id), null);
    return { subtitles: null };
  });
}
