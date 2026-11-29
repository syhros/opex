import { describe, expect, it } from 'vitest';
import { buildMediaPlaylist, planFixedSegments, planKeyframeSegments, segmentAt, segmentDuration } from './segments';

describe('segment planning', () => {
  it('fixed plan covers the duration in 4s steps and merges a tiny tail', () => {
    const p = planFixedSegments(60.2);
    expect(p.starts.length).toBe(15);
    expect(segmentDuration(p, 14)).toBeCloseTo(4.2);
    expect(planFixedSegments(10).starts).toEqual([0, 4, 8]);
  });

  it('keyframe plan cuts at the first keyframe ≥ 4s after the previous cut', () => {
    const kf = [0, 1, 2.5, 3.9, 4.2, 6, 8.1, 9, 12.5, 13];
    const p = planKeyframeSegments(kf, 16);
    // 8.1 is only 3.9s after 4.2, so the next cut is 9; then 13 (≥ 9 + 4).
    expect(p.starts).toEqual([0, 4.2, 9, 13]);
    expect(segmentDuration(p, 3)).toBeCloseTo(3);
  });

  it('segmentAt finds the containing segment', () => {
    const p = planKeyframeSegments([0, 4.2, 8.3, 12.5], 16);
    expect(p.starts).toEqual([0, 4.2, 8.3, 12.5]);
    expect(segmentAt(p, 0)).toBe(0);
    expect(segmentAt(p, 4.2)).toBe(1);
    expect(segmentAt(p, 12.4)).toBe(2);
    expect(segmentAt(p, 15.9)).toBe(3);
  });

  it('media playlist is a VOD list with exact EXTINF durations', () => {
    const p = planKeyframeSegments([0, 4.2, 8.3], 10);
    const m3u8 = buildMediaPlaylist(p, { initUri: 'init.mp4', segmentUri: (i) => `seg/${i}.m4s` });
    expect(m3u8).toContain('#EXT-X-PLAYLIST-TYPE:VOD');
    expect(m3u8).toContain('#EXT-X-MAP:URI="init.mp4"');
    expect(m3u8).toContain('#EXTINF:4.200000,\nseg/0.m4s');
    expect(m3u8).toContain('#EXTINF:1.700000,\nseg/2.m4s');
    expect(m3u8).toContain('#EXT-X-TARGETDURATION:5');
    expect(m3u8.trim().endsWith('#EXT-X-ENDLIST')).toBe(true);
  });
});
