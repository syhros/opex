/**
 * Which images opex hands to sharp (libvips). sharp picks a decoder from the file's own bytes,
 * not its name, so an "upload.jpg" could really be an SVG (librsvg), a HEIC (libheif), a TIFF
 * or a PDF, all large parsers with a history of memory-safety bugs. Anything a person or a
 * download can supply is checked here first, by its first bytes, and only the formats opex
 * actually needs get through.
 */
import fs from 'node:fs';

export type SafeImageFormat = 'jpeg' | 'png' | 'gif' | 'webp' | 'avif';

/** Decoding stops past this many pixels (sharp's default is 268 M, about 1 GB of memory). */
export const MAX_INPUT_PIXELS = 50_000_000;

/** Options for every sharp() call on an image from outside opex. */
export const SHARP_INPUT = { limitInputPixels: MAX_INPUT_PIXELS } as const;

export function sniffImage(head: Buffer): SafeImageFormat | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.subarray(0, 6).toString('latin1'))) return 'gif';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  // ISO-BMFF: AVIF only (its major brand), not HEIC, which goes to libheif's HEVC decoder.
  if (head.length >= 12 && head.subarray(4, 8).toString('latin1') === 'ftyp' && /^avi[fs]$/.test(head.subarray(8, 12).toString('latin1'))) return 'avif';
  return null;
}

export function sniffImageFile(file: string): SafeImageFormat | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    return sniffImage(head.subarray(0, n));
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}
