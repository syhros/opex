/**
 * Streaming fragmented-MP4 parser (ADR 0002).
 *
 * Feed it ffmpeg's stdout (`-f mp4 -movflags frag_keyframe+empty_moov+delay_moov+default_base_moof`).
 * It emits the init segment (ftyp+moov) once, then one event per fragment
 * (moof+mdat) with per-track timing parsed from tfhd/tfdt/trun.
 */

export interface TrackInfo {
  id: number;
  handler: string; // 'vide' | 'soun' | ...
  timescale: number;
  defaultSampleDuration: number;
  /**
   * Where presentation starts, in the track's timescale (the edit list's media_time): ffmpeg's
   * time 0. Usually just the first frame's own offset; much more when a stream-copy seek began
   * at an earlier keyframe and the frames before the requested point came out first.
   */
  editStart?: number;
}

export interface TrafTiming {
  trackId: number;
  baseDecodeTime: number;
  /** Composition offset of the first sample (B-frames), 0 if absent. */
  firstCto: number;
  /** Sum of sample durations in timescale units. */
  duration: number;
  sampleCount: number;
  /** Byte offset (within the moof buffer) of the tfdt baseMediaDecodeTime field, or -1. */
  tfdtOffset: number;
  tfdtVersion: number;
}

export interface Fragment {
  data: Buffer;
  trafs: TrafTiming[];
  /** Offset of the moof box within data (after any emsg/prft prefix). */
  moofOffset: number;
  /** Offset (within data) of the mfhd sequence_number field, or -1. */
  mfhdSeqOffset: number;
}

export interface Fmp4Handlers {
  onInit(init: Buffer, tracks: TrackInfo[]): void;
  onFragment(fragment: Fragment): void;
}

interface BoxHeader {
  type: string;
  size: number; // total size incl. header; 0 = to end
  headerSize: number;
}

function readBoxHeader(buf: Buffer, off: number): BoxHeader | null {
  if (buf.length - off < 8) return null;
  let size = buf.readUInt32BE(off);
  const type = buf.toString('latin1', off + 4, off + 8);
  let headerSize = 8;
  if (size === 1) {
    if (buf.length - off < 16) return null;
    size = Number(buf.readBigUInt64BE(off + 8));
    headerSize = 16;
  }
  return { type, size, headerSize };
}

/** Iterate child boxes of a container payload. */
function* children(buf: Buffer, start: number, end: number): Generator<{ type: string; start: number; end: number; payload: number }> {
  let off = start;
  while (off + 8 <= end) {
    const h = readBoxHeader(buf, off);
    if (!h) return;
    const size = h.size === 0 ? end - off : h.size;
    if (size < h.headerSize || off + size > end) return;
    yield { type: h.type, start: off, end: off + size, payload: off + h.headerSize };
    off += size;
  }
}

function find(buf: Buffer, start: number, end: number, type: string) {
  for (const c of children(buf, start, end)) if (c.type === type) return c;
  return null;
}

export function parseMoov(buf: Buffer, start: number, end: number): TrackInfo[] {
  const tracks: TrackInfo[] = [];
  const trexDefaults = new Map<number, number>();
  for (const c of children(buf, start, end)) {
    if (c.type === 'mvex') {
      for (const t of children(buf, c.payload, c.end)) {
        if (t.type === 'trex') {
          const p = t.payload + 4; // version+flags
          trexDefaults.set(buf.readUInt32BE(p), buf.readUInt32BE(p + 8));
        }
      }
    }
    if (c.type !== 'trak') continue;
    let id = 0;
    let handler = '';
    let timescale = 0;
    let editStart = 0;
    const edts = find(buf, c.payload, c.end, 'edts');
    const elst = edts ? find(buf, edts.payload, edts.end, 'elst') : null;
    if (elst) {
      const v = buf.readUInt8(elst.payload);
      const n = buf.readUInt32BE(elst.payload + 4);
      let p = elst.payload + 8;
      for (let i = 0; i < n && p + (v === 1 ? 20 : 12) <= elst.end; i++) {
        const mediaTime = v === 1 ? Number(buf.readBigInt64BE(p + 8)) : buf.readInt32BE(p + 4);
        p += v === 1 ? 20 : 12;
        if (mediaTime >= 0) {
          editStart = mediaTime; // the first edit that isn't an empty one
          break;
        }
      }
    }
    const tkhd = find(buf, c.payload, c.end, 'tkhd');
    if (tkhd) {
      const v = buf.readUInt8(tkhd.payload);
      id = buf.readUInt32BE(tkhd.payload + 4 + (v === 1 ? 16 : 8));
    }
    const mdia = find(buf, c.payload, c.end, 'mdia');
    if (mdia) {
      const mdhd = find(buf, mdia.payload, mdia.end, 'mdhd');
      if (mdhd) {
        const v = buf.readUInt8(mdhd.payload);
        timescale = buf.readUInt32BE(mdhd.payload + 4 + (v === 1 ? 16 : 8));
      }
      const hdlr = find(buf, mdia.payload, mdia.end, 'hdlr');
      if (hdlr) handler = buf.toString('latin1', hdlr.payload + 8, hdlr.payload + 12);
    }
    tracks.push({ id, handler, timescale, defaultSampleDuration: 0, editStart });
  }
  for (const t of tracks) t.defaultSampleDuration = trexDefaults.get(t.id) ?? 0;
  return tracks;
}

export function parseMoof(buf: Buffer, start: number, end: number, tracks: TrackInfo[]): TrafTiming[] {
  const out: TrafTiming[] = [];
  for (const traf of children(buf, start, end)) {
    if (traf.type !== 'traf') continue;
    let trackId = 0;
    let defaultDuration = 0;
    let base = 0;
    let firstCto = 0;
    let duration = 0;
    let sampleCount = 0;
    let firstTrun = true;
    let tfdtOffset = -1;
    let tfdtVersion = 0;
    for (const b of children(buf, traf.payload, traf.end)) {
      const p = b.payload;
      if (b.type === 'tfhd') {
        const flags = buf.readUInt32BE(p) & 0xffffff;
        trackId = buf.readUInt32BE(p + 4);
        let q = p + 8;
        if (flags & 0x01) q += 8; // base_data_offset
        if (flags & 0x02) q += 4; // sample_description_index
        if (flags & 0x08) defaultDuration = buf.readUInt32BE(q);
        if (!(flags & 0x08)) {
          defaultDuration = tracks.find((t) => t.id === trackId)?.defaultSampleDuration ?? 0;
        }
      } else if (b.type === 'tfdt') {
        const v = buf.readUInt8(p);
        base = v === 1 ? Number(buf.readBigUInt64BE(p + 4)) : buf.readUInt32BE(p + 4);
        tfdtOffset = p + 4;
        tfdtVersion = v;
      } else if (b.type === 'trun') {
        const v = buf.readUInt8(p);
        const flags = buf.readUInt32BE(p) & 0xffffff;
        const count = buf.readUInt32BE(p + 4);
        let q = p + 8;
        if (flags & 0x001) q += 4; // data_offset
        if (flags & 0x004) q += 4; // first_sample_flags
        for (let i = 0; i < count; i++) {
          let d = defaultDuration;
          if (flags & 0x100) {
            d = buf.readUInt32BE(q);
            q += 4;
          }
          if (flags & 0x200) q += 4; // size
          if (flags & 0x400) q += 4; // flags
          if (flags & 0x800) {
            const cto = v === 0 ? buf.readUInt32BE(q) : buf.readInt32BE(q);
            if (i === 0 && firstTrun) firstCto = cto;
            q += 4;
          }
          duration += d;
        }
        sampleCount += count;
        firstTrun = false;
      }
    }
    out.push({ trackId, baseDecodeTime: base, firstCto, duration, sampleCount, tfdtOffset, tfdtVersion });
  }
  return out;
}

/** Incremental parser: push arbitrary chunks, get callbacks per complete box group. */
export class Fmp4Parser {
  private chunks: Buffer[] = [];
  private length = 0;
  private initParts: Buffer[] = [];
  private initDone = false;
  private tracks: TrackInfo[] = [];
  private pendingMoof: { buf: Buffer; trafs: TrafTiming[]; mfhdSeqOffset: number } | null = null;
  private prefix: Buffer[] = [];

  constructor(private readonly handlers: Fmp4Handlers) {}

  get trackInfo(): TrackInfo[] {
    return this.tracks;
  }

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.length += chunk.length;
    this.drain();
  }

  private peek(n: number): Buffer | null {
    if (this.length < n) return null;
    if (this.chunks[0]!.length >= n) return this.chunks[0]!.subarray(0, n);
    const b = Buffer.concat(this.chunks);
    this.chunks = [b];
    return b.subarray(0, n);
  }

  private take(n: number): Buffer {
    const b = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const out = b.subarray(0, n);
    const rest = b.subarray(n);
    this.chunks = rest.length ? [rest] : [];
    this.length -= n;
    return Buffer.from(out); // copy so the big buffer can be released
  }

  private drain(): void {
    for (;;) {
      const head = this.peek(16) ?? this.peek(8);
      if (!head) return;
      const h = readBoxHeader(head, 0);
      if (!h) return;
      if (h.size === 0) return; // box to end of stream: unsupported for live parsing
      if (this.length < h.size) return;
      const box = this.take(h.size);
      this.onBox(h.type, box, h.headerSize);
    }
  }

  private onBox(type: string, box: Buffer, headerSize: number): void {
    if (!this.initDone) {
      if (type === 'moov') {
        this.initParts.push(box);
        this.tracks = parseMoov(box, headerSize, box.length);
        this.initDone = true;
        this.handlers.onInit(Buffer.concat(this.initParts), this.tracks);
        this.initParts = [];
      } else if (type === 'ftyp' || type === 'free' || type === 'uuid') {
        this.initParts.push(box);
      }
      return;
    }
    if (type === 'moof') {
      const mfhd = find(box, headerSize, box.length, 'mfhd');
      this.pendingMoof = {
        buf: box,
        trafs: parseMoof(box, headerSize, box.length, this.tracks),
        mfhdSeqOffset: mfhd ? mfhd.payload + 4 : -1,
      };
      return;
    }
    if (type === 'mdat' && this.pendingMoof) {
      const moofOffset = this.prefix.reduce((n, b) => n + b.length, 0);
      const data = Buffer.concat([...this.prefix, this.pendingMoof.buf, box]);
      const trafs = this.pendingMoof.trafs.map((t) => ({
        ...t,
        tfdtOffset: t.tfdtOffset >= 0 ? t.tfdtOffset + moofOffset : -1,
      }));
      const mfhd = this.pendingMoof.mfhdSeqOffset;
      this.pendingMoof = null;
      this.prefix = [];
      this.handlers.onFragment({ data, trafs, moofOffset, mfhdSeqOffset: mfhd >= 0 ? mfhd + moofOffset : -1 });
      return;
    }
    // styp/sidx/prft/emsg etc. — keep emsg/prft in front of the next fragment, drop the rest.
    if (type === 'emsg' || type === 'prft') this.prefix.push(box);
  }
}

/** Presentation start (seconds) of a fragment for a track, or null if absent. */
export function fragmentPts(f: Fragment, track: TrackInfo): number | null {
  const t = f.trafs.find((x) => x.trackId === track.id);
  if (!t || !track.timescale) return null;
  return (t.baseDecodeTime + t.firstCto) / track.timescale;
}

/** Shift every traf's tfdt by a per-track offset (timescale units) and set mfhd's sequence number. */
export function rewriteFragment(f: Fragment, offsets: Map<number, number>, sequence: number): boolean {
  let ok = true;
  for (const t of f.trafs) {
    const off = offsets.get(t.trackId);
    if (off === undefined || t.tfdtOffset < 0) continue;
    const next = t.baseDecodeTime + off;
    if (next < 0) {
      ok = false;
      continue;
    }
    if (t.tfdtVersion === 1) f.data.writeBigUInt64BE(BigInt(Math.round(next)), t.tfdtOffset);
    else if (next <= 0xffffffff) f.data.writeUInt32BE(Math.round(next), t.tfdtOffset);
    else ok = false;
    t.baseDecodeTime = next;
  }
  if (f.mfhdSeqOffset >= 0) f.data.writeUInt32BE(sequence >>> 0, f.mfhdSeqOffset);
  return ok;
}
