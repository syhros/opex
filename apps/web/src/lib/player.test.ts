import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS as SHARED_DEFAULTS, imageSrcSet as sharedSrcSet, imageUrl as sharedUrl, type SubtitleDelivery } from '@opex/shared';
import { DEFAULT_PREFS } from './defaults';
import { imageSrcSet, imageUrl } from './images';
import { StallTracker } from './stalls';
import { hlsSubtitleIndex, matchSubtitleTrack } from './textTracks';
import { trickplayTile } from './trickplay';
import { asArray, buildUrl } from './api';

describe('trickplay tile maths', () => {
  const info = { intervalS: 10, tileWidth: 160, tileHeight: 90, columns: 5, rows: 4, count: 45, urlTemplate: '/api/files/1/trickplay/{index}.jpg' };
  it('locates the tile within a sheet', () => {
    expect(trickplayTile(info, 0)).toMatchObject({ url: '/api/files/1/trickplay/0.jpg', x: -0, y: -0 });
    // t=75s → index 7 → sheet 0, col 2, row 1
    expect(trickplayTile(info, 75)).toMatchObject({ url: '/api/files/1/trickplay/0.jpg', x: -320, y: -90, sheetWidth: 800, sheetHeight: 360 });
    // t=215s → index 21 → sheet 1, within 1 → col 1, row 0
    expect(trickplayTile(info, 215)).toMatchObject({ url: '/api/files/1/trickplay/1.jpg', x: -160, y: -0 });
  });
  it('clamps past the end and rejects bad info', () => {
    expect(trickplayTile(info, 99999)!.url).toBe('/api/files/1/trickplay/2.jpg');
    expect(trickplayTile({ ...info, columns: 0 }, 10)).toBeNull();
  });
});

describe('StallTracker', () => {
  it('fires after 3 stalls within 60s and resets', () => {
    const s = new StallTracker(3, 60_000, 4_000);
    expect(s.record(1_000)).toBe(false);
    expect(s.record(10_000)).toBe(false);
    expect(s.record(20_000)).toBe(true);
    expect(s.count).toBe(0);
  });
  it('forgets stalls outside the window', () => {
    const s = new StallTracker();
    s.record(0);
    s.record(10_000);
    expect(s.record(75_000)).toBe(false);
  });
  it('ignores stalls during the grace period after a seek', () => {
    const s = new StallTracker();
    s.grace(0);
    expect(s.record(1000)).toBe(false);
    expect(s.record(2000)).toBe(false);
    expect(s.record(3000)).toBe(false);
    expect(s.count).toBe(0);
  });
});

describe('subtitle track matching', () => {
  const subs: SubtitleDelivery[] = [
    { streamId: 11, label: 'English (Forced)', language: 'eng', vttUrl: null, assUrl: null, forced: true, default: false },
    { streamId: 12, label: 'English', language: 'eng', vttUrl: null, assUrl: null, forced: false, default: true },
    { streamId: 13, label: 'French', language: 'fre', vttUrl: '/api/subtitles/13.vtt', assUrl: null, forced: false, default: false },
  ];
  it('matches by order when counts line up', () => {
    const tracks = subs.map(() => ({ kind: 'subtitles', label: 'x', language: 'y' }));
    expect(matchSubtitleTrack(tracks, subs, 12)).toBe(1);
  });
  it('falls back to label, then language order', () => {
    const tracks = [
      { kind: 'subtitles', label: 'French', language: 'fr' },
      { kind: 'subtitles', label: 'Anglais', language: 'en' },
    ];
    expect(matchSubtitleTrack(tracks, subs, 13)).toBe(0);
    expect(matchSubtitleTrack(tracks, subs, 12)).toBe(1);
    expect(matchSubtitleTrack(tracks, subs, null)).toBe(-1);
    expect(matchSubtitleTrack(tracks, subs, 99)).toBe(-1);
  });
  it('indexes hls.js renditions (HLS-delivered only)', () => {
    expect(hlsSubtitleIndex(subs, 12)).toBe(1);
    expect(hlsSubtitleIndex(subs, 13)).toBe(-1);
    expect(hlsSubtitleIndex(subs, null)).toBe(-1);
  });
});

describe('contract parity (local copies kept out of the entry chunk)', () => {
  it('image URLs match @opex/shared', () => {
    expect(imageUrl(5, 320)).toBe(sharedUrl(5, 320));
    expect(imageUrl(5, 320, 'jpeg')).toBe(sharedUrl(5, 320, 'jpeg'));
    expect(imageSrcSet(5)).toBe(sharedSrcSet(5));
    expect(imageSrcSet(5, [160, 240], 'avif')).toBe(sharedSrcSet(5, [160, 240], 'avif'));
  });
  it('default prefs match @opex/shared', () => {
    expect(DEFAULT_PREFS).toEqual(SHARED_DEFAULTS);
  });
});

describe('api helpers', () => {
  it('builds URLs, skipping empty params', () => {
    expect(buildUrl('/api/search', { q: 'a b', type: undefined, n: 0, empty: '' })).toBe('/api/search?q=a+b&n=0');
    expect(buildUrl('home')).toBe('/api/home');
  });
  it('accepts arrays or {items} envelopes', () => {
    expect(asArray([1, 2])).toEqual([1, 2]);
    expect(asArray({ items: [3] })).toEqual([3]);
    expect(asArray(null)).toEqual([]);
  });
});
