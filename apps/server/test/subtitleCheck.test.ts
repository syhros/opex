import path from 'node:path';
import type { AttentionItem } from '@opex/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { items, libraries, mediaFiles, mediaStreams, subtitleChecks, subtitleTiming } from '../src/db/schema';
import { classify, coverage, cuesPerMinute, describeDrift, isPartial, sweepPartial, uncheckedSubtitles } from '../src/services/subtitleCheck';
import { createTestEnv, type TestEnv } from './helpers';

const res = (offsetS: number, speed = 1, matched = true) => ({ matched, offsetS, speed, confidence: 0.5 });

describe('subtitle check: deciding', () => {
  it('flags only a fix both samples agree on, and a second or more', () => {
    expect(classify(res(2.4), res(2.2))).toEqual({ state: 'drift', offsetS: 2.3, speed: 1 });
    expect(classify(res(0.4), res(0.5)).state).toBe('ok');
    expect(classify(res(0.1, 1.001), res(0.2, 1.001)).state).toBe('drift');
    expect(classify(res(2), res(4)).state).toBe('unsure');
    expect(classify(res(2), null).state).toBe('unsure');
    expect(classify(res(2), res(2, 1, false)).state).toBe('unsure');
  });

  it('settles with a third sample, and calls samples within a second fine even when they differ', () => {
    // Real: Desperate Measures (1998) — 1/3 and 1/2 agree, 2/3 lands in music.
    expect(classify(res(-0.29), res(-23.57, 1, false), res(-0.41))).toEqual({ state: 'ok', offsetS: -0.35, speed: 1 });
    expect(classify(res(3.1), res(9), res(3.3)).state).toBe('drift');
    // Real: Fear the Walking Dead S07E01 — -0.31 and +0.34.
    expect(classify(res(-0.31), res(0.34))).toEqual({ state: 'ok', offsetS: 0.015, speed: 1 });
    // Not when one of them is a second or more out, or at another speed.
    expect(classify(res(-0.3), res(1.2)).state).toBe('unsure');
    expect(classify(res(-0.3), res(0.3, 1.001)).state).toBe('unsure');
  });

  it('calls three looks that point the same way near zero fine, and ones that point every way a mismatch', () => {
    const unclear = (o: number) => ({ ...res(o, 1, false), reason: 'unclear' as const });
    // Real: FTWD S06E03 and The Institute S01E02.
    expect(classify(unclear(-0.16), unclear(-0.22), res(-0.1))).toMatchObject({ state: 'ok' });
    expect(classify(unclear(-0.45), unclear(-0.09), res(-0.03))).toMatchObject({ state: 'ok' });
    // Not without one clear look, nor as a fix.
    expect(classify(unclear(-0.16), unclear(-0.22), unclear(-0.1)).state).toBe('unsure');
    expect(classify(unclear(2.1), unclear(2.3), res(2.2, 1, true)).state).toBe('unsure');
    // Real: Severance S01E07 (another episode's file) and S01E08 (one chance hit at another speed).
    expect(classify(unclear(48.08), unclear(22), unclear(57.25)).state).toBe('mismatch');
    expect(classify(unclear(49.12), res(57.19, 0.959), unclear(-12)).state).toBe('mismatch');
    // Silence isn't a mismatch (The Snowman has no words), nor are two looks.
    const quiet = { ...res(0, 1, false), reason: 'no_speech' as const };
    expect(classify(quiet, quiet, quiet).state).toBe('unsure');
    expect(classify(unclear(40), unclear(-3)).state).toBe('unsure');
  });

  it('measures how dense a file is over the stretch it covers', () => {
    const srt = (n: number, every: number, from = 0) =>
      Array.from({ length: n }, (_, i) => {
        const t = from + i * every;
        const hms = `${String(Math.floor(t / 3600)).padStart(2, '0')}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
        return `${i + 1}\n${hms},000 --> ${hms},900\nLine.\n`;
      }).join('\n');
    expect(cuesPerMinute(srt(121, 5))).toBeCloseTo(12.1, 1);
    // Half a film, densely (a "CD2" file) is still dense.
    expect(cuesPerMinute(srt(121, 5, 3600))).toBeCloseTo(12.1, 1);
    expect(cuesPerMinute(srt(31, 20))).toBeCloseTo(3.1, 1);
    expect(cuesPerMinute('')).toBeNull();
  });

  it('tells a file that covers only part of a film', () => {
    const cov = (firstMin: number, lastMin: number) => ({ firstS: firstMin * 60, lastS: lastMin * 60, cues: 500 });
    // Real: Matchstick Men (2–56 of 116 min), National Treasure's Spanish CD2 (0–50 of 131).
    expect(isPartial(cov(2, 56), 116 * 60)).toBe(true);
    expect(isPartial(cov(0, 50), 131 * 60)).toBe(true);
    // A second half timed from where it starts.
    expect(isPartial(cov(60, 118), 120 * 60)).toBe(true);
    // Whole films (credits with no lines at the end), and short ones (The Snowman: 16–24 of 26).
    expect(isPartial(cov(1, 100), 116 * 60)).toBe(false);
    expect(isPartial(cov(16, 24), 26 * 60)).toBe(false);
    expect(isPartial({ ...cov(2, 20), cues: 5 }, 116 * 60)).toBe(false);
    expect(coverage('1\n00:01:00,000 --> 00:01:02,000\nA\n\n2\n01:02:03,500 --> 01:02:05,000\nB\n')).toEqual({ firstS: 60, lastS: 3723.5, cues: 2 });
  });

  it('says which way it is out', () => {
    expect(describeDrift(-2.4, 1)).toBe('shows 2.4 s late');
    expect(describeDrift(1.5, 1)).toBe('shows 1.5 s early');
    expect(describeDrift(0, 1.04)).toBe('drifts as it plays (timed for another frame rate)');
  });
});

describe('subtitle check: Needs attention', () => {
  let env: TestEnv;
  let fileId: number;
  let itemId: number;
  const srt = (name: string) => path.join('/media', name);

  beforeAll(async () => {
    env = await createTestEnv();
    const db = env.ctx.db;
    const lib = db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const film = db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Night Train', sortTitle: 'Night Train' }).returning().get();
    itemId = film.id;
    const f = db
      .insert(mediaFiles)
      .values({ libraryId: lib.id, itemId: film.id, path: path.join(env.dir, 'night.mkv'), size: 1, mtime: 1, probeState: 'done', duration: 5400 })
      .returning()
      .get();
    fileId = f.id;
    db.insert(mediaStreams)
      .values([
        { fileId, idx: 0, type: 'video', codec: 'h264' },
        { fileId, idx: 1, type: 'audio', codec: 'aac', isDefault: true },
        { fileId, idx: 2, type: 'subtitle', codec: 'subrip', language: 'eng' },
        { fileId, idx: -1, type: 'subtitle', codec: 'subrip', language: 'eng', externalPath: srt('night.en.srt') },
        { fileId, idx: -1, type: 'subtitle', codec: 'subrip', language: 'fre', externalPath: srt('night.fr.srt') },
        { fileId, idx: -1, type: 'subtitle', codec: 'hdmv_pgs_subtitle', language: 'ger', externalPath: srt('night.de.sup') },
      ])
      .run();
  });
  afterAll(() => env.close());

  const api = (method: 'GET' | 'POST', url: string, payload?: unknown) => env.app.inject({ method, url, payload: payload as object, headers: { cookie: env.cookie } });

  it('checks subtitle files only, and only text ones without timing', () => {
    expect(uncheckedSubtitles(env.ctx, 10).map((s) => s.externalPath)).toEqual([srt('night.en.srt'), srt('night.fr.srt')]);
    env.ctx.db.insert(subtitleTiming).values({ fileId, subKey: 'file:night.fr.srt', offsetS: 1, speed: 1, source: 'manual' }).run();
    expect(uncheckedSubtitles(env.ctx, 10).map((s) => s.externalPath)).toEqual([srt('night.en.srt')]);
    // A download's frame-rate timing doesn't count as checked.
    env.ctx.db.update(subtitleTiming).set({ source: 'download' }).where(eq(subtitleTiming.fileId, fileId)).run();
    expect(uncheckedSubtitles(env.ctx, 10)).toHaveLength(2);
    env.ctx.db.delete(subtitleTiming).run();
  });

  it('lists a subtitle that is out of time, and Apply fixes it for everyone', async () => {
    env.ctx.db.insert(subtitleChecks).values({ fileId, subKey: 'file:night.en.srt', state: 'drift', offsetS: -2.4, speed: 1 }).run();
    env.ctx.db.insert(subtitleChecks).values({ fileId, subKey: 'file:night.fr.srt', state: 'ok', offsetS: 0.2, speed: 1 }).run();
    const list = (await api('GET', '/api/admin/attention')).json<AttentionItem[]>().filter((a) => a.reason === 'subtitle_drift');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ fileId, subKey: 'file:night.en.srt', path: srt('night.en.srt') });
    expect(list[0]!.item?.id).toBe(itemId);
    expect(list[0]!.detail).toContain('shows 2.4 s late');

    const r = await api('POST', `/api/admin/attention/subtitle-timing/${fileId}`, { subKey: 'file:night.en.srt' });
    expect(r.statusCode).toBe(200);
    const t = env.ctx.db.select().from(subtitleTiming).where(and(eq(subtitleTiming.fileId, fileId), eq(subtitleTiming.subKey, 'file:night.en.srt'))).get();
    expect(t).toMatchObject({ offsetS: -2.4, speed: 1, source: 'auto' });
    const after = (await api('GET', '/api/admin/attention')).json<AttentionItem[]>().filter((a) => a.reason === 'subtitle_drift');
    expect(after).toHaveLength(0);
    expect((await api('POST', `/api/admin/attention/subtitle-timing/${fileId}`, { subKey: 'file:night.fr.srt' })).statusCode).toBe(404);
  });

  it('lists a subtitle that lines up nowhere, until its timing is set', async () => {
    env.ctx.db.update(subtitleChecks).set({ state: 'mismatch', offsetS: 0, speed: 1 }).where(eq(subtitleChecks.subKey, 'file:night.en.srt')).run();
    env.ctx.db.delete(subtitleTiming).where(eq(subtitleTiming.subKey, 'file:night.en.srt')).run();
    const list = (await api('GET', '/api/admin/attention')).json<AttentionItem[]>().filter((a) => a.reason === 'subtitle_mismatch');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ path: srt('night.en.srt') });
    expect(list[0]!.detail).toContain('another episode');
    env.ctx.db.insert(subtitleTiming).values({ fileId, subKey: 'file:night.en.srt', offsetS: 3, speed: 1, source: 'manual' }).run();
    expect((await api('GET', '/api/admin/attention')).json<AttentionItem[]>().filter((a) => a.reason === 'subtitle_mismatch')).toHaveLength(0);
    env.ctx.db.delete(subtitleTiming).where(eq(subtitleTiming.subKey, 'file:night.en.srt')).run();
  });

  it('stays quiet when a download already set the same speed', async () => {
    env.ctx.db.update(subtitleChecks).set({ state: 'drift', offsetS: 0.3, speed: 1.04271 }).where(eq(subtitleChecks.subKey, 'file:night.fr.srt')).run();
    env.ctx.db.insert(subtitleTiming).values({ fileId, subKey: 'file:night.fr.srt', offsetS: 0, speed: 1.04271, source: 'download' }).run();
    const list = (await api('GET', '/api/admin/attention')).json<AttentionItem[]>().filter((a) => a.reason === 'subtitle_drift');
    expect(list).toHaveLength(0);
  });
});

describe('subtitle check: files checked before half-length files were looked for', () => {
  let env: TestEnv;
  afterAll(() => env.close());

  it('marks those that stop early, once', async () => {
    env = await createTestEnv();
    const fs = await import('node:fs');
    const db = env.ctx.db;
    const lib = db.insert(libraries).values({ name: 'Films', type: 'movies', paths: [env.dir] }).returning().get();
    const film = db.insert(items).values({ libraryId: lib.id, kind: 'movie', title: 'Two Discs', sortTitle: 'Two Discs' }).returning().get();
    const f = db.insert(mediaFiles).values({ libraryId: lib.id, itemId: film.id, path: path.join(env.dir, 'two.mkv'), size: 1, mtime: 1, probeState: 'done', duration: 7200 }).returning().get();
    const ts = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},000`;
    const srtFile = (name: string, fromS: number, toS: number) => {
      const p = path.join(env.dir, name);
      const n = 300;
      fs.writeFileSync(p, Array.from({ length: n }, (_, i) => { const s = Math.round(fromS + ((toS - fromS) * i) / (n - 1)); return `${i + 1}\n${ts(s)} --> ${ts(s + 1)}\nLine ${i}\n`; }).join('\n'));
      return p;
    };
    const half = srtFile('two.cd1.en.srt', 60, 3000);
    const whole = srtFile('two.en.srt', 60, 6900);
    db.insert(mediaStreams)
      .values([
        { fileId: f.id, idx: -1, type: 'subtitle', codec: 'subrip', language: 'eng', externalPath: half },
        { fileId: f.id, idx: -1, type: 'subtitle', codec: 'subrip', language: 'eng', externalPath: whole },
      ])
      .run();
    db.insert(subtitleChecks).values([
      { fileId: f.id, subKey: 'file:two.cd1.en.srt', state: 'ok', offsetS: 0, speed: 1 },
      { fileId: f.id, subKey: 'file:two.en.srt', state: 'ok', offsetS: 0, speed: 1 },
    ]).run();
    expect(sweepPartial(env.ctx)).toBe(1);
    const state = (k: string) => db.select().from(subtitleChecks).where(and(eq(subtitleChecks.fileId, f.id), eq(subtitleChecks.subKey, k))).get()?.state;
    expect(state('file:two.cd1.en.srt')).toBe('partial');
    expect(state('file:two.en.srt')).toBe('ok');
    // Once only: a later run doesn't read every file again.
    db.update(subtitleChecks).set({ state: 'ok' }).run();
    expect(sweepPartial(env.ctx)).toBe(0);
  });
});
