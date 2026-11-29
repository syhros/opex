/**
 * Throughput probe for Auto quality: GET /api/playback/bandwidth, read as a stream.
 *
 * A short timed download underestimates high-latency links (mobile over Tailscale: ~140 ms
 * round trips): TCP is still ramping up when a 2 MB file finishes, which capped the old
 * probe at ~5–15 Mbps whatever the real speed. So: download up to 8 MB for at most ~2.5 s
 * and measure only the later half of the transfer, once the connection is up to speed.
 * Results are kept for 30 minutes (localStorage, so PWA restarts reuse them).
 */
const KEY = 'opex.bandwidth';
const MAX_AGE_MS = 30 * 60 * 1000;
const PROBE_BYTES = 8_000_000;
const PROBE_MAX_MS = 2500;

interface Sample {
  bps: number;
  at: number;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function cachedBandwidth(): number | null {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Sample;
    if (Date.now() - s.at > MAX_AGE_MS || !(s.bps > 0)) return null;
    return s.bps;
  } catch {
    return null;
  }
}

function store(bps: number) {
  try {
    storage()?.setItem(KEY, JSON.stringify({ bps, at: Date.now() } satisfies Sample));
  } catch {
    /* ignore */
  }
}

/**
 * Steady-state throughput from (time ms, cumulative bytes) points: the rate over the later
 * half of the transfer, so TCP slow start and the time to first byte don't drag it down.
 */
export function steadyStateBps(points: readonly { t: number; bytes: number }[]): number | null {
  if (points.length < 2) return null;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const span = last.t - first.t;
  if (span <= 0) return null;
  const mid = first.t + span / 2;
  const from = points.find((p) => p.t >= mid) ?? first;
  const dt = (last.t - from.t) / 1000;
  const db = last.bytes - from.bytes;
  if (dt < 0.05 || db < 50_000) {
    // Too short to split (a fast LAN): use the whole transfer.
    const all = ((last.bytes - first.bytes) * 8) / (span / 1000);
    return Number.isFinite(all) && all > 0 ? all : null;
  }
  return (db * 8) / dt;
}

let inflight: Promise<number | null> | null = null;

export function measureBandwidth(bytes = PROBE_BYTES, force = false): Promise<number | null> {
  if (!force) {
    const c = cachedBandwidth();
    if (c) return Promise.resolve(c);
  }
  if (inflight) return inflight;
  inflight = (async () => {
    const ctrl = new AbortController();
    const hardTimeout = setTimeout(() => ctrl.abort(), 8000);
    const points: { t: number; bytes: number }[] = [];
    let received = 0;
    try {
      const res = await fetch(`/api/playback/bandwidth?bytes=${bytes}&_=${Date.now()}`, {
        credentials: 'include',
        cache: 'no-store',
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) return null;
      const reader = res.body.getReader();
      const start = performance.now();
      points.push({ t: start, bytes: 0 });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        const now = performance.now();
        points.push({ t: now, bytes: received });
        if (now - start > PROBE_MAX_MS) {
          void reader.cancel().catch(() => undefined);
          break;
        }
      }
      if (received < 10_000) return null;
      const bps = steadyStateBps(points);
      if (bps) store(bps);
      return bps;
    } catch {
      // Nothing usable within 8 s: a slow link.
      if (received === 0) {
        const bps = 1_000_000;
        store(bps);
        return bps;
      }
      const bps = steadyStateBps(points);
      if (bps) store(bps);
      return bps;
    } finally {
      clearTimeout(hardTimeout);
      inflight = null;
    }
  })();
  return inflight;
}
