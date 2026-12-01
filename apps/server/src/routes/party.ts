/** Watch together: open a room for a title, join it by code, and keep everyone in step. */
import { partyControlSchema, partyCreateSchema, partyInviteUrl, partyReportSchema, partySettingsSchema, type PartyLink } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/auth';
import type { Ctx } from '../context';

const codeParams = z.object({ code: z.string().regex(/^[A-Za-z0-9]{4,12}$/) });

// Asking Tailscale for its address runs its command line: kept for a minute.
const tailnetCache = new WeakMap<Ctx, { at: number; url: string | null }>();
async function tailnetUrl(ctx: Ctx): Promise<string | null> {
  const hit = tailnetCache.get(ctx);
  if (hit && Date.now() - hit.at < 60_000) return hit.url;
  const st = await ctx.sharing.remoteAccess().catch(() => null);
  const url = st?.on ? st.url : null;
  tailnetCache.set(ctx, { at: Date.now(), url });
  return url;
}

export async function partyRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post('/party', async (req) => {
    const user = requireUser(req);
    return ctx.party.create(user, partyCreateSchema.parse(req.body).itemId);
  });

  app.get('/party/:code', async (req) => {
    const user = requireUser(req);
    return ctx.party.get(user, codeParams.parse(req.params).code);
  });

  /**
   * The room's link for other people, from an address they can reach (Settings → Remote access):
   * never the address this browser happens to use, which may be this computer's own.
   */
  app.get('/party/:code/link', async (req): Promise<PartyLink> => {
    const user = requireUser(req);
    const room = ctx.party.get(user, codeParams.parse(req.params).code);
    return partyInviteUrl(room.code, { publicUrl: ctx.settings.get().publicUrl, tailnetUrl: await tailnetUrl(ctx) });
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
