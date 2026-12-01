import { describe, expect, it } from 'vitest';
import type { SubtitleSyncStatus } from '@opex/shared';
import { CUE_PAD, cueCss, fpsForSpeed, padCueText, subtitleFpsChoices, syncSummary } from './subtitles';

const sync = (o: Partial<SubtitleSyncStatus>): SubtitleSyncStatus => ({
  state: 'done',
  files: 6,
  filesDone: 6,
  checked: 0,
  synced: 0,
  unsure: 0,
  kept: 0,
  skipped: 0,
  finishedAt: 1,
  ...o,
});

describe('syncSummary', () => {
  it('says what was lined up, left alone and kept', () => {
    expect(syncSummary(sync({ checked: 6, synced: 4, unsure: 2 }))).toBe('Lined up 4 of 6 subtitles. 2 were left as they were: no clear match with the speech.');
    expect(syncSummary(sync({ checked: 1, synced: 0, unsure: 1, kept: 1 }))).toBe('Lined up 0 of 1 subtitle. 1 was left as it was: no clear match with the speech. 1 kept its hand-set timing.');
    expect(syncSummary(sync({ checked: 3, synced: 3 }))).toBe('Lined up 3 of 3 subtitles.');
  });
  it('explains when nothing could be checked', () => {
    expect(syncSummary(sync({ kept: 2 }))).toBe('Nothing changed: all 2 subtitles have timing you set by hand.');
    expect(syncSummary(sync({ skipped: 6 }))).toMatch(/^No subtitle could be checked/);
  });
});

describe('subtitles timed for another frame rate', () => {
  it('offers the rates that drift against the video', () => {
    expect(subtitleFpsChoices(24000 / 1001).map((c) => c.label)).toEqual(['24 fps', '25 fps']);
    expect(subtitleFpsChoices(25).map((c) => c.label)).toEqual(['23.976 fps', '24 fps']);
    expect(subtitleFpsChoices(30000 / 1001).map((c) => c.label)).toEqual(['30 fps']);
    expect(subtitleFpsChoices(50)).toEqual([]);
    expect(subtitleFpsChoices(null)).toEqual([]);
  });

  it('reads a stored speed back as the rate it stands for', () => {
    const v = 24000 / 1001;
    expect(fpsForSpeed(25 / v, v)).toBe(25);
    expect(fpsForSpeed(1, v)).toBeNull();
    expect(fpsForSpeed(1.3, v)).toBeNull();
  });
});

const rules = (css: string) => css.split('\n');

describe('cueCss', () => {
  it('paints the chosen background once, on ::cue', () => {
    const css = cueCss('#v', 20, { background: 0.6 });
    expect(css).toContain('#v::cue{');
    expect(css).toContain('background-color:rgba(0,0,0,0.6)');
    expect(css).toContain('font-size:20px');
  });

  it('keeps the background close above and below the text', () => {
    const css = cueCss('#v', 20, { background: 0.6 });
    expect(css).not.toContain('outline');
    expect(css).toContain('line-height:1.25');
  });

  it('clears WebKit’s own cue box so the background is not doubled', () => {
    const css = cueCss('#v', 20, { background: 0.6 });
    expect(css).toContain('#v::-webkit-media-text-track-display{background-color:transparent!important}');
    expect(css).toContain('#v::-webkit-media-text-track-display-backdrop{background-color:transparent!important}');
  });

  it('keeps each WebKit pseudo-element in its own rule (one unknown selector voids a rule)', () => {
    for (const r of rules(cueCss('#v', 20, { background: 0.6 }))) expect(r.match(/::/g)).toHaveLength(1);
  });

  it('adds a shadow for readability when the background is faint, and clamps opacity', () => {
    expect(cueCss('#v', 20, { background: 0 })).toContain('text-shadow:0 1px 3px');
    expect(cueCss('#v', 20, { background: 0.8 })).toContain('text-shadow:none');
    expect(cueCss('#v', 20, { background: 3 })).toContain('rgba(0,0,0,1)');
  });
});

describe('cue style options', () => {
  it('applies font, colour, weight and edge', async () => {
    const { cueCss } = await import('./subtitles');
    const css = cueCss('#v', 20, { background: 0, font: 'serif', color: 'yellow', bold: true, edge: 'outline' });
    expect(css).toContain('font-family:Georgia');
    expect(css).toContain('color:#ffe14d');
    expect(css).toContain('font-weight:700');
    expect(css).toContain('text-shadow:-1px -1px 0 #000');
    expect(cueCss('#v', 20, { background: 0, edge: 'none' })).toContain('text-shadow:none');
  });
});

describe('shiftCues', () => {
  it('shifts from the original times, so repeated changes do not accumulate', async () => {
    const { shiftCues } = await import('./subtitles');
    const cues = [{ startTime: 10, endTime: 12 }, { startTime: 0.2, endTime: 1 }];
    const originals = new WeakMap<object, { start: number; end: number }>();
    shiftCues(cues, 1.5, originals);
    expect(cues[0]).toEqual({ startTime: 11.5, endTime: 13.5 });
    shiftCues(cues, -0.5, originals);
    expect(cues[0]).toEqual({ startTime: 9.5, endTime: 11.5 });
    expect(cues[1]).toEqual({ startTime: 0, endTime: 0.5 }); // never before 0
    shiftCues(cues, 0, originals);
    expect(cues[0]).toEqual({ startTime: 10, endTime: 12 });
  });
});

describe('fine subtitle size and height', () => {
  it('uses the fine scale once set, else the size step', async () => {
    const { cueScale } = await import('./subtitles');
    expect(cueScale({ size: 'large' })).toBe(1.25);
    expect(cueScale({ size: 'large', scale: 0.9 })).toBe(0.9);
  });
  it('places bottom cues at the chosen lift, raised as 12%, top on line 0', async () => {
    const { cuePlacement } = await import('./subtitles');
    expect(cuePlacement({ position: 'bottom' })).toEqual({ line: 'auto', snapToLines: true, lineAlign: 'start' });
    expect(cuePlacement({ position: 'bottom', lift: 20 })).toEqual({ line: 75, snapToLines: false, lineAlign: 'end' });
    expect(cuePlacement({ position: 'raised' })).toMatchObject({ line: 83, snapToLines: false });
    expect(cuePlacement({ position: 'top', lift: 20 })).toMatchObject({ line: 0, snapToLines: true });
  });

  it('keeps cues inside the visible picture when it is zoomed past the bars', async () => {
    const { cuePlacement } = await import('./subtitles');
    // Zoomed so only 12.8%…87.2% of the element shows.
    const view = { top: 12.8, bottom: 87.2 };
    expect(cuePlacement({ position: 'bottom' }, view)).toEqual({ line: 83.48, snapToLines: false, lineAlign: 'end' });
    expect(cuePlacement({ position: 'bottom', lift: 10 }, view).line).toBeCloseTo(87.2 - 15 * 0.744, 1);
    expect(cuePlacement({ position: 'top' }, view)).toEqual({ line: 14.29, snapToLines: false, lineAlign: 'start' });
  });
});

describe('padCueText', () => {
  it('puts room either side of every line, once', () => {
    const p = CUE_PAD;
    expect(padCueText('I mean, if ever\nI’ve been to one.')).toBe(`${p}I mean, if ever${p}\n${p}I’ve been to one.${p}`);
    expect(padCueText(padCueText('<i>Hi</i>'))).toBe(`${p}<i>Hi</i>${p}`);
    expect(padCueText('')).toBe('');
  });
});
