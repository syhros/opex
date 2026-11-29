/** Info-hashes of .torrent files and magnet links (qBittorrent identifies torrents by them). */
import crypto from 'node:crypto';

/** Byte range of the bencoded `info` dictionary, found by walking the top-level dictionary. */
function infoRange(buf: Buffer): [number, number] | null {
  let i = 0;
  const skip = (): void => {
    const c = buf[i];
    if (c === 0x69) {
      // i<digits>e
      const end = buf.indexOf(0x65, i);
      if (end < 0) throw new Error('bad int');
      i = end + 1;
    } else if (c === 0x6c || c === 0x64) {
      i++;
      while (buf[i] !== 0x65) {
        if (i >= buf.length) throw new Error('unterminated');
        skip();
      }
      i++;
    } else if (c !== undefined && c >= 0x30 && c <= 0x39) {
      const colon = buf.indexOf(0x3a, i);
      if (colon < 0) throw new Error('bad string');
      const len = Number(buf.subarray(i, colon).toString('ascii'));
      if (!Number.isFinite(len) || len < 0) throw new Error('bad length');
      i = colon + 1 + len;
      if (i > buf.length) throw new Error('truncated');
    } else {
      throw new Error('bad token');
    }
  };
  if (buf[0] !== 0x64) return null;
  i = 1;
  while (i < buf.length && buf[i] !== 0x65) {
    const colon = buf.indexOf(0x3a, i);
    if (colon < 0) return null;
    const len = Number(buf.subarray(i, colon).toString('ascii'));
    const key = buf.subarray(colon + 1, colon + 1 + len).toString('latin1');
    i = colon + 1 + len;
    const start = i;
    skip();
    if (key === 'info') return [start, i];
  }
  return null;
}

/** Lower-case hex SHA-1 info-hash of a .torrent file, or null when it isn't one. */
export function torrentInfoHash(buf: Buffer): string | null {
  try {
    const r = infoRange(buf);
    if (!r) return null;
    return crypto.createHash('sha1').update(buf.subarray(r[0], r[1])).digest('hex');
  } catch {
    return null;
  }
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32ToHex(s: string): string | null {
  let bits = '';
  for (const ch of s.toUpperCase()) {
    const v = B32.indexOf(ch);
    if (v < 0) return null;
    bits += v.toString(2).padStart(5, '0');
  }
  let hex = '';
  for (let i = 0; i + 4 <= bits.length; i += 4)
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex.slice(0, 40);
}

/** Lower-case hex info-hash from a magnet link's `xt=urn:btih:` (hex or base32). */
export function magnetInfoHash(magnet: string): string | null {
  const m = /[?&]xt=urn:btih:([a-z0-9]+)/i.exec(magnet);
  if (!m) return null;
  const v = m[1]!;
  if (/^[a-f0-9]{40}$/i.test(v)) return v.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(v)) return base32ToHex(v);
  return null;
}
