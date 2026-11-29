/** HTTP `Range: bytes=…` for one range (what browsers, AVPlayer and ffmpeg send). */
export type ByteRange =
  /** No Range header: send the whole file (200). */
  | { kind: 'full' }
  /** Send bytes start..end inclusive (206). */
  | { kind: 'partial'; start: number; end: number }
  /** Malformed, multiple ranges, or outside the file (416). */
  | { kind: 'unsatisfiable' };

export function parseRange(header: string | undefined, size: number): ByteRange {
  if (!header) return { kind: 'full' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return { kind: 'unsatisfiable' };
  let start: number;
  let end: number;
  if (!m[1]) {
    // Suffix range: the last N bytes. "bytes=-0" asks for nothing.
    const n = Number(m[2]);
    if (n === 0) return { kind: 'unsatisfiable' };
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (!Number.isSafeInteger(start) || start > end || start >= size) return { kind: 'unsatisfiable' };
  return { kind: 'partial', start, end };
}
