import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries } from '../src/db/schema';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;

beforeAll(async () => {
  env = await createTestEnv();
  const lib = env.ctx.db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
  for (const title of ['Odd One', 'Odd Two']) {
    env.ctx.db.insert(items).values({ libraryId: lib.id, kind: 'movie', title, sortTitle: title, matchState: 'unmatched' }).run();
  }
});
afterAll(async () => {
  await env?.close();
});

const list = async () => (await env.app.inject({ method: 'GET', url: '/api/admin/attention', headers: { cookie: env.cookie } })).json() as { item: { title: string; id: number }; reason: string; path: string | null }[];

describe('Needs attention: clearing', () => {
  it('clears one issue, then all, and can bring them back', async () => {
    const first = await list();
    expect(first.map((a) => a.item.title).sort()).toEqual(['Odd One', 'Odd Two']);

    const one = first.find((a) => a.item.title === 'Odd One')!;
    const key = `${one.reason}:${one.item.id}:${one.path ?? ''}`;
    await env.app.inject({ method: 'POST', url: '/api/admin/attention/dismiss', headers: { cookie: env.cookie }, payload: { keys: [key] } });
    expect((await list()).map((a) => a.item.title)).toEqual(['Odd Two']);

    await env.app.inject({ method: 'POST', url: '/api/admin/attention/dismiss', headers: { cookie: env.cookie }, payload: {} });
    expect(await list()).toEqual([]);
    const count = (await env.app.inject({ method: 'GET', url: '/api/admin/attention/dismissed', headers: { cookie: env.cookie } })).json() as { count: number };
    expect(count.count).toBe(2);

    await env.app.inject({ method: 'DELETE', url: '/api/admin/attention/dismissed', headers: { cookie: env.cookie } });
    expect(await list()).toHaveLength(2);
  });
});

describe('Needs attention: refresh', () => {
  it('queues a quick scan of every library and keeps ignored issues hidden', async () => {
    const first = await list();
    const one = first.find((a) => a.item.title === 'Odd One')!;
    await env.app.inject({ method: 'POST', url: '/api/admin/attention/dismiss', headers: { cookie: env.cookie }, payload: { keys: [`${one.reason}:${one.item.id}:${one.path ?? ''}`] } });

    const res = await env.app.inject({ method: 'POST', url: '/api/admin/attention/refresh', headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    const scans = res.json() as { libraryId: number; state: string; mode: string }[];
    expect(scans).toHaveLength(1);
    expect(scans[0]!.state).not.toBe('idle');
    expect(scans[0]!.mode).toBe('incremental');
    expect((await list()).map((a) => a.item.title)).toEqual(['Odd Two']);

    await env.app.inject({ method: 'DELETE', url: '/api/admin/attention/dismissed', headers: { cookie: env.cookie } });
  });
});
