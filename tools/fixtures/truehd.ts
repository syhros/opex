/**
 * Minimal lossless Dolby TrueHD (MLP) encoder for 7.1 fixtures.
 *
 * ffmpeg's `truehd` encoder stops at 5.1, so a real 8-channel TrueHD track has to
 * be written by hand. The stream mirrors a Blu-ray 7.1 track: three substreams
 * carrying the 2ch, 5.1 and 7.1 presentations. Each substream is coded
 * independently (min_channel 0) with:
 *
 *  - a restart header + major sync every `majorSyncInterval` access units,
 *  - an 8-sample raw block after each restart (no filter state needed, so a
 *    decoder can start at any major sync, e.g. after a seek),
 *  - then a fixed 2nd-order FIR predictor (2·x[n-1] − x[n-2]) with raw LSB
 *    residuals (codebook 0), no matrixing, no Huffman coding.
 *
 * Input is 16-bit PCM (it is carried as 24-bit with quant_step_size 8). The
 * output is bit-exact through ffmpeg's decoder, including lossless-check bytes,
 * restart-header checksums, substream parity/CRC and major-sync CRCs.
 */

const SAMPLE_RATE = 48_000;
const AU_SAMPLES = 40; // 40 << ratebits(0) for 48 kHz
const RAW_BLOCK = 8; // default blocksize after a restart
const QUANT = 8; // 16-bit PCM inside the 24-bit word
const MAX_AU_BYTES = 0xfff * 2;

/** Layouts in ffmpeg's native channel order. */
export const TRUEHD_71_ORDER = ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR'] as const;

// --- CRCs, ported from libavutil/crc.c + libavcodec/mlp.c -----------------

function crcTable(bits: number, poly: number): Uint32Array {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = (i << 24) >>> 0;
    for (let j = 0; j < 8; j++) {
      c = ((c << 1) ^ ((poly << (32 - bits)) & ((c | 0) >> 31))) >>> 0;
    }
    // av_bswap32
    t[i] = (((c & 0xff) << 24) | ((c & 0xff00) << 8) | ((c >>> 8) & 0xff00) | (c >>> 24)) >>> 0;
  }
  return t;
}

const CRC_63 = crcTable(8, 0x63);
const CRC_1D = crcTable(8, 0x1d);
const CRC_2D = crcTable(16, 0x2d);

function avCrc(
  table: Uint32Array,
  crc: number,
  buf: Uint8Array,
  start: number,
  end: number,
): number {
  let c = crc >>> 0;
  for (let i = start; i < end; i++) c = (table[(c & 0xff) ^ buf[i]!]! ^ (c >>> 8)) >>> 0;
  return c;
}

function checksum16(buf: Uint8Array, size: number): number {
  const crc = avCrc(CRC_2D, 0, buf, 0, size - 2);
  return (crc ^ (buf[size - 2]! | (buf[size - 1]! << 8))) & 0xffff;
}

function checksum8(buf: Uint8Array, size: number): number {
  return (avCrc(CRC_63, 0x3c, buf, 0, size - 1) ^ buf[size - 1]!) & 0xff;
}

function restartChecksum(buf: Uint8Array, bitSize: number): number {
  const numBytes = (bitSize + 2) >> 3;
  let crc = CRC_1D[buf[0]! & 0x3f]!;
  crc = avCrc(CRC_1D, crc, buf, 1, numBytes - 1);
  crc ^= buf[numBytes - 1]!;
  for (let i = 0; i < ((bitSize + 2) & 7); i++) {
    crc <<= 1;
    if (crc & 0x100) crc ^= 0x11d;
    crc ^= (buf[numBytes]! >> (7 - i)) & 1;
  }
  return crc & 0xff;
}

function parity(buf: Uint8Array, start: number, end: number): number {
  let p = 0;
  for (let i = start; i < end; i++) p ^= buf[i]!;
  return p;
}

function xor32To8(v: number): number {
  let x = v >>> 0;
  x ^= x >>> 16;
  x ^= x >>> 8;
  return x & 0xff;
}

// --- bit writer -------------------------------------------------------------

class BitWriter {
  buf: Uint8Array;
  pos = 0; // in bits

  constructor(capacity = 1024) {
    this.buf = new Uint8Array(capacity);
  }

  put(n: number, value: number): void {
    if ((this.pos + n + 7) >> 3 > this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2 + ((n + 7) >> 3));
      next.set(this.buf);
      this.buf = next;
    }
    for (let i = n - 1; i >= 0; i--) {
      if ((value >>> i) & 1) this.buf[this.pos >> 3]! |= 0x80 >> (this.pos & 7);
      this.pos++;
    }
  }

  align16(): void {
    const pad = (16 - (this.pos & 15)) & 15;
    this.put(pad, 0);
  }

  bytes(): Uint8Array {
    return this.buf.subarray(0, (this.pos + 7) >> 3);
  }
}

// --- encoder ------------------------------------------------------------------

function bitsFor(maxAbs: number): number {
  // signed width able to hold [-maxAbs, maxAbs]
  let bits = 1;
  while (maxAbs > (1 << (bits - 1)) - 1) bits++;
  return bits;
}

interface Substream {
  channels: Int16Array[];
}

/** Encode one substream into per-access-unit byte arrays. */
function encodeSubstream(sub: Substream, auCount: number, interval: number): Uint8Array[] {
  const n = sub.channels.length;
  const noiseType = n > 6 ? 1 : 0; // >6 matrix channels requires the 0x31eb sync
  // Bit widths (in 16-bit units) for the raw block and the residuals.
  let maxRaw = 0;
  let maxRes = 0;
  for (const ch of sub.channels) {
    for (let i = 0; i < ch.length; i++) {
      const posInRestart = i % (AU_SAMPLES * interval);
      const x = ch[i]!;
      if (posInRestart < RAW_BLOCK) {
        maxRaw = Math.max(maxRaw, Math.abs(x));
      } else {
        const r = x - (2 * ch[i - 1]! - ch[i - 2]!);
        maxRes = Math.max(maxRes, Math.abs(r));
      }
    }
  }
  const rawBits = bitsFor(maxRaw);
  const resBits = bitsFor(maxRes);
  if (rawBits + QUANT > 24 || resBits + QUANT > 31) throw new Error('sample range too large');

  const out: Uint8Array[] = [];
  let lossless = 0;
  for (let au = 0; au < auCount; au++) {
    const base = au * AU_SAMPLES;
    const phase = au % interval;
    const w = new BitWriter(64 + n * AU_SAMPLES * 4);

    const writeSamples = (from: number, count: number, raw: boolean) => {
      const bits = raw ? rawBits : resBits;
      const offset = 1 << (bits - 1);
      for (let i = from; i < from + count; i++) {
        for (let c = 0; c < n; c++) {
          const ch = sub.channels[c]!;
          const x = ch[i]!;
          const v = raw ? x : x - (2 * ch[i - 1]! - ch[i - 2]!);
          w.put(bits, v + offset);
        }
      }
    };

    if (phase === 0) {
      w.put(1, 1); // decoding params present
      w.put(1, 1); // restart header present
      w.put(14, 0x31ea | noiseType); // sync word + noise type
      w.put(16, base & 0xffff); // output timestamp
      w.put(4, 0); // min_channel
      w.put(4, n - 1); // max_channel
      w.put(4, n - 1); // max_matrix_channel
      w.put(4, 0); // noise_shift
      w.put(23, 0); // noisegen_seed
      w.put(19, 0);
      w.put(1, 0); // data_check_present
      w.put(8, xor32To8(lossless)); // lossless check of the previous restart interval
      w.put(16, 0);
      for (let c = 0; c < n; c++) w.put(6, c); // identity channel assignment
      w.put(8, restartChecksum(w.buf, w.pos - 2));
      lossless = 0;

      // Block A: 8 raw samples (FIR order 0), quant step 8.
      w.put(1, 0); // param presence flags unchanged (0xff)
      w.put(1, 0); // blocksize unchanged (8)
      w.put(1, 0); // matrix unchanged (none)
      w.put(1, 0); // output shift unchanged
      w.put(1, 1); // quant step sizes follow
      for (let c = 0; c < n; c++) w.put(4, QUANT);
      for (let c = 0; c < n; c++) {
        w.put(1, 1); // channel params follow
        w.put(1, 0); // FIR unchanged (order 0)
        w.put(1, 0); // IIR unchanged
        w.put(1, 0); // huff offset unchanged
        w.put(2, 0); // codebook 0: raw LSBs
        w.put(5, rawBits + QUANT); // huff_lsbs
      }
      writeSamples(base, RAW_BLOCK, true);
      w.put(1, 0); // not the last block

      // Block B: 32 predicted samples.
      w.put(1, 1); // decoding params present
      w.put(1, 0); // no restart header
      w.put(1, 0); // param presence unchanged
      w.put(1, 1); // blocksize follows
      w.put(9, AU_SAMPLES - RAW_BLOCK);
      w.put(1, 0); // matrix
      w.put(1, 0); // output shift
      w.put(1, 0); // quant step
      for (let c = 0; c < n; c++) {
        w.put(1, 1); // channel params follow
        w.put(1, 1); // FIR follows
        w.put(4, 2); // order
        w.put(4, 0); // shift
        w.put(5, 3); // coeff bits
        w.put(3, 0); // coeff shift
        w.put(3, 2); // coeff[0] = 2 (x[n-1])
        w.put(3, 0b111); // coeff[1] = -1 (x[n-2])
        w.put(1, 0); // no state data
        w.put(1, 0); // IIR unchanged
        w.put(1, 0); // huff offset unchanged
        w.put(2, 0); // codebook 0
        w.put(5, resBits + QUANT);
      }
      writeSamples(base + RAW_BLOCK, AU_SAMPLES - RAW_BLOCK, false);
      w.put(1, 1); // last block of the access unit
    } else {
      if (phase === 1) {
        w.put(1, 1); // decoding params present
        w.put(1, 0); // no restart header
        w.put(1, 0); // param presence unchanged
        w.put(1, 1); // blocksize follows
        w.put(9, AU_SAMPLES);
        w.put(1, 0); // matrix
        w.put(1, 0); // output shift
        w.put(1, 0); // quant step
        for (let c = 0; c < n; c++) w.put(1, 0); // channel params unchanged
      } else {
        w.put(1, 0); // no decoding params
      }
      writeSamples(base, AU_SAMPLES, false);
      w.put(1, 1); // last block
    }
    w.align16();
    // Check data: parity and CRC-8 over the substream bytes.
    const body = w.bytes();
    const p = parity(body, 0, body.length) ^ 0xa9;
    const crc = checksum8(body, body.length);
    w.put(8, p);
    w.put(8, crc);
    out.push(w.bytes().slice());

    // Lossless check accumulates the decoded 24-bit samples since the restart.
    for (let c = 0; c < n; c++) {
      const ch = sub.channels[c]!;
      for (let i = base; i < base + AU_SAMPLES; i++) {
        lossless ^= ((ch[i]! * 256) & 0xffffff) << c;
      }
    }
  }
  return out;
}

function majorSync(peakBitrate: number, substreams: number): Uint8Array {
  const w = new BitWriter(28);
  w.put(32, 0xf8726fba);
  w.put(4, 0); // 48 kHz
  w.put(4, 0);
  w.put(2, 0); // channel modifier stream 0
  w.put(2, 0); // channel modifier stream 1
  w.put(5, 0b01111); // 6ch presentation: L R C LFE Ls Rs
  w.put(2, 0); // channel modifier stream 2
  w.put(13, 0b1001111); // 8ch presentation: L R C LFE Ls Rs Lrs Rrs
  w.put(16, 0xb752); // major sync signature
  w.put(16, 0); // flags
  w.put(16, 0);
  w.put(1, 1); // variable bitrate
  w.put(15, Math.min(0x7fff, Math.ceil((peakBitrate * 16) / SAMPLE_RATE)));
  w.put(4, substreams);
  w.put(2, 0);
  w.put(2, 0); // extended substream info
  w.put(8, 0); // substream info
  w.put(64, 0); // channel meaning (no extension)
  const buf = new Uint8Array(28);
  buf.set(w.bytes());
  const crc = checksum16(buf, 26);
  buf[26] = crc & 0xff;
  buf[27] = crc >> 8;
  return buf;
}

export interface TrueHdOptions {
  /** Access units between major syncs / restart headers (default 16). */
  majorSyncInterval?: number;
}

/**
 * Encode 8 channels of 16-bit 48 kHz PCM (ffmpeg 7.1 order: FL FR FC LFE BL BR
 * SL SR) as a raw TrueHD elementary stream (`.thd`). The 2ch presentation
 * carries FL/FR and the 5.1 presentation carries FL FR FC LFE + the side pair.
 */
export function encodeTrueHd71(channels: readonly Int16Array[], opts: TrueHdOptions = {}): Buffer {
  if (channels.length !== 8) throw new Error('TrueHD 7.1 needs 8 channels');
  const len = channels[0]!.length;
  if (channels.some((c) => c.length !== len)) throw new Error('channel lengths differ');
  if (len === 0 || len % AU_SAMPLES !== 0) {
    throw new Error(`sample count must be a positive multiple of ${AU_SAMPLES}`);
  }
  const interval = opts.majorSyncInterval ?? 16;
  const auCount = len / AU_SAMPLES;
  const [fl, fr, fc, lfe, bl, br, sl, sr] = channels as [
    Int16Array,
    Int16Array,
    Int16Array,
    Int16Array,
    Int16Array,
    Int16Array,
    Int16Array,
    Int16Array,
  ];
  // TrueHD channel order inside the 8ch substream is L R C LFE Ls Rs Lrs Rrs;
  // ffmpeg maps it back to its native 7.1 order (… BL BR SL SR).
  const subs: Substream[] = [
    { channels: [fl, fr] },
    { channels: [fl, fr, fc, lfe, sl, sr] },
    { channels: [fl, fr, fc, lfe, sl, sr, bl, br] },
  ];
  const encoded = subs.map((s) => encodeSubstream(s, auCount, interval));

  let peakAu = 0;
  for (let au = 0; au < auCount; au++) {
    let size = 4 + 28 + subs.length * 2;
    for (const e of encoded) size += e[au]!.length;
    peakAu = Math.max(peakAu, size);
  }
  if (peakAu > MAX_AU_BYTES) throw new Error('access unit too large');
  const sync = majorSync((peakAu * 8 * SAMPLE_RATE) / AU_SAMPLES, subs.length);

  const units: Uint8Array[] = [];
  for (let au = 0; au < auCount; au++) {
    const major = au % interval === 0;
    const headerLen = 4 + (major ? 28 : 0) + subs.length * 2;
    let dataLen = 0;
    for (const e of encoded) dataLen += e[au]!.length;
    const unit = new Uint8Array(headerLen + dataLen);
    const words = unit.length / 2;
    unit[0] = (words >> 8) & 0x0f;
    unit[1] = words & 0xff;
    const timing = (au * AU_SAMPLES) & 0xffff;
    unit[2] = timing >> 8;
    unit[3] = timing & 0xff;
    let off = 4;
    if (major) {
      unit.set(sync, off);
      off += 28;
    }
    const dirStart = off;
    let end = 0;
    for (const e of encoded) {
      end += e[au]!.length / 2;
      const entry = (major ? 0 : 0x4000) | 0x2000 | end; // nonrestart, checkdata present
      unit[off++] = entry >> 8;
      unit[off++] = entry & 0xff;
    }
    for (const e of encoded) {
      unit.set(e[au]!, off);
      off += e[au]!.length;
    }
    // Check nibble: parity of the AU header and substream directory must fold to 0xF.
    const x = parity(unit, 0, 4) ^ parity(unit, dirStart, dirStart + subs.length * 2);
    unit[0]! |= ((((x >> 4) ^ x) & 0xf) ^ 0xf) << 4;
    units.push(unit);
  }
  return Buffer.concat(units);
}

/** 16-bit sine tones, a different frequency per channel. */
export function sineChannels(
  frequencies: readonly number[],
  seconds: number,
  amplitude = 0.1,
  sampleRate = SAMPLE_RATE,
): Int16Array[] {
  const len = Math.round(seconds * sampleRate);
  return frequencies.map((f) => {
    const ch = new Int16Array(len);
    const k = (2 * Math.PI * f) / sampleRate;
    for (let i = 0; i < len; i++) ch[i] = Math.round(amplitude * 32767 * Math.sin(k * i));
    return ch;
  });
}
