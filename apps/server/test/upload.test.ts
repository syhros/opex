import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { encodeUpload } from '../src/metadata/artwork';

const png = (w: number, h: number, alpha = 1) =>
  sharp({ create: { width: w, height: h, channels: 4, background: { r: 200, g: 40, b: 40, alpha } } }).png().toBuffer();

describe('encodeUpload (posters, logos, playlist covers)', () => {
  it('fits a JPEG inside the box without enlarging, on black', async () => {
    const out = await encodeUpload(await png(4000, 1000, 0.5), { maxWidth: 2000, maxHeight: 2000, format: 'jpeg', quality: 85 });
    expect([out.width, out.height]).toEqual([2000, 500]);
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.hasAlpha).toBe(false);
    expect(out.hash).toMatch(/^[0-9a-f]{32}$/);
    expect(out.blurhash.length).toBeGreaterThan(5);
    const small = await encodeUpload(await png(300, 200), { maxWidth: 2000, maxHeight: 2000, format: 'jpeg' });
    expect([small.width, small.height]).toEqual([300, 200]);
  });

  it('keeps transparency for PNG logos', async () => {
    const out = await encodeUpload(await png(3200, 800, 0), { maxWidth: 1600, maxHeight: 800, format: 'png' });
    expect([out.width, out.height]).toEqual([1600, 400]);
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe('png');
    expect(meta.hasAlpha).toBe(true);
  });

  it('refuses files that are not images', async () => {
    await expect(encodeUpload(Buffer.from('<svg onload=alert(1)>nope'), { maxWidth: 100, maxHeight: 100, format: 'jpeg' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_image',
    });
  });
});
