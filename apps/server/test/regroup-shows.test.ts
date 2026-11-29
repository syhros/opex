import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, userItemState } from '../src/db/schema';
import { scanLibrary } from '../src/library/scanner';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let root: string;
let libId: number;

function touch(rel: string) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(1024));
}

const shows = () =>
  env.ctx.db.select().from(items).where(and(eq(items.libraryId, libId), eq(items.kind, 'show'))).all().map((s) => s.title).sort();

beforeAll(async () => {
  env = await createTestEnv();
  root = path.join(env.dir, 'tv');
  libId = env.ctx.db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [root] }).returning().get().id;
});
afterAll(async () => {
  await env?.close();
});

describe('season and release folders', () => {
  it('scans them into the one show', async () => {
    touch('Harbour Lights/Season 1/Harbour Lights S01E01.mkv');
    touch('Harbour Lights S02/Harbour.Lights.S02E01.1080p.WEB.h264-GRP.mkv');
    touch('Harbour.Lights.S02E02.2160p.web.h265-grp/harbour.lights.s02e02.2160p.web.h265-grp.mkv');
    await scanLibrary(env.ctx, libId, 'full');
    expect(shows()).toEqual(['Harbour Lights']);
  });

  it('folds a show an older version made from a season folder into the real one, keeping watch state', async () => {
    const db = env.ctx.db;
    const real = db.select().from(items).where(and(eq(items.libraryId, libId), eq(items.title, 'Harbour Lights'))).get()!;
    // What an older parser left behind: a show named after the folder, with its own season and episode.
    const stray = db
      .insert(items)
      .values({ libraryId: libId, kind: 'show', title: 'Harbour Lights S03', sortTitle: 'Harbour Lights S03', folderKey: 'show:harbour lights s03', hints: { title: 'Harbour Lights S03' }, matchState: 'unmatched' })
      .returning()
      .get();
    const season = db
      .insert(items)
      .values({ libraryId: libId, kind: 'season', parentId: stray.id, showId: stray.id, seasonNumber: 3, title: 'Season 3', sortTitle: 'Season 3', matchState: 'pending' })
      .returning()
      .get();
    const ep = db
      .insert(items)
      .values({ libraryId: libId, kind: 'episode', parentId: season.id, showId: stray.id, seasonNumber: 3, episodeNumber: 1, title: 'Episode 1', sortTitle: 'Episode 1', matchState: 'pending' })
      .returning()
      .get();
    db.insert(userItemState).values({ userId: env.adminId, itemId: ep.id, watched: true, positionS: 0 }).run();

    await scanLibrary(env.ctx, libId, 'incremental');

    expect(shows()).toEqual(['Harbour Lights']);
    const moved = db.select().from(items).where(eq(items.id, ep.id)).get()!;
    expect(moved.showId).toBe(real.id);
    expect(db.select().from(userItemState).where(eq(userItemState.itemId, ep.id)).get()?.watched).toBe(true);
  });

  it('renames a lone season-folder show so it can match on its own', async () => {
    const db = env.ctx.db;
    db.insert(items)
      .values({ libraryId: libId, kind: 'show', title: 'Copper Coast S01', sortTitle: 'Copper Coast S01', folderKey: 'show:copper coast s01', hints: { title: 'Copper Coast S01' }, matchState: 'unmatched' })
      .run();
    await scanLibrary(env.ctx, libId, 'incremental');
    const row = db.select().from(items).where(eq(items.folderKey, 'show:copper coast')).get();
    expect(row?.title).toBe('Copper Coast');
    expect(row?.matchState).toBe('pending');
  });
});
