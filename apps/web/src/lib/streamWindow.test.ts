import { describe, expect, it } from 'vitest';
import { DEFAULT_STREAM_SETTINGS, fitRect, HDR_PRESETS, hdrCurve, hdrTable, hdrWhiteNits, parseStreamSettings, pictureRects, shapeAspect, windowTarget } from './streamWindow';

describe('stream window', () => {
  it('reads saved settings and falls back to defaults for anything unknown', () => {
    expect(parseStreamSettings(null)).toEqual(DEFAULT_STREAM_SETTINGS);
    expect(parseStreamSettings('not json')).toEqual(DEFAULT_STREAM_SETTINGS);
    expect(parseStreamSettings(JSON.stringify({ shape: '21:9', size: 720, picture: 'crop', subtitles: false, sound: 'abc', lockShape: false }))).toEqual({
      shape: '21:9',
      size: 720,
      picture: 'crop',
      subtitles: false,
      sound: 'abc',
      lockShape: false,
      hdrLevel: 50,
      hdrLift: false,
    });
    expect(parseStreamSettings(JSON.stringify({ shape: '5:4', size: 999, picture: 'zoom', sound: '' }))).toEqual(DEFAULT_STREAM_SETTINGS);
  });

  it('works out the shape, following the film (bars cropped) for "Film"', () => {
    expect(shapeAspect('16:9', null)).toBeCloseTo(16 / 9);
    expect(shapeAspect('21:9', { w: 1920, h: 1080 })).toBeCloseTo(21 / 9);
    expect(shapeAspect('video', null)).toBeCloseTo(16 / 9);
    expect(shapeAspect('video', { w: 1920, h: 800 })).toBeCloseTo(2.4);
    // A scope film letterboxed in a 16:9 frame: 12% bars top and bottom.
    expect(shapeAspect('video', { w: 1920, h: 1080 }, { top: 0.12, bottom: 0.12, left: 0, right: 0 })).toBeCloseTo(1920 / (1080 * 0.76));
  });

  it('keeps a 16:9 stage inside a 21:9 window, black at the sides', () => {
    expect(fitRect({ w: 2520, h: 1080 }, 16 / 9)).toEqual({ x: 300, y: 0, w: 1920, h: 1080 });
    expect(fitRect({ w: 1280, h: 1000 }, 16 / 9)).toEqual({ x: 0, y: 140, w: 1280, h: 720 });
  });

  it('places the picture for fit, crop bars and fill', () => {
    const stage = { x: 0, y: 0, w: 1920, h: 1080 };
    const scope = { w: 1920, h: 800 };
    const fit = pictureRects(stage, scope, 'fit');
    expect(fit.dst).toEqual({ x: 0, y: 140, w: 1920, h: 800 });
    expect(fit.src).toEqual({ x: 0, y: 0, w: 1920, h: 800 });
    const fill = pictureRects(stage, scope, 'fill');
    expect(fill.dst).toEqual(stage);
    expect(fill.src.h).toBe(800);
    expect(fill.src.w).toBeCloseTo(800 * (16 / 9));
    expect(fill.src.x).toBeCloseTo((1920 - 800 * (16 / 9)) / 2);
    // Crop: a 4:3 frame with the picture pillarboxed inside (12.5% each side) fills the 16:9 stage better.
    const crop = pictureRects(stage, { w: 1440, h: 1080 }, 'crop', { top: 0, bottom: 0, left: 0.125, right: 0.125 });
    expect(crop.src).toEqual({ x: 180, y: 0, w: 1080, h: 1080 });
    expect(crop.dst).toEqual({ x: 420, y: 0, w: 1080, h: 1080 });
    // Styled subtitles stay laid out on the fitted frame.
    expect(crop.frame).toEqual({ x: 240, y: 0, w: 1440, h: 1080 });
    // No bars: crop is the same as fit.
    expect(pictureRects(stage, scope, 'crop', null).dst).toEqual(fit.dst);
  });

  it('sizes the window in real pixels and shrinks it to fit the screen', () => {
    // 1080p on a 150% display is 1280×720 CSS pixels.
    expect(windowTarget({ aspect: 16 / 9, heightPx: 1080, dpr: 1.5, chrome: { w: 16, h: 40 }, avail: { w: 2560, h: 1400 } })).toEqual({
      inner: { w: 1280, h: 720 },
      outer: { w: 1296, h: 760 },
    });
    // 1440p at 100% on a 1920×1040 screen: shrunk, still 16:9.
    const t = windowTarget({ aspect: 16 / 9, heightPx: 1440, dpr: 1, chrome: { w: 0, h: 40 }, avail: { w: 1920, h: 1040 } });
    expect(t.inner.h).toBe(1000);
    expect(t.inner.w).toBe(1778);
  });

  it('reads the old named HDR steps as slider positions', () => {
    expect(parseStreamSettings(JSON.stringify({ hdr: 'standard' }))).toMatchObject({ hdrLevel: 80, hdrLift: false });
    expect(parseStreamSettings(JSON.stringify({ hdr: 'obs' }))).toMatchObject({ hdrLevel: 18, hdrLift: true });
    expect(parseStreamSettings(JSON.stringify({ hdr: 'off' }))).toMatchObject({ hdrLevel: 0, hdrLift: false });
    expect(parseStreamSettings(JSON.stringify({ hdrLevel: 140, hdrLift: true }))).toMatchObject({ hdrLevel: 100, hdrLift: true });
  });

  it('slides the white point smoothly from Chrome’s 410 nits to 70', () => {
    expect(hdrWhiteNits(0)).toBeCloseTo(410);
    expect(hdrWhiteNits(100)).toBeCloseTo(70);
    expect(Math.round(hdrWhiteNits(HDR_PRESETS.standard))).toBe(100);
    expect(Math.abs(hdrWhiteNits(HDR_PRESETS.obs) - 300)).toBeLessThan(5);
    // Halfway sits between Off and Standard in brightness.
    expect(hdrWhiteNits(50)).toBeLessThan(hdrWhiteNits(0));
    expect(hdrWhiteNits(50)).toBeGreaterThan(hdrWhiteNits(HDR_PRESETS.standard));
  });

  it('brightens Chrome’s dark HDR picture back to normal SDR levels', () => {
    // Chrome's output for 50 / 100 / 203 nits (measured): 98, 135, 187 out of 255.
    const named = { off: [0, false], obs: [HDR_PRESETS.obs, true], standard: [HDR_PRESETS.standard, false], bright: [HDR_PRESETS.bright, false] } as const;
    const out = (look: keyof typeof named, code: number) => Math.round(hdrCurve(named[look][0], named[look][1], code / 255) * 255);
    // Standard puts 100 nits at (nearly) white and 50 nits where SDR has it (~188).
    expect(out('standard', 135)).toBeGreaterThanOrEqual(240);
    expect(out('standard', 98)).toBeGreaterThan(180);
    expect(out('standard', 98)).toBeLessThan(196);
    // Like OBS follows an OBS capture of the player (measured: 0 → 17, 12 → 28, 24 → 37, 44 → 52).
    expect(out('obs', 0)).toBeGreaterThanOrEqual(15);
    expect(out('obs', 0)).toBeLessThanOrEqual(19);
    expect(Math.abs(out('obs', 12) - 28)).toBeLessThanOrEqual(3);
    expect(Math.abs(out('obs', 24) - 37)).toBeLessThanOrEqual(3);
    expect(Math.abs(out('obs', 44) - 52)).toBeLessThanOrEqual(5);
    expect(out('obs', 98)).toBeLessThan(out('standard', 98));
    expect(out('off', 98)).toBe(98);
    // Black stays black, the curve only rises, and nothing clips before the very top.
    expect(out('bright', 0)).toBe(0);
    const vals = hdrTable(HDR_PRESETS.bright, false).split(' ').map(Number);
    expect(vals).toHaveLength(256);
    for (let i = 1; i < 256; i++) expect(vals[i]!).toBeGreaterThanOrEqual(vals[i - 1]!);
    expect(vals[200]!).toBeLessThan(1);
  });
});
