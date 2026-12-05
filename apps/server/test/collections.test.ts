import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, mediaFiles } from '../src/db/schema';
import { nextFilmId } from '../src/dto/items';
import { createTestEnv, type TestEnv } from './helpers';

describe('next film in a collection', () => {
  let env: TestEnv;
  const id: Record<string, number> = {};

  beforeAll(async () => {
    env = await createTestEnv();
    const db = env.ctx.db;
    const lib = db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const other = db.insert(libraries).values({ name: 'Kids', type: 'movies', paths: [env.dir] }).returning().get();
    const film = (key: string, libraryId: number, collectionId: number | null, releaseDate: string | null, year: number | null, file = true) => {
      const it = db.insert(items).values({ libraryId, kind: 'movie', title: key, sortTitle: key, collectionId, releaseDate, year }).returning().get();
      id[key] = it.id;
      if (file) db.insert(mediaFiles).values({ libraryId, itemId: it.id, path: path.join(env.dir, `${key}.mkv`), size: 1, mtime: 1, probeState: 'done', duration: 6000 }).run();
    };
    // Added out of order on purpose.
    film('third', lib.id, 7, '2006-05-26', 2006);
    film('first', lib.id, 7, '2000-07-14', 2000);
    film('second', lib.id, 7, null, 2003);
    film('fourth-gone', lib.id, 7, '2011-01-01', 2011);
    film('fifth-elsewhere', other.id, 7, '2014-05-23', 2014);
    film('alone', lib.id, 0, '2001-01-01', 2001);
    film('unchecked', lib.id, null, '2001-01-01', 2001);
    db.update(mediaFiles).set({ missingSince: new Date().toISOString() }).where(eq(mediaFiles.itemId, id['fourth-gone']!)).run();
  });
  afterAll(() => env.close());

  it('goes by release date, falling back to the year', () => {
    expect(nextFilmId(env.ctx, id.first!)).toBe(id.second);
    expect(nextFilmId(env.ctx, id.second!)).toBe(id.third);
  });

  it('skips films without a file and films in other libraries', () => {
    expect(nextFilmId(env.ctx, id.third!)).toBeNull();
  });

  it('is null outside a collection', () => {
    expect(nextFilmId(env.ctx, id.alone!)).toBeNull();
    expect(nextFilmId(env.ctx, id.unchecked!)).toBeNull();
  });
});
