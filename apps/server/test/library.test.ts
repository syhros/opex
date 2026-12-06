import fs from 'node:fs';
import sharp from 'sharp';
import path from 'node:path';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AttentionItem, Library } from '@opex/shared';
import type { Ctx } from '../src/context';
import { images, itemPeople, items, jobs, mediaFiles, mediaStreams, people, userItemState } from '../src/db/schema';
import { LibraryService } from '../src/library/service';
import { startFakeTmdb, type FakeTmdb } from './fake-tmdb';
import { createTestEnv, type TestEnv } from './helpers';

const MOVIE_FILES = [
  'Big Buck Test (2008)/Big Buck Test (2008).mp4',
  'Big Buck Test (2008)/Big Buck Test (2008).en.srt',
  'Big Buck Test (2008)/Big Buck Test (2008).en.sdh.srt',
  'Big Buck Test (2008)/Big Buck Test (2008).fr.ass',
  'Chroma Peak (2021) {tmdb-900002}/Chroma Peak (2021).mkv',
  'Orbit (2022)/Orbit (2022).mkv',
  'Orbit (2022)/Orbit (2022).en.forced.srt',
  'Night Market (2019)/Night.Market.2019.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv',
  'Paper Lanterns (2015)/Paper Lanterns (2015).mp4',
  'The Long Field (2018)/The Long Field (2018).mp4',
  'Saltwater (2020)/Saltwater (2020).mp4',
  'Glass Harbor (2017)/Glass Harbor (2017).mp4',
  'Quiet Engines (2023)/Quiet Engines (2023).mp4',
  'Ember & Ash (2024)/Ember & Ash (2024).mp4',
  'Tidewater (2012) [imdbid-tt0900010]/Tidewater (2012).mp4',
  'Untitled Home Video/clip01.mp4',
];
const TV_FILES = [
  'Signal Lost (2019)/Season 01/Signal Lost - S01E01 - Pilot.mkv',
  'Signal Lost (2019)/Season 01/Signal Lost - S01E01 - Pilot.en.srt',
  'Signal Lost (2019)/Season 01/Signal Lost - S01E02 - The Tower.mkv',
  'Signal Lost (2019)/Season 01/Signal Lost - S01E03-E04 - Two Nights.mkv',
  'Signal Lost (2019)/Season 02/Signal Lost - S02E01 - Return.mkv',
  'Signal Lost (2019)/Season 02/Signal Lost - S02E02 - Static.mkv',
  'Signal Lost (2019)/Season 00/Signal Lost - S00E01 - Behind the Scenes.mkv',
  'Harbour Lights/Season 1/Harbour Lights S01E01.mp4',
  'Harbour Lights/Season 1/Harbour Lights S01E02.mp4',
  'Harbour Lights/Season 1/Harbour Lights S01E03.mp4',
];
const EXPECTED_MOVIES: Record<string, number> = {
  'Big Buck Test': 900001,
  'Chroma Peak': 900002,
  Orbit: 900003,
  'Night Market': 900004,
  'Paper Lanterns': 900005,
  'The Long Field': 900006,
  Saltwater: 900007,
  'Glass Harbor': 900008,
  'Quiet Engines': 900009,
  Tidewater: 900010,
  'Ember & Ash': 900011,
};

const FIXTURES = process.env.FIXTURES_DIR ?? path.resolve(__dirname, '../../../fixtures/media');

function fixturesComplete(): boolean {
  const all = [...MOVIE_FILES.map((f) => path.join(FIXTURES, 'Movies', f)), ...TV_FILES.map((f) => path.join(FIXTURES, 'TV', f))];
  if (!all.every((f) => fs.existsSync(f))) return false;
  // The generator writes *.partial.* while encoding: don't race it.
  const stack = [FIXTURES];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) stack.push(path.join(d, e.name));
      else if (/\.partial\./.test(e.name) || e.name.endsWith('.tmp')) return false;
    }
  }
  return true;
}

function writeTree(root: string): void {
  for (const f of MOVIE_FILES) writeDummy(path.join(root, 'Movies', f));
  for (const f of TV_FILES) writeDummy(path.join(root, 'TV', f));
  // Extras that must be ignored.
  writeDummy(path.join(root, 'Movies', 'Big Buck Test (2008)', 'Big Buck Test (2008)-trailer.mp4'));
  writeDummy(path.join(root, 'Movies', 'Big Buck Test (2008)', 'Featurettes', 'Making Of.mkv'));
  writeDummy(path.join(root, 'Movies', 'Orbit (2022)', 'Orbit.2022.Sample.mkv'));
}
function writeDummy(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, file.endsWith('.srt') ? '1\n00:00:01,000 --> 00:00:02,000\nLine 1\n' : `not a real video: ${path.basename(file)}`);
}

async function waitIdle(ctx: Ctx, timeoutMs = 90_000): Promise<void> {
  const start = Date.now();
  let quiet = 0;
  while (Date.now() - start < timeoutMs) {
    const c = ctx.jobs.counts();
    if (c.queued === 0 && c.running === 0) {
      if (++quiet >= 4) return;
    } else quiet = 0;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`jobs didn't settle: ${JSON.stringify(ctx.jobs.counts())}`);
}

async function setupEnv(tmdb: FakeTmdb, extraRoots: string[] = []): Promise<TestEnv> {
  const env = await createTestEnv({ tmdbApiBase: tmdb.apiBase, tmdbImageBase: tmdb.imageBase });
  env.ctx.config.mediaRoots = [env.dir, ...extraRoots];
  env.ctx.settings.setTmdbKey('good-key');
  env.ctx.settings.update({ trickplay: false });
  env.ctx.library.registerJobs();
  env.ctx.jobs.start();
  return env;
}

async function addLibrary(env: TestEnv, name: string, type: 'movies' | 'shows', p: string): Promise<Library> {
  const res = await env.app.inject({ method: 'POST', url: '/api/libraries', headers: { cookie: env.cookie }, payload: { name, type, paths: [p] } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<Library>();
}

function movieByTitle(ctx: Ctx, title: string) {
  return ctx.db.select().from(items).where(and(eq(items.kind, 'movie'), eq(items.title, title))).get();
}

function assertMatched(ctx: Ctx): void {
  for (const [title, tmdbId] of Object.entries(EXPECTED_MOVIES)) {
    const m = movieByTitle(ctx, title);
    expect(m, title).toBeDefined();
    expect(m!.tmdbId, title).toBe(tmdbId);
    expect(m!.matchState, title).toBe('matched');
  }
  const movies = ctx.db.select().from(items).where(eq(items.kind, 'movie')).all();
  expect(movies).toHaveLength(12);
  const untitled = movies.find((m) => m.title === 'Untitled Home Video')!;
  expect(untitled.matchState).toBe('unmatched');
  expect(untitled.tmdbId).toBeNull();

  const shows = ctx.db.select().from(items).where(eq(items.kind, 'show')).all();
  expect(shows.map((s) => [s.title, s.tmdbId, s.matchState]).sort()).toEqual([
    ['Harbour Lights', 910002, 'matched'],
    ['Signal Lost', 910001, 'matched'],
  ]);
  const signal = shows.find((s) => s.tmdbId === 910001)!;
  const seasons = ctx.db.select().from(items).where(and(eq(items.showId, signal.id), eq(items.kind, 'season'))).all();
  expect(seasons.map((s) => s.seasonNumber).sort()).toEqual([0, 1, 2]);
  const s1 = ctx.db
    .select()
    .from(items)
    .where(and(eq(items.showId, signal.id), eq(items.kind, 'episode'), eq(items.seasonNumber, 1)))
    .orderBy(items.episodeNumber)
    .all();
  // Multi-episode file = one range item E03–E04 holding the file.
  expect(s1.map((e) => [e.episodeNumber, e.episodeEnd])).toEqual([
    [1, null],
    [2, null],
    [3, 4],
  ]);
  expect(s1[2]!.title).toBe('Signal Lost 1x3 / Signal Lost 1x4');
  expect(s1[2]!.runtimeMin).toBe(80);
  expect(s1.every((e) => e.matchState === 'matched')).toBe(true);
  const rangeFile = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.itemId, s1[2]!.id)).get();
  expect(rangeFile?.path).toMatch(/S01E03-E04/);
  expect(signal.certification).toBe('15');
  expect(signal.studios).toContain('Fixture TV');
}

describe('library pipeline (synthetic tree + fake TMDB)', () => {
  let tmdb: FakeTmdb;
  let env: TestEnv;
  let root: string;
  let films: Library;
  let tv: Library;

  beforeAll(async () => {
    tmdb = await startFakeTmdb();
    env = await setupEnv(tmdb);
    root = path.join(env.dir, 'media');
    writeTree(root);
    films = await addLibrary(env, 'Films', 'movies', path.join(root, 'Movies'));
    tv = await addLibrary(env, 'TV', 'shows', path.join(root, 'TV'));
    await waitIdle(env.ctx);
  });
  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await tmdb.close();
  });

  it('matches every fixture title to the right TMDB id', () => {
    assertMatched(env.ctx);
  });

  it('records metadata, people and certification (GB)', () => {
    const { ctx } = env;
    const bbt = movieByTitle(ctx, 'Big Buck Test')!;
    expect(bbt).toMatchObject({ year: 2008, certification: '12A', runtimeMin: 95, rating: 7.3, imdbId: 'tt900001', tagline: 'Big Buck Test: the tagline' });
    expect(bbt.genres).toEqual(['Drama', 'Action']);
    expect(bbt.posterId && bbt.backdropId && bbt.logoId).toBeTruthy();
    const credits = ctx.db.select().from(itemPeople).where(eq(itemPeople.itemId, bbt.id)).all();
    expect(credits.filter((c) => c.kind === 'cast')).toHaveLength(3);
    expect(credits.find((c) => c.kind === 'crew')?.job).toBe('Director');
    const withBio = ctx.db.select().from(people).where(isNotNull(people.biography)).all();
    expect(withBio.length).toBeGreaterThan(0);
    // Night Market beat the "Night Market Stories" decoy; Orbit picked 2022 over 1999.
    expect(movieByTitle(ctx, 'Night Market')!.tmdbId).toBe(900004);
    expect(movieByTitle(ctx, 'Orbit')!.matchConfidence).toBeGreaterThan(0.9);
  });

  it('ignores extras and samples', () => {
    const paths = env.ctx.db.select({ path: mediaFiles.path }).from(mediaFiles).all().map((r) => r.path);
    expect(paths).toHaveLength(MOVIE_FILES.filter((f) => !/\.(srt|ass)$/.test(f)).length + TV_FILES.filter((f) => !f.endsWith('.srt')).length);
    expect(paths.some((p) => /trailer|Featurettes|Sample/i.test(p))).toBe(false);
  });

  it('detects sidecar subtitles as external streams', () => {
    const { ctx } = env;
    const file = (needle: string) => ctx.db.select().from(mediaFiles).all().find((f) => f.path.includes(needle))!;
    const ext = (fileId: number) =>
      ctx.db
        .select()
        .from(mediaStreams)
        .where(and(eq(mediaStreams.fileId, fileId), isNotNull(mediaStreams.externalPath)))
        .all()
        .sort((a, b) => a.externalPath!.localeCompare(b.externalPath!));
    const bbt = ext(file('Big Buck Test (2008).mp4').id);
    expect(bbt.map((s) => [s.idx, s.codec, s.language, s.isSdh, s.isForced])).toEqual([
      [-1, 'subrip', 'eng', true, false],
      [-1, 'subrip', 'eng', false, false],
      [-1, 'ass', 'fre', false, false],
    ]);
    expect(ext(file('Orbit (2022).mkv').id)).toMatchObject([{ isForced: true, language: 'eng' }]);
    expect(ext(file('S01E01 - Pilot.mkv').id)).toMatchObject([{ language: 'eng', codec: 'subrip' }]);
  });

  it('lists unmatched, probe failures in attention', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/admin/attention', headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    const list = res.json<AttentionItem[]>();
    const unmatched = list.filter((a) => a.reason === 'unmatched');
    expect(unmatched.map((a) => a.item?.title)).toEqual(['Untitled Home Video']);
    expect(unmatched[0]!.path).toMatch(/clip01\.mp4$/);
    // Dummy files can't be probed.
    expect(list.filter((a) => a.reason === 'probe_failed').length).toBeGreaterThan(10);
  });

  it('downloads artwork with blurhash and serves resized images', async () => {
    const { ctx } = env;
    const bbt = movieByTitle(ctx, 'Big Buck Test')!;
    const poster = ctx.db.select().from(images).where(eq(images.id, bbt.posterId!)).get()!;
    expect(poster.localPath).toBeTruthy();
    expect(poster.localPath!.startsWith(path.join(ctx.config.dataDir, 'artwork'))).toBe(true);
    expect(poster.blurhash).toMatch(/^.{6,}$/);
    expect(poster.width).toBe(60);
    const res = await env.app.inject({ method: 'GET', url: `/img/${poster.id}?w=300&f=webp`, headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    const etag = res.headers.etag as string;
    expect(etag).toContain('-320-webp');
    const again = await env.app.inject({ method: 'GET', url: `/img/${poster.id}?w=300&f=webp`, headers: { cookie: env.cookie, 'if-none-match': etag } });
    expect(again.statusCode).toBe(304);
    const jpeg = await env.app.inject({ method: 'GET', url: `/img/${poster.id}?w=80&f=jpeg`, headers: { cookie: env.cookie } });
    expect(jpeg.headers['content-type']).toBe('image/jpeg');
    expect(fs.existsSync(path.join(ctx.config.cacheDir, 'img'))).toBe(true);
    const anon = await env.app.inject({ method: 'GET', url: `/img/${poster.id}?w=300` });
    expect(anon.statusCode).toBe(401);
    const missing = await env.app.inject({ method: 'GET', url: '/img/999999', headers: { cookie: env.cookie } });
    expect(missing.statusCode).toBe(404);
  });

  it('incremental rescans skip unchanged files', async () => {
    const { ctx } = env;
    const probeJobs = () => ctx.db.select().from(jobs).where(eq(jobs.type, 'probe')).all().length;
    const before = probeJobs();
    const itemCount = ctx.db.select().from(items).all().length;
    const res = await env.app.inject({ method: 'POST', url: `/api/libraries/${films.id}/scan`, headers: { cookie: env.cookie }, payload: { mode: 'incremental' } });
    expect(res.statusCode).toBe(200);
    await waitIdle(ctx);
    expect(probeJobs()).toBe(before);
    expect(ctx.db.select().from(items).all().length).toBe(itemCount);
    expect(ctx.library.statusFor(films.id).state).toBe('idle');
  });

  it('keeps watch history when a file is replaced by a better copy, then prunes the old one', async () => {
    const { ctx } = env;
    const item = movieByTitle(ctx, 'Paper Lanterns')!;
    ctx.db.insert(userItemState).values({ userId: env.adminId, itemId: item.id, positionS: 0, durationS: 100, watched: true, playCount: 1 }).run();
    const dir = path.join(root, 'Movies', 'Paper Lanterns (2015)');
    fs.renameSync(path.join(dir, 'Paper Lanterns (2015).mp4'), path.join(dir, 'Paper.Lanterns.2015.2160p.UHD.BluRay.x265.mkv'));
    ctx.library.scan(films.id, 'incremental');
    await waitIdle(ctx);
    const files = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.itemId, item.id)).all();
    expect(files).toHaveLength(2);
    expect(files.find((f) => f.path.endsWith('.mp4'))!.missingSince).toBeTruthy();
    expect(files.find((f) => f.path.endsWith('.mkv'))!.missingSince).toBeNull();
    const att = (await env.app.inject({ method: 'GET', url: '/api/admin/attention', headers: { cookie: env.cookie } })).json<AttentionItem[]>();
    expect(att.some((a) => a.reason === 'missing_file' && a.item?.id === item.id)).toBe(true);

    // Grace period over → the missing file is pruned; the item and its state stay.
    ctx.settings.setValue('missingGraceDays', 0);
    ctx.library.scan(films.id, 'incremental');
    await waitIdle(ctx);
    expect(ctx.db.select().from(mediaFiles).where(eq(mediaFiles.itemId, item.id)).all()).toHaveLength(1);
    expect(ctx.db.select().from(userItemState).where(eq(userItemState.itemId, item.id)).get()?.watched).toBe(true);
    ctx.settings.setValue('missingGraceDays', 7);
  });

  it('removes a deleted copy at once when asked (Needs attention Retry), keeping the title', async () => {
    const { ctx } = env;
    const item = movieByTitle(ctx, 'Paper Lanterns')!;
    const dir = path.join(root, 'Movies', 'Paper Lanterns (2015)');
    const keep = fs.readdirSync(dir).find((f) => f.endsWith('.mkv'))!;
    const extra = path.join(dir, 'Paper.Lanterns.2015.720p.WEB.mkv');
    fs.copyFileSync(path.join(dir, keep), extra);
    ctx.library.scan(films.id, 'incremental');
    await waitIdle(ctx);
    const count = () => ctx.db.select().from(mediaFiles).where(eq(mediaFiles.itemId, item.id)).all().length;
    expect(count()).toBe(2);

    fs.rmSync(extra);
    ctx.library.scan(films.id, 'incremental');
    await waitIdle(ctx);
    expect(count()).toBe(2); // an ordinary scan waits out the grace period

    ctx.library.scan(films.id, 'incremental', { forgetMissing: true });
    await waitIdle(ctx);
    expect(count()).toBe(1);
    expect(movieByTitle(ctx, 'Paper Lanterns')?.id).toBe(item.id);
  });

  it('re-attaches a moved file by its TMDB id hint', async () => {
    const { ctx } = env;
    const item = movieByTitle(ctx, 'Saltwater')!;
    fs.renameSync(path.join(root, 'Movies', 'Saltwater (2020)'), path.join(root, 'Movies', 'Salt Water Remaster {tmdb-900007}'));
    ctx.library.scan(films.id, 'incremental');
    await waitIdle(ctx);
    const files = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.itemId, item.id)).all();
    expect(files.some((f) => f.path.includes('Remaster') && !f.missingSince)).toBe(true);
    expect(ctx.db.select().from(items).where(eq(items.tmdbId, 900007)).all()).toHaveLength(1);
  });

  it('merges a renamed show folder into the existing show (keeps episode history)', async () => {
    const { ctx } = env;
    const show = ctx.db.select().from(items).where(eq(items.tmdbId, 910002)).get()!;
    const ep1 = ctx.db.select().from(items).where(and(eq(items.showId, show.id), eq(items.episodeNumber, 1))).get()!;
    ctx.db.insert(userItemState).values({ userId: env.adminId, itemId: ep1.id, positionS: 600, durationS: 1800 }).run();
    fs.renameSync(path.join(root, 'TV', 'Harbour Lights'), path.join(root, 'TV', 'Harbour Lights (2016)'));
    ctx.library.scan(tv.id, 'incremental');
    await waitIdle(ctx);
    const shows = ctx.db.select().from(items).where(and(eq(items.kind, 'show'), eq(items.tmdbId, 910002))).all();
    expect(shows).toHaveLength(1);
    expect(shows[0]!.id).toBe(show.id);
    const eps = ctx.db.select().from(items).where(and(eq(items.showId, show.id), eq(items.kind, 'episode'))).all();
    expect(eps).toHaveLength(3);
    const ep1Files = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.itemId, ep1.id)).all();
    expect(ep1Files.some((f) => f.path.includes('Harbour Lights (2016)') && !f.missingSince)).toBe(true);
    expect(ctx.db.select().from(userItemState).where(eq(userItemState.itemId, ep1.id)).get()?.positionS).toBe(600);
  });

  it('keeps a "<Show> - <Subtitle>" spin-off out of the parent show, even with a dead TMDB id', async () => {
    const { ctx } = env;
    const parent = ctx.db.select().from(items).where(and(eq(items.kind, 'show'), eq(items.tmdbId, 910001))).get()!;
    const parentFiles = () =>
      ctx.db.$client.prepare('SELECT COUNT(*) n FROM media_files f JOIN items e ON e.id = f.item_id WHERE e.show_id = ?').get(parent.id) as { n: number };
    const before = parentFiles().n;
    // TMDB deleted the spin-off's own entry; its search only finds the parent show.
    const dir = path.join(root, 'TV', 'Signal Lost - Dispatches (2019) {tmdb-919999}');
    const stem = 'Signal Lost - Dispatches (2019) - S01E01 - Full Story';
    const jpeg = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#335577' } }).jpeg().toBuffer();
    const [posterJpg, thumbJpg] = await Promise.all([jpeg(200, 300), jpeg(320, 180)]);
    writeDummy(path.join(dir, 'Season 01', `${stem}.mp4`));
    // Its folder carries Kodi-style details and artwork instead.
    fs.writeFileSync(
      path.join(dir, 'tvshow.nfo'),
      '<?xml version="1.0"?>\n<tvshow><title>Signal Lost - Dispatches</title><year>2019</year><plot>Web series &amp; extras.</plot><genre>Drama, Mystery</genre><studio>Test Net</studio></tvshow>',
    );
    fs.writeFileSync(path.join(dir, 'Season 01', `${stem}.nfo`), '<episodedetails><title>Signal Lost - Dispatches - Full Story</title><plot>All parts in one.</plot><aired>2019-03-01</aired></episodedetails>');
    fs.writeFileSync(path.join(dir, 'poster.jpg'), posterJpg);
    fs.writeFileSync(path.join(dir, 'Season 01', `${stem}-thumb.jpg`), thumbJpg);
    ctx.library.scan(tv.id, 'incremental');
    await waitIdle(ctx);
    expect(parentFiles().n).toBe(before);
    const spinOff = ctx.db.select().from(items).where(and(eq(items.kind, 'show'), eq(items.title, 'Signal Lost - Dispatches'))).get();
    expect(spinOff).toMatchObject({ matchState: 'unmatched', tmdbId: null, overview: 'Web series & extras.', genres: ['Drama', 'Mystery'], studios: ['Test Net'] });
    const poster = ctx.db.select().from(images).where(eq(images.id, spinOff!.posterId!)).get();
    expect(poster).toMatchObject({ sourcePath: `local:${path.join(dir, 'poster.jpg')}`, width: 200, height: 300 });
    const eps = ctx.db.select().from(items).where(and(eq(items.showId, spinOff!.id), eq(items.kind, 'episode'))).all();
    expect(eps).toHaveLength(1);
    expect(eps[0]).toMatchObject({ title: 'Full Story', overview: 'All parts in one.', releaseDate: '2019-03-01' });
    expect(eps[0]!.stillId).not.toBeNull();
    // The poster is served from the folder (read in place, never copied or written).
    const res = await env.app.inject({ method: 'GET', url: `/img/${poster!.id}?w=100`, headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);

    // An uploaded logo is used, kept over local files on a refresh, and offered as the current one.
    const png = await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer();
    const boundary = '----opextest';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await env.app.inject({
      method: 'POST',
      url: `/api/items/${spinOff!.id}/artwork/upload?type=logo`,
      headers: { cookie: env.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(up.statusCode).toBe(200);
    const after = () => ctx.db.select().from(items).where(eq(items.id, spinOff!.id)).get()!;
    const logo = ctx.db.select().from(images).where(eq(images.id, after().logoId!)).get()!;
    expect(logo).toMatchObject({ type: 'logo', width: 400, height: 100 });
    expect(logo.sourcePath).toMatch(/^upload:/);
    fs.writeFileSync(path.join(dir, 'logo.png'), png);
    ctx.library.refreshItem(spinOff!.id, 'refresh');
    await waitIdle(ctx);
    expect(after().logoId).toBe(logo.id);
    const opts = await env.app.inject({ method: 'GET', url: `/api/items/${spinOff!.id}/artwork?type=logo`, headers: { cookie: env.cookie } });
    expect(opts.json()).toEqual([expect.objectContaining({ sourcePath: logo.sourcePath, selected: true })]);
    const bad = await env.app.inject({
      method: 'POST',
      url: `/api/items/${spinOff!.id}/artwork/upload?type=poster`,
      headers: { cookie: env.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.png"\r\n\r\nnot an image\r\n--${boundary}--\r\n`)]),
    });
    expect(bad.statusCode).toBe(400);
  });

  it('never matches locked items automatically', async () => {
    const { ctx } = env;
    const untitled = movieByTitle(ctx, 'Untitled Home Video')!;
    ctx.db.update(items).set({ matchState: 'locked' }).where(eq(items.id, untitled.id)).run();
    ctx.library.matchPending();
    ctx.library.refreshLibrary(films.id);
    await waitIdle(ctx);
    expect(ctx.db.select().from(items).where(eq(items.id, untitled.id)).get()).toMatchObject({ matchState: 'locked', tmdbId: null });
  });

  it('matches folder typos by file name, prefix titles by exact year, and a title TMDB dates a year off', async () => {
    const { ctx } = env;
    writeDummy(path.join(root, 'Movies', 'Distant Thundr (2016)', 'Distant.Thunder.2016.1080p.WEB-DL.DDP5.1.H.264-GRP.mkv'));
    writeDummy(path.join(root, 'Movies', 'R7 The Movie (2025)', 'R7.The.Movie.2025.2160p.WEB-DL.mkv'));
    // TMDB lists it as 2010; with the folder's 2011 the year filter only returns the sequel.
    writeDummy(path.join(root, 'Movies', 'Lantern Keepers II (2011)', 'Lantern.Keepers.II.2011.1080p.BluRay.mkv'));
    ctx.library.scan(films.id, 'incremental');
    await waitIdle(ctx);
    expect(movieByTitle(ctx, 'Distant Thunder')).toMatchObject({ tmdbId: 900012, matchState: 'matched' });
    expect(movieByTitle(ctx, 'R7')).toMatchObject({ tmdbId: 900015, matchState: 'matched' });
    expect(movieByTitle(ctx, 'Lantern Keepers II')).toMatchObject({ tmdbId: 900013, matchState: 'matched' });
  });

  it('retry matching re-identifies a low-confidence wrong match but leaves confident ones alone', async () => {
    const { ctx } = env;
    const lk = movieByTitle(ctx, 'Lantern Keepers II')!;
    // As matched before the year fix: the sequel, at 0.76.
    ctx.db.update(items).set({ tmdbId: 900014, title: 'Lantern Keepers III: Return to Port', matchConfidence: 0.76 }).where(eq(items.id, lk.id)).run();
    const orbit = movieByTitle(ctx, 'Orbit')!;
    const res = await env.app.inject({ method: 'POST', url: '/api/admin/matching/retry', headers: { cookie: env.cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ count: number }>().count).toBeGreaterThanOrEqual(1);
    await waitIdle(ctx);
    expect(ctx.db.select().from(items).where(eq(items.id, lk.id)).get()).toMatchObject({ tmdbId: 900013, title: 'Lantern Keepers II' });
    expect(ctx.db.select().from(items).where(eq(items.id, orbit.id)).get()?.tmdbId).toBe(900003);
  });

  it('retries failed jobs once per key and clears the rest', async () => {
    const { ctx } = env;
    const fail = (key: string | null) =>
      ctx.db.insert(jobs).values({ type: 'noop-test', payload: {}, dedupeKey: key, status: 'failed', error: 'Invalid API key', attempts: 3 }).returning({ id: jobs.id }).get().id;
    ctx.jobs.register('noop-test', async () => {});
    fail('k1');
    fail('k1');
    fail(null);
    const res = await env.app.inject({ method: 'POST', url: '/api/admin/jobs/retry-failed', headers: { cookie: env.cookie } });
    expect(res.json<{ count: number }>().count).toBe(2);
    await waitIdle(ctx);
    expect(ctx.db.select().from(jobs).where(eq(jobs.type, 'noop-test')).all().map((j) => j.status)).toEqual(['done', 'done']);
    fail('k2');
    const del = await env.app.inject({ method: 'DELETE', url: '/api/admin/jobs/failed', headers: { cookie: env.cookie } });
    expect(del.json<{ count: number }>().count).toBeGreaterThanOrEqual(1);
    expect(ctx.jobs.counts().failed).toBe(0);
  });

  it('runs a debounced incremental scan from the watcher', async () => {
    const { ctx } = env;
    ctx.library.debounceMs = 200;
    ctx.library.start();
    try {
      await new Promise((r) => setTimeout(r, 1500)); // watcher ready
      writeDummy(path.join(root, 'Movies', 'Quiet Engines (2023)', 'Quiet Engines (2023).en.srt'));
      const qe = ctx.db.select().from(mediaFiles).all().find((f) => f.path.includes('Quiet Engines (2023).mp4'))!;
      const deadline = Date.now() + 20_000;
      let found = false;
      while (Date.now() < deadline && !found) {
        await new Promise((r) => setTimeout(r, 200));
        found = ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, qe.id), isNotNull(mediaStreams.externalPath))).all().length === 1;
      }
      expect(found).toBe(true);
    } finally {
      await ctx.library.stop();
    }
  });
});

describe('one downloads folder for films and TV', () => {
  let tmdb: FakeTmdb;
  let env: TestEnv;
  afterAll(async () => {
    await env.ctx.jobs.stop();
    await env.close();
    await tmdb.close();
  });

  it('keeps episodes out of the Films library and films out of the TV list of unreadable names', async () => {
    tmdb = await startFakeTmdb();
    env = await setupEnv(tmdb);
    const { ctx } = env;
    const dl = path.join(env.dir, 'Downloads');
    const episode = path.join(dl, 'Signal.Lost.S01E02.1080p.WEB-DL.H.264-GRP.mkv');
    writeDummy(episode);
    writeDummy(path.join(dl, 'Signal.Lost.S01.1080p.WEB-DL-GRP', 'Signal.Lost.S01E03.1080p.WEB-DL-GRP.mkv'));
    writeDummy(path.join(dl, 'Paper.Lanterns.2015.1080p.WEB-DL.H.264-GRP.mkv'));
    const films = await addLibrary(env, 'Films', 'movies', dl);
    await waitIdle(ctx);
    // A Films library scanned before this fix took the episode as a film of its own.
    const stale = ctx.db.insert(items).values({ libraryId: films.id, kind: 'movie', title: 'Signal Lost S01E02', sortTitle: 'Signal Lost S01E02', matchState: 'unmatched' }).returning().get();
    ctx.db.insert(mediaFiles).values({ libraryId: films.id, itemId: stale.id, path: episode, size: 1, mtime: 1 }).run();
    const tv = await addLibrary(env, 'TV', 'shows', dl);
    await waitIdle(ctx);
    ctx.library.scan(films.id, 'incremental');
    await waitIdle(ctx);

    const filmItems = ctx.db.select().from(items).where(eq(items.libraryId, films.id)).all();
    expect(filmItems.map((i) => i.title)).toEqual(['Paper Lanterns']);
    expect(ctx.db.select().from(mediaFiles).where(eq(mediaFiles.libraryId, films.id)).all().map((f) => path.basename(f.path))).toEqual([
      'Paper.Lanterns.2015.1080p.WEB-DL.H.264-GRP.mkv',
    ]);
    const show = ctx.db.select().from(items).where(and(eq(items.libraryId, tv.id), eq(items.kind, 'show'))).get();
    expect(show?.tmdbId).toBe(910001);
    expect(ctx.settings.getValue<unknown[]>(`scan_unparsed_${tv.id}`) ?? []).toEqual([]);
  });
});

describe('nightly schedule', () => {
  it('computes the delay to the next HH:MM', () => {
    const now = new Date(2026, 0, 1, 2, 30, 0);
    expect(LibraryService.msUntil('03:00', now)).toBe(30 * 60_000);
    expect(LibraryService.msUntil('02:00', now)).toBe(23.5 * 3600_000);
  });
});

const realComplete = fixturesComplete();

describe.skipIf(!realComplete)('library pipeline (generated fixtures + ffprobe)', () => {
  let tmdb: FakeTmdb;
  let env: TestEnv;

  beforeAll(async () => {
    tmdb = await startFakeTmdb();
    env = await setupEnv(tmdb, [FIXTURES]);
    await addLibrary(env, 'Films', 'movies', path.join(FIXTURES, 'Movies'));
    await addLibrary(env, 'TV', 'shows', path.join(FIXTURES, 'TV'));
    await waitIdle(env.ctx, 180_000);
  }, 200_000);
  afterAll(async () => {
    await env?.ctx.jobs.stop();
    await env?.close();
    await tmdb?.close();
  });

  it('matches all fixture titles', () => {
    assertMatched(env.ctx);
  });

  it('probes every file', () => {
    const { ctx } = env;
    const files = ctx.db.select().from(mediaFiles).all();
    const failed = files.filter((f) => f.probeState !== 'done');
    expect(failed.map((f) => `${f.path}: ${f.probeError}`)).toEqual([]);
    const stream = (needle: string, type: 'video' | 'audio' | 'subtitle') => {
      const f = files.find((x) => x.path.includes(needle))!;
      return ctx.db.select().from(mediaStreams).where(and(eq(mediaStreams.fileId, f.id), eq(mediaStreams.type, type))).orderBy(mediaStreams.idx).all();
    };
    expect(stream('Chroma Peak', 'video')[0]).toMatchObject({ codec: 'hevc', hdr: 'hdr10', bitDepth: 10, width: 3840 });
    expect(stream('Chroma Peak', 'audio').map((a) => a.codec)).toEqual(['truehd', 'aac', 'ac3']);
    expect(stream('Orbit (2022).mkv', 'video')[0]).toMatchObject({ codec: 'av1' });
    expect(stream('Orbit (2022).mkv', 'audio')[0]).toMatchObject({ codec: 'opus', channels: 6 });
    expect(stream('Night.Market', 'audio')[0]).toMatchObject({ codec: 'eac3' });
    const bbt = files.find((x) => x.path.includes('Big Buck Test (2008).mp4'))!;
    expect(bbt.duration).toBeGreaterThan(55);
    expect(bbt.chapters?.map((c) => c.title)).toEqual(['Opening', 'Middle', 'Credits']);
    expect(stream('Big Buck Test (2008).mp4', 'subtitle').filter((s) => s.externalPath)).toHaveLength(3);
  });

  it('shows only the unmatched home video in attention', async () => {
    const list = (await env.app.inject({ method: 'GET', url: '/api/admin/attention', headers: { cookie: env.cookie } })).json<AttentionItem[]>();
    expect(list.map((a) => [a.reason, a.item?.title])).toEqual([['unmatched', 'Untitled Home Video']]);
  });

  it('generates trickplay sprites for a short file', async () => {
    const { ctx } = env;
    const f = ctx.db.select().from(mediaFiles).all().find((x) => x.path.includes('Paper Lanterns'))!;
    ctx.settings.update({ trickplay: true, trickplayIntervalS: 2 });
    ctx.jobs.enqueue('trickplay', { fileId: f.id });
    await waitIdle(ctx);
    const info = await env.app.inject({ method: 'GET', url: `/api/files/${f.id}/trickplay`, headers: { cookie: env.cookie } });
    expect(info.statusCode, info.body).toBe(200);
    expect(info.json()).toMatchObject({ intervalS: 2, tileWidth: 320, tileHeight: 180, columns: 10, rows: 10, count: 6, urlTemplate: `/api/files/${f.id}/trickplay/{index}.jpg` });
    const sheet = await env.app.inject({ method: 'GET', url: `/api/files/${f.id}/trickplay/0.jpg`, headers: { cookie: env.cookie } });
    expect(sheet.statusCode).toBe(200);
    expect(sheet.headers['content-type']).toBe('image/jpeg');
    expect((await env.app.inject({ method: 'GET', url: `/api/files/${f.id}/trickplay/9.jpg`, headers: { cookie: env.cookie } })).statusCode).toBe(404);
  });
});
