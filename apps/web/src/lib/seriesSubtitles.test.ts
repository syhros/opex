import { describe, expect, it } from 'vitest';
import { seriesPrefFromPick } from './seriesSubtitles';

describe('seriesPrefFromPick', () => {
  it('maps a pick to the matching series preference', () => {
    expect(seriesPrefFromPick(null)).toEqual({ mode: 'off', language: null });
    expect(seriesPrefFromPick({ language: 'fre', isForced: false })).toEqual({ mode: 'always', language: 'fre' });
    expect(seriesPrefFromPick({ language: 'eng', isForced: true })).toEqual({ mode: 'forced', language: 'eng' });
    expect(seriesPrefFromPick({ language: 'und', isForced: false })).toEqual({ mode: 'always', language: null });
  });
});
