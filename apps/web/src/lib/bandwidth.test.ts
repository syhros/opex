import { describe, expect, it } from 'vitest';
import { steadyStateBps } from './bandwidth';

/** Simulated TCP slow start: the per-RTT window doubles until it hits the link rate. */
function slowStart(linkBps: number, rttMs: number, durationMs: number) {
  const points = [{ t: 0, bytes: 0 }];
  let cwnd = 14_600; // initial window, bytes per round trip
  let bytes = 0;
  for (let t = rttMs; t <= durationMs; t += rttMs) {
    const cap = (linkBps / 8) * (rttMs / 1000);
    bytes += Math.min(cwnd, cap);
    cwnd *= 2;
    points.push({ t, bytes });
  }
  return points;
}

describe('steadyStateBps', () => {
  it('measures a 100 Mbps link at 140 ms RTT close to 100 Mbps (the old 2 MB probe saw ~20)', () => {
    const pts = slowStart(100e6, 140, 2500);
    // The old probe timed a 2 MB fetch from the request, so it also paid the request's round trip.
    const done = pts.find((p) => p.bytes >= 2_000_000)!;
    const naive = (done.bytes * 8) / ((done.t + 140) / 1000) / 1e6;
    expect(naive).toBeLessThan(25);
    expect(steadyStateBps(pts)! / 1e6).toBeGreaterThan(90);
  });
  it('handles a fast LAN transfer that finishes in a few chunks', () => {
    expect(steadyStateBps([{ t: 0, bytes: 0 }, { t: 40, bytes: 8_000_000 }])! / 1e6).toBeCloseTo(1600, -1);
  });
  it('returns null without data', () => {
    expect(steadyStateBps([])).toBeNull();
  });
});
