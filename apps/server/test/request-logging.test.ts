import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers';

describe('request logging', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv({ logLevel: 'debug' });
  });
  afterAll(() => env.close());

  it("leaves out Fastify's own per-request lines (opex logs one compact line itself)", async () => {
    await env.app.inject({ method: 'GET', url: '/api/health' });
    await env.app.inject({ method: 'GET', url: '/api/libraries', headers: { cookie: env.cookie } });
    const msgs = env.ctx.logRing.list({ limit: 2000 }).map((e) => String((e as { msg?: unknown }).msg ?? ''));
    expect(msgs.some((m) => m === 'incoming request' || m === 'request completed')).toBe(false);
    expect(msgs).toContain('request');
  });
});
