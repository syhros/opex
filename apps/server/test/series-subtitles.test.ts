import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chooseSubtitleTrack, type ProbedStream } from '@opex/shared';
import { items, libraries } from '../src/db/schema';
import { prefsForItem, setPrefs } from '../src/services/prefs';
import { createTestEnv, type TestEnv } from './helpers';

describe('per-series subtitles', () => {
  let env: TestEnv;
  let showId: number;
  let movieId: number;

  beforeAll(async () => {
    env = await createTestEnv();
    const tv = env.ctx.db.insert(libraries).values({ name: 'TV', type: 'shows', paths: [env.dir] }).returning().get();
    showId = env.ctx.db.insert(items).values({ libraryId: tv.id, kind: 'show', title: 'Signal Lost', sortTitle: 'Signal Lost' }).returning().get().id;
    movieId = env.ctx.db.insert(items).values({ libraryId: tv.id, kind: 'movie', title: 'Not a show', sortTitle: 'Not a show' }).returning().get().id;
  });
  afterAll(() => env.close());

  const inject = (method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: unknown) => env.app.inject({ method, url, headers: { cookie: env.cookie }, payload: payload as object });

  it('stores a series choice that overrides the user default for that show only', async () => {
    setPrefs(env.ctx, env.adminId, { subtitleMode: 'off', subtitleLanguage: 'eng' });
    expect((await inject('GET', `/api/shows/${showId}/subtitles`)).json()).toEqual({ subtitles: null });
    const put = await inject('PUT', `/api/shows/${showId}/subtitles`, { mode: 'always', language: 'fre' });
    expect(put.statusCode, put.body).toBe(200);
    expect((await inject('GET', `/api/shows/${showId}/subtitles`)).json()).toEqual({ subtitles: { mode: 'always', language: 'fre' } });

    const p = prefsForItem(env.ctx, env.adminId, showId);
    expect(p).toMatchObject({ subtitleMode: 'always', subtitleLanguage: 'fre' });
    expect(prefsForItem(env.ctx, env.adminId, null)).toMatchObject({ subtitleMode: 'off' });

    // The session picks the French track for that show's episodes.
    const streams = [
      { id: 1, type: 'subtitle', codec: 'subrip', language: 'eng', isForced: false, isSdh: false, isDefault: true },
      { id: 2, type: 'subtitle', codec: 'subrip', language: 'fre', isForced: false, isSdh: false, isDefault: false },
    ] as unknown as ProbedStream[];
    expect(chooseSubtitleTrack(streams, null, p.subtitleMode, p.subtitleLanguage, p.audioLanguage)?.id).toBe(2);
  });

  it('a null language follows the user’s default language; DELETE goes back to the default', async () => {
    setPrefs(env.ctx, env.adminId, { subtitleLanguage: 'eng' });
    await inject('PUT', `/api/shows/${showId}/subtitles`, { mode: 'always', language: null });
    expect(prefsForItem(env.ctx, env.adminId, showId)).toMatchObject({ subtitleMode: 'always', subtitleLanguage: 'eng' });
    await inject('DELETE', `/api/shows/${showId}/subtitles`);
    expect(prefsForItem(env.ctx, env.adminId, showId)).toMatchObject({ subtitleMode: 'off' });
  });

  it('rejects items that are not shows and bad modes', async () => {
    expect((await inject('PUT', `/api/shows/${movieId}/subtitles`, { mode: 'always', language: null })).statusCode).toBe(404);
    expect((await inject('PUT', `/api/shows/${showId}/subtitles`, { mode: 'sometimes', language: null })).statusCode).toBe(400);
  });
});
