import { describe, expect, it } from 'vitest';
import { makeItem } from '@/test/fixtures';
import {
  continueLabel,
  episodeCode,
  formatBitrate,
  formatBytes,
  formatClock,
  formatDuration,
  formatRelative,
  formatUntil,
  formatRuntime,
  isInProgress,
  itemSubtitle,
  playButtonLabel,
  plural,
  remainingSeconds,
  seasonLabel,
} from './format';

const state = (positionS: number, durationS: number, watched = false) => ({
  positionS,
  durationS,
  progress: durationS ? positionS / durationS : 0,
  watched,
  lastPlayedAt: null,
});

describe('durations', () => {
  it('formats minutes and hours', () => {
    expect(formatDuration(2520)).toBe('42m');
    expect(formatDuration(3725)).toBe('1h 2m');
    expect(formatDuration(7200)).toBe('2h');
    expect(formatDuration(20)).toBe('1m');
    expect(formatDuration(0)).toBe('0m');
    expect(formatDuration(null)).toBe('0m');
    expect(formatRuntime(135)).toBe('2h 15m');
    expect(formatRuntime(null)).toBe('');
  });

  it('formats a player clock', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(62)).toBe('1:02');
    expect(formatClock(3725.9)).toBe('1:02:05');
    expect(formatClock(NaN)).toBe('0:00');
    expect(formatClock(-5)).toBe('0:00');
  });
});

describe('episode codes', () => {
  it('formats codes, ranges and specials', () => {
    expect(episodeCode(1, 3)).toBe('S1 E3');
    expect(episodeCode(1, 3, 4)).toBe('S1 E3–E4');
    expect(episodeCode(2, 8, null, 'comma')).toBe('S2, E8');
    expect(episodeCode(0, 2)).toBe('Special 2');
    expect(episodeCode(null, 2)).toBe('');
    expect(seasonLabel(0)).toBe('Specials');
    expect(seasonLabel(3)).toBe('Season 3');
  });
});

describe('continue watching labels', () => {
  it('episode in progress → "S1, E1 · 33m left"', () => {
    const ep = makeItem({ kind: 'episode', seasonNumber: 1, episodeNumber: 1, state: state(720, 2700) });
    expect(continueLabel(ep)).toBe('S1, E1 · 33m left');
  });
  it('movie in progress → "42m left"', () => {
    expect(continueLabel(makeItem({ state: state(4440, 6960) }))).toBe('42m left');
  });
  it('next-up episode (not started) shows the runtime', () => {
    const ep = makeItem({ kind: 'episode', seasonNumber: 2, episodeNumber: 8, runtimeMin: 57, state: null });
    expect(continueLabel(ep)).toBe('S2, E8 · 57m');
  });
  it('watched items are not "in progress"', () => {
    expect(isInProgress(makeItem({ state: state(100, 200, true) }))).toBe(false);
    expect(isInProgress(makeItem({ state: state(0, 200) }))).toBe(false);
    expect(isInProgress(makeItem({ state: state(100, 200) }))).toBe(true);
  });
  it('remaining seconds prefer state, then runtime', () => {
    expect(remainingSeconds(makeItem({ state: state(100, 400) }))).toBe(300);
    expect(remainingSeconds(makeItem({ runtimeMin: 10 }))).toBe(600);
    expect(remainingSeconds(makeItem({ runtimeMin: null }))).toBeNull();
  });
  it('play button label', () => {
    expect(playButtonLabel(makeItem({ state: state(4440, 6960) }))).toEqual({ verb: 'Resume', detail: '42m left' });
    expect(playButtonLabel(makeItem())).toEqual({ verb: 'Play', detail: '1h 56m' });
    expect(playButtonLabel(makeItem({ kind: 'episode', seasonNumber: 1, episodeNumber: 2, runtimeMin: 45 }))).toEqual({ verb: 'Play', detail: 'S1 E2 · 45m' });
    expect(playButtonLabel(null)).toEqual({ verb: 'Play', detail: '' });
  });
});

describe('misc formatters', () => {
  it('bytes and bitrates', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB');
    expect(formatBytes(null)).toBe('—');
    expect(formatBitrate(8_200_000)).toBe('8.2 Mbps');
    expect(formatBitrate(20_000_000)).toBe('20 Mbps');
    expect(formatBitrate(640_000)).toBe('640 kbps');
    expect(formatBitrate(0)).toBe('—');
  });
  it('relative time', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    expect(formatRelative('2026-01-01T11:59:50Z', now)).toBe('just now');
    expect(formatRelative('2026-01-01T11:30:00Z', now)).toBe('30m ago');
    expect(formatRelative('2026-01-01T09:00:00Z', now)).toBe('3h ago');
    expect(formatRelative('2025-12-29T12:00:00Z', now)).toBe('3d ago');
    expect(formatRelative(null, now)).toBe('');
  });
  it('plural + subtitles', () => {
    expect(plural(1, 'episode')).toBe('1 episode');
    expect(plural(3, 'episode')).toBe('3 episodes');
    expect(itemSubtitle(makeItem())).toBe('Film · 2016');
    expect(itemSubtitle(makeItem({ kind: 'episode', showTitle: 'Severance', seasonNumber: 1, episodeNumber: 3 }))).toBe('Severance · S1 E3');
    expect(itemSubtitle(makeItem({ kind: 'show', year: 2022, episodeCount: 19 }))).toBe('TV · 2022 · 19 episodes');
  });
});

describe('formatUntil', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  it('describes a future time', () => {
    expect(formatUntil('2026-01-08T12:00:00Z', now)).toBe('in 7 days');
    expect(formatUntil('2026-01-01T15:00:00Z', now)).toBe('in 3 hours');
    expect(formatUntil('2026-01-01T12:20:00Z', now)).toBe('in 20 minutes');
    expect(formatUntil('2026-01-01T12:00:30Z', now)).toBe('soon');
    expect(formatUntil('2026-01-01T11:00:00Z', now)).toBe('now');
    expect(formatUntil(null, now)).toBe('');
  });
});
