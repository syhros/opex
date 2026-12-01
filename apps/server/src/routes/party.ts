/** Watch together: open a room for a title, join it by code, and keep everyone in step. */
import { partyControlSchema, partyCreateSchema, partyReportSchema, partySettingsSchema } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/auth';
import type { Ctx } from '../context';

const codeParams = z.object({ code: z.string().regex(/^[A-Za-z0-9]{4,12}$/) });

export async function partyRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post('/party', async (req) => {
    const user = requireUser(req);
    return ctx.party.create(user, partyCreateSchema.parse(req.body).itemId);
  });

  app.get('/party/:code', async (req) => {
    const user = requireUser(req);
    return ctx.party.get(user, codeParams.parse(req.params).code);
  });

  app.post('/party/:code/join', async (req) => {
    const user = requireUser(req);
    return ctx.party.join(user, codeParams.parse(req.params).code);
  });

  app.post('/party/:code/leave', async (req) => {
    const user = requireUser(req);
    ctx.party.leave(user.id, codeParams.parse(req.params).code);
    return { ok: true };
  });

  app.post('/party/:code/control', async (req) => {
    const user = requireUser(req);
    const b = partyControlSchema.parse(req.body);
    return ctx.party.control(user, codeParams.parse(req.params).code, b.action, b.positionS);
  });

  app.post('/party/:code/report', async (req) => {
    const user = requireUser(req);
    const b = partyReportSchema.parse(req.body);
    return ctx.party.report(user, codeParams.parse(req.params).code, b.positionS, b.buffering);
  });

  app.put('/party/:code/settings', async (req) => {
    const user = requireUser(req);
    return ctx.party.settings(user, codeParams.parse(req.params).code, partySettingsSchema.parse(req.body).waitForAll);
  });
}
