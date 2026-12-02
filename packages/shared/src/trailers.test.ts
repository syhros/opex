import { describe, expect, it } from 'vitest';
import { pickTrailer, trailerEmbedUrl, type TmdbVideo } from './trailers';

const v = (p: Partial<TmdbVideo> & Pick<TmdbVideo, 'key'>): TmdbVideo => ({ site: 'YouTube', type: 'Trailer', iso_639_1: 'en', official: true, size: 1080, ...p });

describe('pickTrailer', () => {
  it('prefers an official trailer in your language, then English', () => {
    const videos = [
      v({ key: 'teaserEN01', type: 'Teaser' }),
      v({ key: 'fanTrail01', official: false }),
      v({ key: 'officialEN', name: 'Official Trailer' }),
      v({ key: 'officialFR', iso_639_1: 'fr' }),
      v({ key: 'featurette', type: 'Featurette' }),
    ];
    expect(pickTrailer(videos, 'en-GB')).toEqual({ key: 'officialEN', name: 'Official Trailer' });
    expect(pickTrailer(videos, 'fr-FR').key).toBe('officialFR');
  });

  it('falls back to a teaser, and ignores other sites', () => {
    expect(pickTrailer([v({ key: 'vimeo12345', site: 'Vimeo' }), v({ key: 'teaserEN01', type: 'Teaser' })]).key).toBe('teaserEN01');
    expect(pickTrailer([v({ key: 'clip123456', type: 'Clip' })])).toEqual({ key: null, name: null });
    expect(pickTrailer(undefined)).toEqual({ key: null, name: null });
  });

  it('builds a privacy-friendly embed address', () => {
    expect(trailerEmbedUrl('abcDEF_123')).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/abcDEF_123\?autoplay=1/);
  });
});
