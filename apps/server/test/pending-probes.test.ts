import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, mediaFiles } from '../src/db/schema';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.close();
});

describe('files left waiting to be read', () => {
  it('are queued at start, not left for the nightly scan (they can’t be played until read)', () => {
    const db = env.ctx.db;
    const lib = db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const film = db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Waiting', sortTitle: 'Waiting', matchState: 'matched' }).returning().get();
    const add = (name: string, probeState: 'pending' | 'done', missingSince: string | null = null) =>
      db.insert(mediaFiles).values({ libraryId: lib.id, itemId: film.id, path: `${env.dir}/${name}`, size: 1, mtime: 1, probeState, missingSince }).returning().get().id;
    const pending = add('a.mkv', 'pending');
    add('b.mkv', 'done');
    add('gone.mkv', 'pending', '2026-12-01T00:00:00.000Z');
    expect(env.ctx.library.queuePendingProbes()).toBe(1);
    const queued = env.ctx.db.$client.prepare(`SELECT payload FROM jobs WHERE type = 'probe'`).all() as { payload: string }[];
    expect(queued.map((j) => JSON.parse(j.payload).fileId)).toEqual([pending]);
    // Asking twice doesn't queue it twice.
    env.ctx.library.queuePendingProbes();
    expect(env.ctx.db.$client.prepare(`SELECT count(*) n FROM jobs WHERE type = 'probe' AND status = 'queued'`).get()).toEqual({ n: 1 });
  });
});
