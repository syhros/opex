import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { items, libraries, mediaFiles } from '../src/db/schema';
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

const list = async () => (await env.app.inject({ method: 'GET', url: '/api/admin/attention', headers: { cookie: env.cookie } })).json() as { item: { title: string; id: number }; reason: string; path: string | null; detail: string | null }[];

describe('Needs attention: clearing', () => {
  it('clears one issue, then all, and can bring them back', async () => {
    const first = await list();
    expect(first.map((a) => a.item?.title).sort()).toEqual(['Odd One', 'Odd Two']);

    const one = first.find((a) => a.item.title === 'Odd One')!;
    const key = `${one.reason}:${one.item.id}:${one.path ?? ''}`;
    await env.app.inject({ method: 'POST', url: '/api/admin/attention/dismiss', headers: { cookie: env.cookie }, payload: { keys: [key] } });
    expect((await list()).map((a) => a.item?.title)).toEqual(['Odd Two']);

    await env.app.inject({ method: 'POST', url: '/api/admin/attention/dismiss', headers: { cookie: env.cookie }, payload: {} });
    expect(await list()).toEqual([]);
    const count = (await env.app.inject({ method: 'GET', url: '/api/admin/attention/dismissed', headers: { cookie: env.cookie } })).json() as { count: number };
    expect(count.count).toBe(2);

    await env.app.inject({ method: 'DELETE', url: '/api/admin/attention/dismissed', headers: { cookie: env.cookie } });
    expect(await list()).toHaveLength(2);
  });

  it('lists ignored issues on their own, and puts one back without the others', async () => {
    const keys = (await list()).map((a) => `${a.reason}:${a.item.id}:${a.path ?? ''}`);
    await env.app.inject({ method: 'POST', url: '/api/admin/attention/dismiss', headers: { cookie: env.cookie }, payload: {} });
    const ignored = async () =>
      ((await env.app.inject({ method: 'GET', url: '/api/admin/attention?ignored=1', headers: { cookie: env.cookie } })).json() as { item: { title: string } }[]).map(
        (a) => a.item.title,
      );
    expect((await ignored()).sort()).toEqual(['Odd One', 'Odd Two']);

    const back = await env.app.inject({ method: 'POST', url: '/api/admin/attention/restore', headers: { cookie: env.cookie }, payload: { keys: [keys[0]] } });
    expect(back.json()).toEqual({ ignored: 1 });
    expect(await list()).toHaveLength(1);
    expect(await ignored()).toHaveLength(1);

    await env.app.inject({ method: 'POST', url: '/api/admin/attention/restore', headers: { cookie: env.cookie }, payload: {} });
    expect(await list()).toHaveLength(2);
    expect(await ignored()).toEqual([]);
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
    expect((await list()).map((a) => a.item?.title)).toEqual(['Odd Two']);

    await env.app.inject({ method: 'DELETE', url: '/api/admin/attention/dismissed', headers: { cookie: env.cookie } });
  });
});

describe('Needs attention: files the scan could not name', () => {
  it('lists unparsed files with a naming hint, without an item', async () => {
    const lib = env.ctx.db.select().from(libraries).get()!;
    env.ctx.settings.setValue(`scan_unparsed_${lib.id}`, [{ path: `${env.dir}/Show/Episode seven.mkv`, reason: 'no season/episode marker' }]);
    const rows = (await env.app.inject({ method: 'GET', url: '/api/admin/attention', headers: { cookie: env.cookie } })).json() as {
      item: unknown;
      reason: string;
      path: string | null;
      detail: string | null;
    }[];
    const row = rows.find((r) => r.reason === 'unparsed')!;
    expect(row.item).toBeNull();
    expect(row.path).toContain('Episode seven.mkv');
    expect(row.detail).toContain("Film Title (2019)");
    env.ctx.settings.setValue(`scan_unparsed_${lib.id}`, []);
  });

  it('answers 404 when asked to re-read a file that does not exist', async () => {
    const res = await env.app.inject({ method: 'POST', url: '/api/admin/attention/reprobe/999999', headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(404);
  });
});

describe('Needs attention: ffprobe not starting', () => {
  it('shows one row for every file instead of one per file', async () => {
    const lib = env.ctx.db.select().from(libraries).get()!;
    const films = env.ctx.db.select().from(items).all().filter((i) => i.kind === 'movie');
    const ids = films.map(
      (f, n) =>
        env.ctx.db
          .insert(mediaFiles)
          .values({ libraryId: lib.id, itemId: f.id, path: `${env.dir}/f${n}.mkv`, size: 1, mtime: 1, probeState: 'failed', probeError: 'ffprobe failed to start: spawn ffprobe ENOENT' })
          .returning()
          .get().id,
    );
    const rows = (await list()).filter((a) => a.reason === 'probe_failed');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.item).toBeNull();
    expect(rows[0]!.detail).toMatch(/2 files couldn’t be read.*couldn’t run ffprobe/);
    for (const id of ids) env.ctx.db.delete(mediaFiles).where(eq(mediaFiles.id, id)).run();
  });
});

describe('Needs attention: a file cut short', () => {
  it('flags a file far too small for its running time, and leaves a normal one alone', async () => {
    const lib = env.ctx.db.select().from(libraries).get()!;
    const film = env.ctx.db.select().from(items).all().find((i) => i.kind === 'movie')!;
    const cut = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, itemId: film.id, path: `${env.dir}/cut.mkv`, size: 3_502_864, mtime: 1, probeState: 'done', duration: 3230 }).returning().get().id;
    const whole = env.ctx.db.insert(mediaFiles).values({ libraryId: lib.id, itemId: film.id, path: `${env.dir}/whole.mkv`, size: 400_000_000, mtime: 1, probeState: 'done', duration: 2780 }).returning().get().id;
    const rows = (await list()).filter((a) => a.reason === 'probe_failed');
    expect(rows.map((r) => r.path)).toEqual([`${env.dir}/cut.mkv`]);
    expect(rows[0]!.detail).toMatch(/incomplete: 3\.5 MB for 54 minutes/);
    for (const id of [cut, whole]) env.ctx.db.delete(mediaFiles).where(eq(mediaFiles.id, id)).run();
  });
});

describe('unmatchedDetail', () => {
  it('names a {tmdb-…} folder tag that TMDB does not know', async () => {
    const { unmatchedDetail } = await import('../src/routes/metadata');
    expect(unmatchedDetail({ title: 'Flight 462', year: 2015, kind: 'show', hints: { tmdbId: 250854 } })).toMatch(/folder says \{tmdb-250854\}, but TMDB has no show with that id \(a film’s id/);
    expect(unmatchedDetail({ title: 'Plain', year: null, kind: 'movie', hints: {} })).toBe('No confident TMDB match for "Plain"');
  });
});

describe('explainProbeError', () => {
  it('turns ffprobe errors into plain words', async () => {
    const { explainProbeError } = await import('../src/routes/metadata');
    expect(explainProbeError('moov atom not found')).toMatch(/incomplete/i);
    expect(explainProbeError('Permission denied')).toMatch(/permission/i);
    expect(explainProbeError(null)).toBeTruthy();
    expect(explainProbeError('the file starts with empty data (0x00 at pos 0)')).toMatch(/hasn’t finished/);
    // Not the file's fault: ffprobe itself couldn't run.
    expect(explainProbeError('ffprobe failed to start: spawn ffprobe ENOENT')).toMatch(/couldn’t run ffprobe/);
  });
});
