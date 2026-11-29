/**
 * Minimal HDMV PGS (Blu-ray "Presentation Graphic Stream", `.sup`) writer.
 *
 * ffmpeg can decode PGS but has no encoder, so the fixture generator writes the
 * segments itself. Layout of every segment (all integers big-endian):
 *
 *   "PG" | PTS u32 (90 kHz) | DTS u32 | type u8 | size u16 | payload
 *
 * A display set is PCS (0x16), WDS (0x17), PDS (0x14), ODS (0x15)..., END (0x80).
 * A "clear" display set is PCS with zero composition objects, WDS, END.
 *
 * Text is rendered with a built-in 5x7 pixel font (no font files), scaled up,
 * into a 1-bit bitmap (palette entry 0 = transparent, 1 = opaque white) and
 * stored with the HDMV run-length encoding.
 */

export const SEG_PCS = 0x16;
export const SEG_WDS = 0x17;
export const SEG_PDS = 0x14;
export const SEG_ODS = 0x15;
export const SEG_END = 0x80;

const MAX_SEGMENT_PAYLOAD = 0xffff;
const PTS_CLOCK = 90_000;

export interface SupCue {
  /** Start time in seconds. */
  start: number;
  /** End time in seconds (an empty "clear" display set is written here). */
  end: number;
  text: string;
}

export interface SupOptions {
  /** Video canvas, default 1920x1080. */
  width?: number;
  height?: number;
  /** Pixel scale of the 5x7 font, default 8 (40x56 px per glyph). */
  scale?: number;
  /** Gap between the bitmap and the bottom edge of the canvas, default 80 px. */
  marginBottom?: number;
}

export interface Bitmap {
  width: number;
  height: number;
  /** One palette index per pixel, row-major. */
  pixels: Uint8Array;
}

export interface Segment {
  pts: number;
  dts: number;
  type: number;
  payload: Buffer;
}

// ---------------------------------------------------------------------------
// 5x7 pixel font
// ---------------------------------------------------------------------------

const GLYPH_W = 5;
const GLYPH_H = 7;

// prettier-ignore
const FONT: Record<string, readonly string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '#.#.#', '.#.#.'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ',': ['.....', '.....', '.....', '.....', '.##..', '..#..', '.#...'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  "'": ['..#..', '..#..', '.#...', '.....', '.....', '.....', '.....'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
};

/**
 * Render `text` into a 1-bit bitmap (values 0/1) using the built-in font.
 * Unknown characters render as '?'. A transparent `padding` border is added.
 */
export function renderText(text: string, scale = 8, padding = scale): Bitmap {
  const chars = [...text.toUpperCase()];
  const advance = (GLYPH_W + 1) * scale; // one blank column between glyphs
  const inkWidth = chars.length === 0 ? scale : chars.length * advance - scale;
  const width = inkWidth + padding * 2;
  const height = GLYPH_H * scale + padding * 2;
  const pixels = new Uint8Array(width * height);
  chars.forEach((ch, i) => {
    const glyph = FONT[ch] ?? FONT['?']!;
    const ox = padding + i * advance;
    for (let gy = 0; gy < GLYPH_H; gy++) {
      const row = glyph[gy]!;
      for (let gx = 0; gx < GLYPH_W; gx++) {
        if (row[gx] !== '#') continue;
        for (let sy = 0; sy < scale; sy++) {
          const y = padding + gy * scale + sy;
          const start = y * width + ox + gx * scale;
          pixels.fill(1, start, start + scale);
        }
      }
    }
  });
  return { width, height, pixels };
}

// ---------------------------------------------------------------------------
// HDMV run-length encoding
// ---------------------------------------------------------------------------

/**
 * Encode palette indices with the HDMV PGS RLE:
 *   CCCCCCCC                              1 pixel of colour C (C != 0)
 *   00000000 00LLLLLL                     L (1-63) pixels of colour 0
 *   00000000 01LLLLLL LLLLLLLL            L (64-16383) pixels of colour 0
 *   00000000 10LLLLLL CCCCCCCC            L (3-63) pixels of colour C
 *   00000000 11LLLLLL LLLLLLLL CCCCCCCC   L (64-16383) pixels of colour C
 *   00000000 00000000                     end of line
 */
export function encodeRle(bitmap: Bitmap): Buffer {
  const { width, height, pixels } = bitmap;
  if (pixels.length !== width * height) throw new Error('bitmap size mismatch');
  const out: number[] = [];
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let x = 0;
    while (x < width) {
      const colour = pixels[row + x]!;
      let run = 1;
      while (x + run < width && run < 16383 && pixels[row + x + run] === colour) run++;
      if (colour === 0) {
        if (run < 64) out.push(0, run);
        else out.push(0, 0x40 | (run >> 8), run & 0xff);
      } else if (run < 3) {
        for (let i = 0; i < run; i++) out.push(colour);
      } else if (run < 64) {
        out.push(0, 0x80 | run, colour);
      } else {
        out.push(0, 0xc0 | (run >> 8), run & 0xff, colour);
      }
      x += run;
    }
    out.push(0, 0);
  }
  return Buffer.from(out);
}

/** Inverse of {@link encodeRle}. Throws on malformed data. */
export function decodeRle(data: Buffer, width: number, height: number): Bitmap {
  const pixels = new Uint8Array(width * height);
  let i = 0;
  for (let y = 0; y < height; y++) {
    let x = 0;
    for (;;) {
      if (i >= data.length) throw new Error(`RLE truncated at line ${y}`);
      const b = data[i++]!;
      let run: number;
      let colour: number;
      if (b !== 0) {
        run = 1;
        colour = b;
      } else {
        const flags = data[i++]!;
        if (flags === 0) break; // end of line
        const long = (flags & 0x40) !== 0;
        run = long ? ((flags & 0x3f) << 8) | data[i++]! : flags & 0x3f;
        colour = flags & 0x80 ? data[i++]! : 0;
      }
      if (x + run > width) throw new Error(`RLE overruns line ${y}`);
      pixels.fill(colour, y * width + x, y * width + x + run);
      x += run;
    }
    if (x !== width) throw new Error(`RLE line ${y} has ${x} px, expected ${width}`);
  }
  if (i !== data.length) throw new Error(`RLE has ${data.length - i} trailing bytes`);
  return { width, height, pixels };
}

// ---------------------------------------------------------------------------
// Segments
// ---------------------------------------------------------------------------

function segment(type: number, pts: number, payload: Buffer): Buffer {
  if (payload.length > MAX_SEGMENT_PAYLOAD) throw new Error('segment payload too large');
  const header = Buffer.alloc(13);
  header.write('PG', 0, 'latin1');
  header.writeUInt32BE(pts >>> 0, 2);
  header.writeUInt32BE(0, 6); // DTS: 0 means "unset" for ffmpeg and most tools
  header.writeUInt8(type, 10);
  header.writeUInt16BE(payload.length, 11);
  return Buffer.concat([header, payload]);
}

interface Placement {
  x: number;
  y: number;
  width: number;
  height: number;
}

const COMPOSITION_EPOCH_START = 0x80;
const COMPOSITION_NORMAL = 0x00;

function pcs(
  canvasW: number,
  canvasH: number,
  compositionNumber: number,
  state: number,
  object: Placement | null,
): Buffer {
  const b = Buffer.alloc(11 + (object ? 8 : 0));
  b.writeUInt16BE(canvasW, 0);
  b.writeUInt16BE(canvasH, 2);
  b.writeUInt8(0x10, 4); // frame rate (always 0x10)
  b.writeUInt16BE(compositionNumber & 0xffff, 5);
  b.writeUInt8(state, 7);
  b.writeUInt8(0x00, 8); // palette update flag
  b.writeUInt8(0, 9); // palette id
  b.writeUInt8(object ? 1 : 0, 10); // number of composition objects
  if (object) {
    b.writeUInt16BE(0, 11); // object id
    b.writeUInt8(0, 13); // window id
    b.writeUInt8(0x00, 14); // not cropped
    b.writeUInt16BE(object.x, 15);
    b.writeUInt16BE(object.y, 17);
  }
  return b;
}

function wds(win: Placement): Buffer {
  const b = Buffer.alloc(10);
  b.writeUInt8(1, 0); // number of windows
  b.writeUInt8(0, 1); // window id
  b.writeUInt16BE(win.x, 2);
  b.writeUInt16BE(win.y, 4);
  b.writeUInt16BE(win.width, 6);
  b.writeUInt16BE(win.height, 8);
  return b;
}

function pds(): Buffer {
  // palette id, version, then entries of (id, Y, Cr, Cb, alpha). BT.709 limited range.
  return Buffer.from([0, 0, 0, 16, 128, 128, 0, 1, 235, 128, 128, 255]);
}

/** ODS payloads for one object, fragmented if the RLE does not fit one segment. */
function odsPayloads(bitmap: Bitmap): Buffer[] {
  const rle = encodeRle(bitmap);
  const firstRoom = MAX_SEGMENT_PAYLOAD - 11;
  const nextRoom = MAX_SEGMENT_PAYLOAD - 4;
  const chunks: Buffer[] = [rle.subarray(0, firstRoom)];
  for (let off = firstRoom; off < rle.length; off += nextRoom) {
    chunks.push(rle.subarray(off, off + nextRoom));
  }
  return chunks.map((chunk, i) => {
    const first = i === 0;
    const last = i === chunks.length - 1;
    const head = Buffer.alloc(first ? 11 : 4);
    head.writeUInt16BE(0, 0); // object id
    head.writeUInt8(0, 2); // object version
    head.writeUInt8((first ? 0x80 : 0) | (last ? 0x40 : 0), 3);
    if (first) {
      head.writeUIntBE(rle.length + 4, 4, 3); // data length incl. width + height
      head.writeUInt16BE(bitmap.width, 7);
      head.writeUInt16BE(bitmap.height, 9);
    }
    return Buffer.concat([head, chunk]);
  });
}

/**
 * Build a `.sup` file: for each cue a full display set (epoch start) showing the
 * rendered text bottom-centre at `start`, then an empty display set at `end`.
 */
export function writeSup(cues: readonly SupCue[], opts: SupOptions = {}): Buffer {
  const canvasW = opts.width ?? 1920;
  const canvasH = opts.height ?? 1080;
  const scale = opts.scale ?? 8;
  const marginBottom = opts.marginBottom ?? 80;
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const parts: Buffer[] = [];
  let composition = 0;

  sorted.forEach((cue, idx) => {
    if (!(cue.end > cue.start)) throw new Error(`cue "${cue.text}" ends before it starts`);
    const bitmap = renderText(cue.text, scale);
    if (bitmap.width > canvasW || bitmap.height > canvasH) {
      throw new Error(`cue "${cue.text}" does not fit the ${canvasW}x${canvasH} canvas`);
    }
    const place: Placement = {
      x: Math.floor((canvasW - bitmap.width) / 2),
      y: Math.max(0, canvasH - marginBottom - bitmap.height),
      width: bitmap.width,
      height: bitmap.height,
    };
    const startPts = Math.round(cue.start * PTS_CLOCK);
    const endPts = Math.round(cue.end * PTS_CLOCK);

    parts.push(
      segment(
        SEG_PCS,
        startPts,
        pcs(canvasW, canvasH, composition++, COMPOSITION_EPOCH_START, place),
      ),
      segment(SEG_WDS, startPts, wds(place)),
      segment(SEG_PDS, startPts, pds()),
      ...odsPayloads(bitmap).map((p) => segment(SEG_ODS, startPts, p)),
      segment(SEG_END, startPts, Buffer.alloc(0)),
    );

    const next = sorted[idx + 1];
    if (!next || next.start > cue.end) {
      parts.push(
        segment(SEG_PCS, endPts, pcs(canvasW, canvasH, composition++, COMPOSITION_NORMAL, null)),
        segment(SEG_WDS, endPts, wds(place)),
        segment(SEG_END, endPts, Buffer.alloc(0)),
      );
    }
  });
  return Buffer.concat(parts);
}

/**
 * Cues "PGS 1", "PGS 2", ... every `interval` seconds from `offset`, each shown
 * for `show` seconds (same timing as the text fixtures: 0.5-4.5, 5.5-9.5, ...).
 */
export function periodicCues(
  durationSec: number,
  {
    interval = 5,
    show = 4,
    offset = 0.5,
    label = 'PGS',
  }: { interval?: number; show?: number; offset?: number; label?: string } = {},
): SupCue[] {
  const cues: SupCue[] = [];
  for (let i = 0; offset + i * interval + show <= durationSec; i++) {
    const start = offset + i * interval;
    cues.push({ start, end: start + show, text: `${label} ${i + 1}` });
  }
  return cues;
}

/** Split a `.sup` buffer into segments (validates magic bytes and sizes). */
export function parseSup(buf: Buffer): Segment[] {
  const out: Segment[] = [];
  let off = 0;
  while (off < buf.length) {
    if (off + 13 > buf.length) throw new Error(`truncated segment header at ${off}`);
    if (buf.toString('latin1', off, off + 2) !== 'PG') throw new Error(`bad magic at ${off}`);
    const size = buf.readUInt16BE(off + 11);
    if (off + 13 + size > buf.length) throw new Error(`truncated segment payload at ${off}`);
    out.push({
      pts: buf.readUInt32BE(off + 2),
      dts: buf.readUInt32BE(off + 6),
      type: buf.readUInt8(off + 10),
      payload: buf.subarray(off + 13, off + 13 + size),
    });
    off += 13 + size;
  }
  return out;
}
