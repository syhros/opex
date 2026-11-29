import type { RecentSearch, SearchResponse } from '@opex/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { items, people } from '../src/db/schema';
import { rows } from '../src/dto/queries';
import { editDistance, fuzzyScore, normalizeText, rebuildSearchIndex, reindexItems, reindexPeople } from '../src/services/search-index';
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

const search = async (q: string, extra = '') =>
  (await call<SearchResponse>(env, 'GET', `/api/search?q=${encodeURIComponent(q)}${extra}`)).body;

describe('text helpers', () => {
  it('normalises and measures distance', () => {
    expect(normalizeText('  Amélie: Le Fabuleux! ')).toBe('amelie le fabuleux');
    expect(editDistance('braking', 'breaking')).toBe(1);
    expect(editDistance('bda', 'bad')).toBe(1);
    expect(fuzzyScore(['brkng', 'bad'], 'Breaking Bad')).toBeGreaterThan(0.6);
    expect(fuzzyScore(['zzz', 'qqq'], 'Breaking Bad')).toBe(0);
  });
});

describe('GET /search', () => {
  it('groups results with counts', async () => {
    const r = await search('breaking bad');
    expect(r.shows.map((x) => x.id)).toEqual([s.shows.bb]);
    // Episodes carry the show title in `alt`.
    expect(r.counts.episodes).toBe(6);
    expect(r.counts).toMatchObject({ shows: 1, films: 0, people: 0 });
    expect(r.episodes[0]!.showTitle).toBe('Breaking Bad');
  });

  it('is typo tolerant', async () => {
    for (const q of ['braking bad', 'breakng bad', 'braeking bad', 'brkng bad', 'BREAKING  BAD!']) {
      const r = await search(q);
      expect(r.shows.map((x) => x.title), q).toEqual(['Breaking Bad']);
    }
    expect((await search('incepton')).films.map((x) => x.title)).toEqual(['Inception']);
    expect((await search('zodaic')).films.map((x) => x.title)).toEqual(['Zodiac']);
    expect((await search('severence')).shows.map((x) => x.title)).toEqual(['Severance']);
  });

  it('leaves people out of the last-resort scan (titles only)', async () => {
    // "hady" shares no trigram with "Hardy": only the full scan could reach it, and that
    // scan now covers titles, so a no-match query doesn't fuzzy-compare every person.
    const r = await search('hady');
    expect(r.people).toEqual([]);
    expect(r.counts.people).toBe(0);
  });

  it('finds people, original titles, diacritic-free spellings and genres', async () => {
    const r = await search('hardy');
    expect(r.people.map((p) => p.name)).toEqual(['Tom Hardy']);
    expect(r.people[0]!.profile).not.toBeNull();
    // Items featuring the person are found through the people column too.
    expect(r.films.map((f) => f.title).sort()).toEqual(['Inception', 'Mad Max: Fury Road']);
    expect((await search('brian cranston')).people.map((p) => p.name)).toEqual(['Bryan Cranston']);
    expect((await search('amelie')).films.map((f) => f.title)).toEqual(['Amélie']);
    expect((await search('fabuleux destin')).films.map((f) => f.title)).toEqual(['Amélie']);
    expect((await search('animation')).films.map((f) => f.title)).toEqual(['Up']);
  });

  it('ranks title matches first', async () => {
    const r = await search('pilot');
    expect(r.episodes[0]!.id).toBe(s.episodes.bb101);
    const k = await search('the dark knight');
    expect(k.films[0]!.id).toBe(s.movies.darkKnight);
  });

  it('handles 1–2 character queries with a prefix match', async () => {
    expect((await search('up')).films.map((f) => f.title)).toEqual(['Up']);
    const z = await search('z');
    expect(z.films.map((f) => f.title)).toEqual(['Zodiac']);
    expect((await search('19')).films.map((f) => f.title)).toEqual(['1917']);
  });

  it('applies the type filter but keeps every count', async () => {
    const r = await search('bad', '&type=tv');
    expect(r.shows).toHaveLength(1);
    expect(r.episodes).toEqual([]);
    expect(r.counts.episodes).toBe(6);
    const lim = await search('bad', '&type=episodes&limit=2');
    expect(lim.episodes).toHaveLength(2);
    expect(lim.shows).toEqual([]);
  });

  it('hides items whose files are all missing, and returns empty for blank queries', async () => {
    expect((await search('lost reel')).counts.films).toBe(0);
    const blank = await search('   ');
    expect(blank.counts).toEqual({ films: 0, shows: 0, episodes: 0, people: 0 });
    expect((await search('qqqqzzzz')).counts).toEqual({ films: 0, shows: 0, episodes: 0, people: 0 });
  });
});

describe('index maintenance', () => {
  it('reindexes items, show titles into episodes, and people', async () => {
    env.ctx.db.update(items).set({ title: 'Breaking Good' }).where(eq(items.id, s.shows.bb)).run();
    reindexItems(env.ctx, [s.shows.bb]);
    expect((await search('breaking good')).shows.map((x) => x.id)).toEqual([s.shows.bb]);
    expect((await search('breaking good')).counts.episodes).toBe(6);

    env.ctx.db.update(people).set({ name: 'Thomas Hardy' }).where(eq(people.id, s.people.hardy)).run();
    reindexPeople(env.ctx, [s.people.hardy]);
    expect((await search('thomas')).people.map((p) => p.id)).toEqual([s.people.hardy]);

    env.ctx.db.delete(items).where(eq(items.id, s.movies.up)).run();
    reindexItems(env.ctx, [s.movies.up]);
    expect(rows(env.ctx, `SELECT rowid FROM search_fts WHERE rowid = ?`, s.movies.up)).toEqual([]);

    const r = rebuildSearchIndex(env.ctx);
    expect(r.people).toBe(7);
    expect(r.items).toBe(9 + 2 + 8 - 1);
  });
});

describe('recent searches', () => {
  it('keeps the last 10 per user, newest first, and clears', async () => {
    for (let i = 1; i <= 12; i++) {
      await call(env, 'POST', '/api/search/recent', { query: `q${i}` });
      await new Promise((r) => setTimeout(r, 2));
    }
    await call(env, 'POST', '/api/search/recent', { query: 'q5' }); // re-search moves to the top
    const list = (await call<RecentSearch[]>(env, 'GET', '/api/search/recent')).body;
    expect(list.map((x) => x.query)).toEqual(['q5', 'q12', 'q11', 'q10', 'q9', 'q8', 'q7', 'q6', 'q4', 'q3']);
    expect(list[0]!.searchedAt).toBeTruthy();

    const other = addUser(env, 'guest');
    expect((await call<RecentSearch[]>(env, 'GET', '/api/search/recent', undefined, other.cookie)).body).toEqual([]);

    await call(env, 'DELETE', '/api/search/recent?q=q12');
    expect((await call<RecentSearch[]>(env, 'GET', '/api/search/recent')).body.map((x) => x.query)).not.toContain('q12');
    await call(env, 'DELETE', '/api/search/recent');
    expect((await call<RecentSearch[]>(env, 'GET', '/api/search/recent')).body).toEqual([]);
    expect((await call(env, 'POST', '/api/search/recent', { query: '  ' })).status).toBe(400);
  });
});
