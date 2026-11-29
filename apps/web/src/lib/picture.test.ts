import { describe, expect, it } from 'vitest';
import { cropTransform, pictureAspect, pictureModeLabel } from './picture';

const scope = { top: 0.128, bottom: 0.128, left: 0, right: 0 }; // 2.39:1 in a 16:9 frame
const uhd = { w: 3840, h: 2160 };

describe('pictureAspect', () => {
  it('measures the picture inside the bars', () => {
    expect(pictureAspect(uhd, scope)).toBeCloseTo(2.39, 2);
    expect(pictureAspect(uhd, null)).toBeCloseTo(1.78, 2);
  });
});

describe('cropTransform', () => {
  it('zooms a letterboxed scope film to fill a 21:9 screen without cutting the picture', () => {
    const t = cropTransform({ w: 3440, h: 1440 }, uhd, scope)!;
    // Contained: 2560×1440, picture 2560×1071 → limited by width: 3440 / 2560.
    expect(t.scale).toBeCloseTo(3440 / 2560, 3);
    expect(t.x).toBe(-0);
    expect(t.y).toBe(-0);
  });
  it('on a 16:9 screen the picture already fills the width: nothing to do', () => {
    expect(cropTransform({ w: 1920, h: 1080 }, uhd, scope)).toBeNull();
  });
  it('re-centres uneven bars and ignores videos without bars', () => {
    const t = cropTransform({ w: 3440, h: 1440 }, uhd, { top: 0.2, bottom: 0.1, left: 0, right: 0 })!;
    expect(t.y).toBeLessThan(0); // more bar at the top: the picture moves up
    expect(cropTransform({ w: 3440, h: 1440 }, uhd, { top: 0, bottom: 0, left: 0, right: 0 })).toBeNull();
    expect(cropTransform({ w: 3440, h: 1440 }, uhd, null)).toBeNull();
  });
});

describe('pictureModeLabel', () => {
  it('names the mode and the picture shape', () => {
    expect(pictureModeLabel('crop', uhd, scope)).toBe('Crop bars: 2.39:1 picture');
    expect(pictureModeLabel('crop', uhd, null)).toBe('Crop bars: none in this video');
    expect(pictureModeLabel('fill', uhd, scope)).toMatch(/Fill/);
  });
});
