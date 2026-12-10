import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { encodeUpload } from '../src/metadata/artwork';
import { sniffImage } from '../src/metadata/imageFormat';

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

  it('only hands JPEG, PNG, GIF, WebP and AVIF to the decoder, whatever the file is called', async () => {
    const opts = { maxWidth: 100, maxHeight: 100, format: 'jpeg' } as const;
    // A real, valid SVG (librsvg), TIFF and a HEIC header (libheif): all refused before sharp sees them.
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const tiff = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).tiff().toBuffer();
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(32)]);
    for (const bad of [svg, tiff, heic]) await expect(encodeUpload(bad, opts)).rejects.toMatchObject({ statusCode: 400, code: 'invalid_image' });

    const make = sharp({ create: { width: 20, height: 10, channels: 3, background: '#c33' } });
    for (const good of [await make.clone().webp().toBuffer(), await make.clone().gif().toBuffer(), await make.clone().avif().toBuffer()]) {
      expect((await encodeUpload(good, opts)).width).toBe(20);
    }
    expect(sniffImage(await make.clone().avif().toBuffer())).toBe('avif');
  });
});
