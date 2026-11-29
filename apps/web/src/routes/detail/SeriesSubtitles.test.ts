import { describe, expect, it } from 'vitest';
import type { ItemSubtitlesFile } from '@opex/shared';
import { modeSentence, seriesCoverage } from './SeriesSubtitles';

const file = (tracks: [string | null, string][]): ItemSubtitlesFile => ({
  fileId: 1,
  itemId: 1,
  label: 'S1 E1',
  seasonNumber: 1,
  episodeNumber: 1,
  tracks: tracks.map(([language, format]) => ({ language, format, forced: false, sdh: false, source: 'embedded', title: null }) as ItemSubtitlesFile['tracks'][number]),
  missing: [],
  noneFound: [],
  unreadable: false,
});

describe('series subtitles', () => {
  it('counts each episode once per language, whatever its formats', () => {
    const cov = seriesCoverage([file([['en', 'SRT'], ['eng', 'PGS']]), file([['eng', 'SRT'], ['fre', 'SRT']]), file([])]);
    expect(cov.get('eng')).toEqual({ episodes: 2, formats: new Set(['SRT', 'PGS']) });
    expect(cov.get('fre')?.episodes).toBe(1);
  });

  it('describes a choice in words', () => {
    expect(modeSentence('forced', 'eng')).toBe('English subtitles only for foreign-language parts');
    expect(modeSentence('always', 'fre')).toBe('French subtitles on');
    expect(modeSentence('off', 'eng')).toBe('subtitles off');
  });
});
