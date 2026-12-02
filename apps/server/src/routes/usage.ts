import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { USAGE_RANGE_IDS, type UsageResponse } from '@opex/shared';
import { requireAdmin } from '../auth/auth';
import type { Ctx } from '../context';

/** Settings → Server → Usage: the machine's and opex's CPU, memory, network and GPU over time. */
export async function usageRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/admin/usage', async (req): Promise<UsageResponse> => {
    requireAdmin(req);
    const { range } = z.object({ range: z.enum(USAGE_RANGE_IDS).default('15m') }).parse(req.query);
    return ctx.usage.query(range);
  });
}
