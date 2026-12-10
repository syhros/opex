/**
 * Keyframe index extraction for remux segment planning (ADR 0002).
 *
 * - Matroska/WebM: parse the Cues element (located via SeekHead) for the
 *   video track. mkvmerge and ffmpeg write a cue per video keyframe.
 * - MP4/MOV: parse moov → video trak → stss (sync samples) + stts (+ctts).
 * - Fallback: `ffprobe -show_entries packet=pts_time,flags` (demux only) for
 *   files under 4 GB.
 *
 * Returns keyframe presentation times in seconds relative to the file's
 * start, sorted ascending, or null when no index can be built.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { guardedInput } from './inputGuard';

const MAX_FFPROBE_FALLBACK_BYTES = 4 * 1024 ** 3;

export async function extractKeyframes(
  filePath: string,
  durationS: number,
  ffprobePath: string,
  signal?: AbortSignal,
): Promise<number[] | null> {
  let fh: fs.FileHandle | null = null;
  try {
    fh = await fs.open(filePath, 'r');
    const stat = await fh.stat();
    const head = Buffer.alloc(Math.min(64, stat.size));
    await fh.read(head, 0, head.length, 0);
    let kf: number[] | null = null;
    if (head.readUInt32BE(0) === 0x1a45dfa3) {
      kf = await matroskaKeyframes(fh, stat.size);
    } else if (head.length >= 8 && ['ftyp', 'moov', 'free', 'mdat', 'wide'].includes(head.toString('latin1', 4, 8))) {
      kf = await mp4Keyframes(fh, stat.size);
    }
    if (!kf || kf.length < 2) {
      if (stat.size <= MAX_FFPROBE_FALLBACK_BYTES) kf = await ffprobeKeyframes(filePath, ffprobePath, signal);
    }
    if (!kf || kf.length === 0) return null;
    return sanitize(kf, durationS);
  } catch {
    return null;
  } finally {
    await fh?.close();
  }
}

function sanitize(kf: number[], durationS: number): number[] {
  const out = [...new Set(kf.map((k) => Math.round(k * 1000) / 1000))]
    .filter((k) => k >= 0 && (durationS <= 0 || k < durationS))
    .sort((a, b) => a - b);
  return out;
}

// ── Matroska ──────────────────────────────────────────────────────────────

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  Cluster: 0x1f43b675,
} as const;

interface Vint {
  value: number;
  length: number;
  unknown: boolean;
}

/** Element ID: keep the length marker bits. */
export function readId(buf: Buffer, off: number): Vint | null {
  const first = buf[off];
  if (first === undefined || first === 0) return null;
  const len = Math.clz32(first) - 23; // leading zeros within the byte + 1
  if (len < 1 || len > 4 || off + len > buf.length) return null;
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[off + i]!;
  return { value: v, length: len, unknown: false };
}

/** Element data size: strip the marker; all-ones = unknown size. */
export function readSize(buf: Buffer, off: number): Vint | null {
  const first = buf[off];
  if (first === undefined || first === 0) return null;
  const len = Math.clz32(first) - 23;
  if (len < 1 || len > 8 || off + len > buf.length) return null;
  let v = first & (0xff >> len);
  let allOnes = v === 0xff >> len;
  for (let i = 1; i < len; i++) {
    const b = buf[off + i]!;
    if (b !== 0xff) allOnes = false;
    v = v * 256 + b;
  }
  return { value: v, length: len, unknown: allOnes };
}

function readUint(buf: Buffer, off: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[off + i]!;
  return v;
}

interface El {
  id: number;
  dataStart: number;
  size: number;
  unknown: boolean;
}

function* elements(buf: Buffer, start: number, end: number): Generator<El> {
  let off = start;
  while (off < end) {
    const id = readId(buf, off);
    if (!id) return;
    const size = readSize(buf, off + id.length);
    if (!size) return;
    const dataStart = off + id.length + size.length;
    yield { id: id.value, dataStart, size: size.value, unknown: size.unknown };
    if (size.unknown) return;
    off = dataStart + size.value;
  }
}

async function readAt(fh: fs.FileHandle, pos: number, len: number): Promise<Buffer> {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  return b.subarray(0, bytesRead);
}

async function matroskaKeyframes(fh: fs.FileHandle, fileSize: number): Promise<number[] | null> {
  const head = await readAt(fh, 0, Math.min(fileSize, 256 * 1024));
  // EBML header element, then Segment.
  const ebml = elements(head, 0, head.length).next().value as El | undefined;
  if (!ebml || ebml.id !== ID.EBML) return null;
  const segHdrOff = ebml.dataStart + ebml.size;
  const segId = readId(head, segHdrOff);
  if (!segId || segId.value !== ID.Segment) return null;
  const segSize = readSize(head, segHdrOff + segId.length);
  if (!segSize) return null;
  const segData = segHdrOff + segId.length + segSize.length;
  const segEnd = segSize.unknown ? fileSize : Math.min(fileSize, segData + segSize.value);

  const positions: Partial<Record<number, number>> = {};
  let timestampScale = 1_000_000;
  let videoTrack: number | null = null;

  // Walk top-level children inside the head buffer (SeekHead/Info/Tracks are usually here).
  let off = segData;
  while (off < head.length) {
    const id = readId(head, off);
    if (!id) break;
    const size = readSize(head, off + id.length);
    if (!size) break;
    const dataStart = off + id.length + size.length;
    const end = dataStart + size.value;
    if (id.value === ID.Cluster || size.unknown) break;
    if (end > head.length) {
      // Element extends past our buffer; record its position and stop walking.
      positions[id.value] ??= off - segData;
      break;
    }
    if (id.value === ID.SeekHead) {
      for (const seek of elements(head, dataStart, end)) {
        if (seek.id !== ID.Seek) continue;
        let sid = 0;
        let spos = -1;
        for (const f of elements(head, seek.dataStart, seek.dataStart + seek.size)) {
          if (f.id === ID.SeekID) sid = readUint(head, f.dataStart, f.size);
          if (f.id === ID.SeekPosition) spos = readUint(head, f.dataStart, f.size);
        }
        if (sid && spos >= 0) positions[sid] ??= spos;
      }
    } else if (id.value === ID.Info) {
      for (const f of elements(head, dataStart, end)) {
        if (f.id === ID.TimestampScale) timestampScale = readUint(head, f.dataStart, f.size);
      }
    } else if (id.value === ID.Tracks) {
      videoTrack = parseTracks(head, dataStart, end) ?? videoTrack;
    }
    off = end;
  }

  if (videoTrack === null && positions[ID.Tracks] !== undefined) {
    const el = await readElementAt(fh, segData + positions[ID.Tracks]!, segEnd);
    if (el) videoTrack = parseTracks(el.buf, el.dataStart, el.buf.length);
  }
  if (positions[ID.Info] !== undefined && timestampScale === 1_000_000) {
    const el = await readElementAt(fh, segData + positions[ID.Info]!, segEnd);
    if (el) {
      for (const f of elements(el.buf, el.dataStart, el.buf.length)) {
        if (f.id === ID.TimestampScale) timestampScale = readUint(el.buf, f.dataStart, f.size);
      }
    }
  }
  if (videoTrack === null) return null;
  const cuesPos = positions[ID.Cues];
  if (cuesPos === undefined) return null;
  const cues = await readElementAt(fh, segData + cuesPos, segEnd, 64 * 1024 * 1024);
  if (!cues || cues.id !== ID.Cues) return null;

  const times: number[] = [];
  for (const cp of elements(cues.buf, cues.dataStart, cues.buf.length)) {
    if (cp.id !== ID.CuePoint) continue;
    let t = -1;
    let forVideo = false;
    for (const f of elements(cues.buf, cp.dataStart, cp.dataStart + cp.size)) {
      if (f.id === ID.CueTime) t = readUint(cues.buf, f.dataStart, f.size);
      if (f.id === ID.CueTrackPositions) {
        for (const g of elements(cues.buf, f.dataStart, f.dataStart + f.size)) {
          if (g.id === ID.CueTrack && readUint(cues.buf, g.dataStart, g.size) === videoTrack) forVideo = true;
        }
      }
    }
    if (t >= 0 && forVideo) times.push((t * timestampScale) / 1e9);
  }
  return times;
}

function parseTracks(buf: Buffer, start: number, end: number): number | null {
  for (const te of elements(buf, start, end)) {
    if (te.id !== ID.TrackEntry) continue;
    let num = 0;
    let type = 0;
    for (const f of elements(buf, te.dataStart, te.dataStart + te.size)) {
      if (f.id === ID.TrackNumber) num = readUint(buf, f.dataStart, f.size);
      if (f.id === ID.TrackType) type = readUint(buf, f.dataStart, f.size);
    }
    if (type === 1 && num > 0) return num;
  }
  return null;
}

async function readElementAt(
  fh: fs.FileHandle,
  pos: number,
  limit: number,
  maxSize = 16 * 1024 * 1024,
): Promise<{ id: number; buf: Buffer; dataStart: number } | null> {
  const hdr = await readAt(fh, pos, 16);
  const id = readId(hdr, 0);
  if (!id) return null;
  const size = readSize(hdr, id.length);
  if (!size || size.unknown || size.value > maxSize) return null;
  const total = id.length + size.length + size.value;
  if (pos + total > limit + 16) return null;
  const buf = await readAt(fh, pos, total);
  return { id: id.value, buf, dataStart: id.length + size.length };
}

// ── MP4 ───────────────────────────────────────────────────────────────────

interface Mp4Box {
  type: string;
  start: number;
  end: number;
  payload: number;
}

function* mp4Boxes(buf: Buffer, start: number, end: number): Generator<Mp4Box> {
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    let hdr = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) size = end - off;
    if (size < hdr || off + size > end) return;
    yield { type, start: off, end: off + size, payload: off + hdr };
    off += size;
  }
}

async function mp4Keyframes(fh: fs.FileHandle, fileSize: number): Promise<number[] | null> {
  // Find moov at top level by walking box headers.
  let off = 0;
  let moov: Buffer | null = null;
  while (off + 8 <= fileSize) {
    const h = await readAt(fh, off, 16);
    if (h.length < 8) break;
    let size = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    if (size === 1) size = Number(h.readBigUInt64BE(8));
    else if (size === 0) size = fileSize - off;
    if (size < 8) break;
    if (type === 'moov') {
      if (size > 256 * 1024 * 1024) return null;
      moov = await readAt(fh, off, size);
      break;
    }
    off += size;
  }
  if (!moov) return null;
  for (const trak of mp4Boxes(moov, 8, moov.length)) {
    if (trak.type !== 'trak') continue;
    const mdia = [...mp4Boxes(moov, trak.payload, trak.end)].find((b) => b.type === 'mdia');
    if (!mdia) continue;
    const kids = [...mp4Boxes(moov, mdia.payload, mdia.end)];
    const hdlr = kids.find((b) => b.type === 'hdlr');
    if (!hdlr || moov.toString('latin1', hdlr.payload + 8, hdlr.payload + 12) !== 'vide') continue;
    const mdhd = kids.find((b) => b.type === 'mdhd');
    const minf = kids.find((b) => b.type === 'minf');
    if (!mdhd || !minf) continue;
    const v = moov.readUInt8(mdhd.payload);
    const timescale = moov.readUInt32BE(mdhd.payload + 4 + (v === 1 ? 16 : 8));
    const stbl = [...mp4Boxes(moov, minf.payload, minf.end)].find((b) => b.type === 'stbl');
    if (!stbl || !timescale) continue;
    const st = Object.fromEntries([...mp4Boxes(moov, stbl.payload, stbl.end)].map((b) => [b.type, b]));
    const stts = st.stts;
    if (!stts) return null;
    // Decode times per sample (1-based sample numbers).
    const sttsCount = moov.readUInt32BE(stts.payload + 4);
    const dts: number[] = [0];
    let t = 0;
    for (let i = 0; i < sttsCount; i++) {
      const p = stts.payload + 8 + i * 8;
      const n = moov.readUInt32BE(p);
      const d = moov.readUInt32BE(p + 4);
      for (let k = 0; k < n; k++) {
        dts.push(t);
        t += d;
      }
    }
    const cto: number[] = [];
    if (st.ctts) {
      const cv = moov.readUInt8(st.ctts.payload);
      const cn = moov.readUInt32BE(st.ctts.payload + 4);
      cto.push(0);
      for (let i = 0; i < cn; i++) {
        const p = st.ctts.payload + 8 + i * 8;
        const n = moov.readUInt32BE(p);
        const o = cv === 1 ? moov.readInt32BE(p + 4) : moov.readUInt32BE(p + 4);
        for (let k = 0; k < n; k++) cto.push(o);
      }
    }
    const pts = (s: number) => ((dts[s] ?? 0) + (cto[s] ?? 0)) / timescale;
    if (!st.stss) {
      // No stss: every sample is a sync sample (intra-only); sample every ~2s.
      const out: number[] = [];
      let last = -Infinity;
      for (let s = 1; s < dts.length; s++) {
        const p = pts(s);
        if (p - last >= 2) {
          out.push(p);
          last = p;
        }
      }
      return out;
    }
    const n = moov.readUInt32BE(st.stss.payload + 4);
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const s = moov.readUInt32BE(st.stss.payload + 8 + i * 4);
      out.push(pts(s));
    }
    // Edit lists shift presentation so the first frame shows at 0: normalise to the first sync sample.
    const base = out.length ? Math.min(...out.slice(0, 4)) : 0;
    return out.map((x) => x - base);
  }
  return null;
}

// ── ffprobe fallback ─────────────────────────────────────────────────────

/** Keyframe times shifted so the first is at 0 (a loop: a long film can have 100k+ entries). */
export function fromFirstKeyframe(times: readonly number[]): number[] {
  let start = Infinity;
  for (const t of times) if (t < start) start = t;
  const base = Math.max(start, 0);
  return times.map((x) => Math.max(0, x - base));
}

function ffprobeKeyframes(filePath: string, ffprobePath: string, signal?: AbortSignal): Promise<number[] | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const args = [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'packet=pts_time,flags',
      '-of',
      'csv=p=0',
      ...guardedInput(filePath),
    ];
    const p = spawn(ffprobePath, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const times: number[] = [];
    let rest = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), 120_000);
    const onAbort = () => p.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (chunk: string) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) {
        const [ts, flags] = line.split(',');
        if (flags?.includes('K') && ts && ts !== 'N/A') times.push(Number(ts));
      }
    });
    p.on('error', () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(null);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code !== 0 || times.length === 0) return resolve(null);
      resolve(fromFirstKeyframe(times));
    });
  });
}
