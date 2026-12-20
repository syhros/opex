import fs from 'node:fs';
import path from 'node:path';
import type { PlaylistDetail, PlaylistQueue, PlaylistSummary, ServerEvent } from '@opex/shared';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { images, mediaFiles, users } from '../src/db/schema';
import { addUser, call, seedBrowseLibrary, type SeededLibrary } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let s: SeededLibrary;

beforeEach(async () => {
  env = await createTestEnv();
  s = seedBrowseLibrary(env.ctx);
});
afterEach(async () => {
  await env.close();
});

const create = async (name = 'Mixed', cookie?: string) =>
  (await call<PlaylistDetail>(env, 'POST', '/api/playlists', { name, description: 'A bit of everything' }, cookie)).body;
const add = async (id: number, itemIds: number[], collapsed?: boolean) =>
  call<PlaylistDetail>(env, 'POST', `/api/playlists/${id}/entries`, { itemIds, ...(collapsed !== undefined ? { collapsed } : {}) });
const queue = async (id: number) => (await call<PlaylistQueue>(env, 'GET', `/api/playlists/${id}/queue`)).body;

async function mixed(): Promise<PlaylistDetail> {
  const p = await create();
  const r = await add(p.id, [s.movies.inception, s.seasons.bb1, s.episodes.bb201, s.shows.sev, s.movies.up]);
  expect(r.status).toBe(200);
  return r.body;
}

function multipart(field: string, filename: string, contentType: string, data: Buffer) {
  const boundary = '----opexTestBoundary';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

describe('playlists', () => {
  it('creates, renames and deletes, publishing playlist-changed', async () => {
    const events: ServerEvent[] = [];
    const off = env.ctx.events.subscribe(env.adminId, (e) => events.push(e));
    const res = await call<PlaylistDetail>(env, 'POST', '/api/playlists', { name: '  Sunday  ' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Sunday', description: null, itemCount: 0, totalRuntimeS: 0, entries: [], resume: null });
    const patched = await call<PlaylistDetail>(env, 'PATCH', `/api/playlists/${res.body.id}`, { name: 'Sunday night', description: 'Films' });
    expect(patched.body).toMatchObject({ name: 'Sunday night', description: 'Films' });
    expect((await call<PlaylistSummary[]>(env, 'GET', '/api/playlists')).body.map((p) => p.name)).toEqual(['Sunday night']);
    expect((await call(env, 'POST', '/api/playlists', { name: '' })).status).toBe(400);
    expect((await call(env, 'DELETE', `/api/playlists/${res.body.id}`)).status).toBe(200);
    expect((await call(env, 'GET', `/api/playlists/${res.body.id}`)).status).toBe(404);
    off();
    expect(events.filter((e) => e.type === 'playlist-changed')).toHaveLength(3);
  });

  it('adds any mix of items, expands seasons/shows and totals the runtime', async () => {
    const p = await mixed();
    expect(p.entries.map((e) => e.item.id)).toEqual([s.movies.inception, s.seasons.bb1, s.episodes.bb201, s.shows.sev, s.movies.up]);
    expect(p.entries.map((e) => e.position)).toEqual([1, 2, 3, 4, 5]);
    expect(p.entries[1]!.episodes.map((e) => e.id)).toEqual([s.episodes.bb101, s.episodes.bb102, s.episodes.bb103]);
    expect(p.entries[3]!.episodes.map((e) => e.id)).toEqual([s.episodes.sev101, s.episodes.sev102]);
    expect(p.entries[0]!.episodes).toEqual([]);
    expect(p.entries[1]!.runtimeS).toBe(8100);
    expect(p.itemCount).toBe(8);
    const total = 8880 + 3 * 2700 + 2700 + 2 * 2700 + 5760;
    expect(p.totalRuntimeS).toBe(total);
    expect(p.remainingS).toBe(total);
    // Mosaic: first 4 distinct posters (season/episode → the show poster).
    expect(p.cover.mosaic).toHaveLength(4);
    expect(p.cover.mosaic[1]!.id).toBe(s.images.bbPoster);
    expect(new Set(p.cover.mosaic.map((m) => m.id)).size).toBe(4);
    expect(p.cover.custom).toBeNull();

    // Watching titles on their own doesn't move the playlist on…
    await call(env, 'POST', '/api/progress', { itemId: s.movies.inception, positionS: 1000, durationS: 8880, state: 'paused' });
    await call(env, 'POST', `/api/items/${s.episodes.bb101}/watched`, { watched: true });
    expect((await call<PlaylistDetail>(env, 'GET', `/api/playlists/${p.id}`)).body.remainingS).toBe(total);
    // …playing from the playlist, and marking in it, does — and leaves the title's own place alone.
    await call(env, 'POST', '/api/progress', { itemId: s.movies.inception, positionS: 1880, durationS: 8880, state: 'paused', playlistId: p.id });
    const marked = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/watched`, { itemIds: [s.episodes.bb102] });
    expect(marked.status).toBe(400); // `watched` is required
    await call(env, 'POST', `/api/playlists/${p.id}/watched`, { itemIds: [s.episodes.bb102], watched: true });
    const after = (await call<PlaylistDetail>(env, 'GET', `/api/playlists/${p.id}`)).body;
    expect(after.remainingS).toBe(total - 1880 - 2700);
    expect(after.entries[1]!.remainingS).toBe(5400);
    expect(after.watchedCount).toBe(1);
    expect(after.progress[s.movies.inception]).toMatchObject({ positionS: 1880, watched: false });
    expect(after.progress[s.episodes.bb102]).toMatchObject({ watched: true });
    expect(after.next).toMatchObject({ entryId: p.entries[0]!.id, positionS: 1880, started: true });
    expect(after.next!.item.id).toBe(s.movies.inception);
    const own = (await call<{ state: { positionS: number } | null }>(env, 'GET', `/api/items/${s.movies.inception}`)).body;
    expect(own.state?.positionS).toBe(1000);
    // A whole season entry can be marked at once, and unmarked.
    const season = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/watched`, { entryIds: [p.entries[1]!.id], watched: true });
    expect(season.body.entries[1]!.remainingS).toBe(0);
    const unmarked = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/watched`, { entryIds: [p.entries[1]!.id], watched: false });
    expect(unmarked.body.entries[1]!.remainingS).toBe(8100);

    // Collapsed applies to season/show entries only; unknown items are rejected.
    const r = await add(p.id, [s.shows.bb, s.movies.zodiac], true);
    expect(r.body.entries.slice(-2).map((e) => e.collapsed)).toEqual([true, false]);
    expect(r.body.entries.at(-2)!.episodes).toHaveLength(5); // regular seasons only
    expect((await add(p.id, [999999])).status).toBe(400);
  });

  it('splits a season into its episodes in place, so they can be interleaved with other shows', async () => {
    const p = await mixed();
    const season = p.entries[1]!;
    const r = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/entries/${season.id}/split`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.entries.map((e) => e.item.id)).toEqual([
      s.movies.inception,
      s.episodes.bb101,
      s.episodes.bb102,
      s.episodes.bb103,
      s.episodes.bb201,
      s.shows.sev,
      s.movies.up,
    ]);
    expect(r.body.entries.map((e) => e.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(r.body.itemCount).toBe(p.itemCount);
    // Interleave: a Severance episode between two Breaking Bad ones.
    const ids = r.body.entries.map((e) => e.id);
    const sev = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/entries/${r.body.entries[5]!.id}/split`);
    const sev101 = sev.body.entries.find((e) => e.item.id === s.episodes.sev101)!.id;
    const order = [ids[0]!, ids[1]!, sev101, ...sev.body.entries.map((e) => e.id).filter((id) => id !== ids[0] && id !== ids[1] && id !== sev101)];
    const re = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/entries/reorder`, { entryIds: order });
    expect(re.body.entries.slice(0, 3).map((e) => e.item.id)).toEqual([s.movies.inception, s.episodes.bb101, s.episodes.sev101]);
    // Films and episodes can't be split.
    expect((await call(env, 'POST', `/api/playlists/${p.id}/entries/${ids[0]}/split`)).status).toBe(400);
  });

  it('reorders with the full entry set and validates it', async () => {
    const p = await mixed();
    const ids = p.entries.map((e) => e.id);
    expect((await call(env, 'POST', `/api/playlists/${p.id}/entries/reorder`, { entryIds: ids.slice(1) })).status).toBe(400);
    expect((await call(env, 'POST', `/api/playlists/${p.id}/entries/reorder`, { entryIds: [ids[0], ...ids.slice(0, -1)] })).status).toBe(400);
    expect((await call(env, 'POST', `/api/playlists/${p.id}/entries/reorder`, { entryIds: [...ids.slice(1), 999] })).status).toBe(400);
    const r = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/entries/reorder`, { entryIds: [...ids].reverse() });
    expect(r.status).toBe(200);
    expect(r.body.entries.map((e) => e.id)).toEqual([...ids].reverse());
    expect(r.body.entries.map((e) => e.position)).toEqual([1, 2, 3, 4, 5]);
    // Appending after a reorder still goes to the end.
    const a = await add(p.id, [s.movies.zodiac]);
    expect(a.body.entries.at(-1)).toMatchObject({ position: 6 });
    expect(a.body.entries.at(-1)!.item.id).toBe(s.movies.zodiac);
  });

  it('removes several entries and patches collapsed', async () => {
    const p = await mixed();
    const ids = p.entries.map((e) => e.id);
    const r = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/entries/remove`, { entryIds: [ids[0], ids[2], 424242] });
    expect(r.body.entries.map((e) => e.id)).toEqual([ids[1], ids[3], ids[4]]);
    expect(r.body.itemCount).toBe(6);
    const patched = await call<PlaylistDetail>(env, 'PATCH', `/api/playlists/${p.id}/entries/${ids[1]}`, { collapsed: true });
    expect(patched.body.entries[0]!.collapsed).toBe(true);
    expect((await call(env, 'PATCH', `/api/playlists/${p.id}/entries/${ids[0]}`, { collapsed: true })).status).toBe(404);
  });

  it('builds the play queue in order and resumes', async () => {
    const p = await mixed();
    const e = s.episodes;
    let q = await queue(p.id);
    expect(q.items.map((i) => i.item.id)).toEqual([s.movies.inception, e.bb101, e.bb102, e.bb103, e.bb201, e.sev101, e.sev102, s.movies.up]);
    expect(q.items[1]!.entryId).toBe(p.entries[1]!.id);
    expect(q.resumeIndex).toBe(0);
    expect(q.name).toBe('Mixed');

    // Marking titles watched on their own doesn't move the playlist on; marking them in it does.
    await call(env, 'POST', `/api/items/${s.movies.inception}/watched`, { watched: true });
    expect((await queue(p.id)).resumeIndex).toBe(0);
    await call(env, 'POST', `/api/playlists/${p.id}/watched`, { itemIds: [s.movies.inception, e.bb101], watched: true });
    expect((await queue(p.id)).resumeIndex).toBe(2);

    // Resume carries on from the last thing played from the playlist, where it stopped…
    const sevEntry = p.entries[3]!.id;
    await call(env, 'POST', '/api/progress', { itemId: e.sev101, positionS: 600, durationS: 2700, state: 'paused', playlistId: p.id });
    q = await queue(p.id);
    expect(q.items[q.resumeIndex]!.item.id).toBe(e.sev101);
    expect(q.progress[e.sev101]).toMatchObject({ positionS: 600, watched: false });
    let d = (await call<PlaylistDetail>(env, 'GET', `/api/playlists/${p.id}`)).body;
    expect(d.resume).toEqual({ entryId: sevEntry, itemId: e.sev101 });
    expect(d.next).toMatchObject({ positionS: 600, started: true });
    // …and once that's finished, goes to the next unwatched one after it. Finishing it in
    // the playlist also marks the title watched in the library.
    await call(env, 'POST', '/api/progress', { itemId: e.sev101, positionS: 2650, durationS: 2700, state: 'stopped', playlistId: p.id });
    q = await queue(p.id);
    expect(q.items[q.resumeIndex]!.item.id).toBe(e.sev102);
    expect((await call<{ state: { watched: boolean } | null }>(env, 'GET', `/api/items/${e.sev101}`)).body.state?.watched).toBe(true);

    // An explicit resume point wins.
    const bbEntry = p.entries[2]!.id;
    expect((await call(env, 'PUT', `/api/playlists/${p.id}/resume`, { entryId: bbEntry, itemId: e.bb201 })).status).toBe(200);
    q = await queue(p.id);
    expect(q.items[q.resumeIndex]!.item.id).toBe(e.bb201);
    expect((await call(env, 'PUT', `/api/playlists/${p.id}/resume`, { entryId: sevEntry, itemId: e.bb101 })).status).toBe(400);
    expect((await call(env, 'PUT', `/api/playlists/${p.id}/resume`, { entryId: 999, itemId: e.bb101 })).status).toBe(404);

    // Removing the resume entry falls back to the next unwatched item after the last one played.
    await call(env, 'POST', `/api/playlists/${p.id}/entries/remove`, { entryIds: [bbEntry] });
    d = (await call<PlaylistDetail>(env, 'GET', `/api/playlists/${p.id}`)).body;
    expect(d.resume).toEqual({ entryId: sevEntry, itemId: e.sev102 });
    // Nothing to resume once everything is watched.
    const all = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/watched`, { entryIds: d.entries.map((x) => x.id), watched: true });
    expect(all.body.resume).toBeNull();
    expect(all.body.next).toBeNull();
    await call(env, 'POST', `/api/playlists/${p.id}/watched`, { entryIds: d.entries.map((x) => x.id), watched: false });

    // Episodes whose file is missing are skipped.
    env.ctx.db.update(mediaFiles).set({ missingSince: new Date().toISOString() }).where(eq(mediaFiles.itemId, e.bb102)).run();
    q = await queue(p.id);
    expect(q.items.map((i) => i.item.id)).toEqual([s.movies.inception, e.bb101, e.bb103, e.sev101, e.sev102, s.movies.up]);
  });

  it('uploads a custom cover and reverts to the mosaic', async () => {
    const p = await mixed();
    const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#cc3366' } }).png().toBuffer();
    const up = multipart('file', 'cover.png', 'image/png', png);
    const res = await env.app.inject({ method: 'POST', url: `/api/playlists/${p.id}/cover`, headers: { cookie: env.cookie, ...up.headers }, payload: up.payload });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as PlaylistDetail;
    expect(body.cover.custom).toMatchObject({ width: 300, height: 200 });
    expect(body.cover.custom!.blurhash).toMatch(/^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{6,}$/);
    const img = env.ctx.db.select().from(images).where(eq(images.id, body.cover.custom!.id)).get()!;
    expect(img.type).toBe('cover');
    expect(img.localPath!.startsWith(path.join(env.dir, 'covers'))).toBe(true);
    expect(fs.existsSync(img.localPath!)).toBe(true);
    expect((await sharp(img.localPath!).metadata()).format).toBe('jpeg');

    const bad = multipart('file', 'cover.png', 'image/png', Buffer.from('definitely not an image'));
    const badRes = await env.app.inject({ method: 'POST', url: `/api/playlists/${p.id}/cover`, headers: { cookie: env.cookie, ...bad.headers }, payload: bad.payload });
    expect(badRes.statusCode).toBe(400);

    const cleared = await call<PlaylistDetail>(env, 'DELETE', `/api/playlists/${p.id}/cover`);
    expect(cleared.body.cover.custom).toBeNull();
    expect(cleared.body.cover.mosaic).toHaveLength(4);
    expect(fs.existsSync(img.localPath!)).toBe(false);
    expect(env.ctx.db.select().from(images).where(eq(images.id, img.id)).get()).toBeUndefined();
  });

  it('leaves out titles the user may not see, from the list, the totals and the cover', async () => {
    const kid = addUser(env, 'kid');
    const p = (await call<PlaylistDetail>(env, 'POST', '/api/playlists', { name: 'Kid' }, kid.cookie)).body;
    const ok = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/entries`, { itemIds: [s.movies.inception, s.shows.bb] }, kid.cookie);
    expect(ok.status).toBe(200);
    const before = ok.body;
    // Then the admin limits them to films: Breaking Bad is hidden, but stays on the list.
    env.ctx.db.update(users).set({ libraryIds: [s.libs.films] }).where(eq(users.id, kid.id)).run();
    const after = (await call<PlaylistDetail>(env, 'GET', `/api/playlists/${p.id}`, undefined, kid.cookie)).body;
    expect(after.entries.map((e) => e.item.id)).toEqual([s.movies.inception]);
    expect(after.itemCount).toBe(1);
    expect(after.totalRuntimeS).toBeLessThan(before.totalRuntimeS);
    expect(after.cover.mosaic).toHaveLength(1);
    // Hidden titles can't be added, and reordering only needs the entries they can see.
    const add = await call(env, 'POST', `/api/playlists/${p.id}/entries`, { itemIds: [s.shows.sev] }, kid.cookie);
    expect(add.status).toBe(400);
    const re = await call<PlaylistDetail>(env, 'POST', `/api/playlists/${p.id}/entries/reorder`, { entryIds: after.entries.map((e) => e.id) }, kid.cookie);
    expect(re.status).toBe(200);
    // Lifting the limit brings it back, still in its place.
    env.ctx.db.update(users).set({ libraryIds: null }).where(eq(users.id, kid.id)).run();
    const back = (await call<PlaylistDetail>(env, 'GET', `/api/playlists/${p.id}`, undefined, kid.cookie)).body;
    expect(back.entries.map((e) => e.item.id)).toEqual([s.movies.inception, s.shows.bb]);
  });

  it("isolates users: another user's playlists are 404", async () => {
    const p = await mixed();
    const other = addUser(env, 'guest');
    expect((await call<PlaylistSummary[]>(env, 'GET', '/api/playlists', undefined, other.cookie)).body).toEqual([]);
    const id = p.id;
    const entry = p.entries[0]!.id;
    const attempts: [Parameters<typeof call>[1], string, unknown?][] = [
      ['GET', `/api/playlists/${id}`],
      ['PATCH', `/api/playlists/${id}`, { name: 'Mine now' }],
      ['DELETE', `/api/playlists/${id}`],
      ['POST', `/api/playlists/${id}/entries`, { itemIds: [s.movies.up] }],
      ['POST', `/api/playlists/${id}/entries/reorder`, { entryIds: p.entries.map((e) => e.id) }],
      ['POST', `/api/playlists/${id}/entries/remove`, { entryIds: [entry] }],
      ['PATCH', `/api/playlists/${id}/entries/${entry}`, { collapsed: true }],
      ['GET', `/api/playlists/${id}/queue`],
      ['PUT', `/api/playlists/${id}/resume`, { entryId: entry, itemId: s.movies.inception }],
      ['DELETE', `/api/playlists/${id}/cover`],
    ];
    for (const [method, url, body] of attempts) {
      expect((await call(env, method, url, body, other.cookie)).status, `${method} ${url}`).toBe(404);
    }
    const up = multipart('file', 'c.png', 'image/png', await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).png().toBuffer());
    const res = await env.app.inject({ method: 'POST', url: `/api/playlists/${id}/cover`, headers: { cookie: other.cookie, ...up.headers }, payload: up.payload });
    expect(res.statusCode).toBe(404);
    // Untouched for the owner.
    const mine = (await call<PlaylistDetail>(env, 'GET', `/api/playlists/${id}`)).body;
    expect(mine.name).toBe('Mixed');
    expect(mine.entries).toHaveLength(5);
  });
});
