import { describe, expect, it } from 'vitest';
import { reportablePosition } from './resumePosition';

const playing = { readyState: 4, currentSrc: 'https://x/master.m3u8', currentTime: 1234.5, ended: false };

describe('reportablePosition', () => {
  it('uses the element time while it still holds the media', () => {
    expect(reportablePosition(playing, 1200, 7185, false)).toBe(1234.5);
  });

  it('keeps the last good position after the player tore the video down (src removed)', () => {
    const torn = { readyState: 0, currentSrc: '', currentTime: 0, ended: false };
    expect(reportablePosition(torn, 1234.5, 7185, false)).toBe(1234.5);
  });

  it('keeps the last good position while a replacement session is still loading', () => {
    const switching = { readyState: 0, currentSrc: 'https://x/new-master.m3u8', currentTime: 0, ended: false };
    expect(reportablePosition(switching, 1234.5, 7185, false)).toBe(1234.5);
  });

  it('reports the full duration when playback ended', () => {
    expect(reportablePosition({ ...playing, ended: true }, 7100, 7185, true)).toBe(7185);
  });
});
