/**
 * Watch together: keeping this player in step with the room (see the server's services/party.ts).
 * The room gives a position at a moment on the server's clock; this works out where the video
 * should be now and how to get there without jarring anyone.
 */
import type { PartyState } from '@opex/shared';

/** Where the room is now (s). `serverNow` is the server's clock as best known here (ms). */
export function partyPosition(s: Pick<PartyState, 'playing' | 'positionS' | 'at'>, serverNow: number): number {
  return s.playing ? s.positionS + Math.max(0, serverNow - s.at) / 1000 : s.positionS;
}

/**
 * How to catch up when `diff` seconds ahead (positive) or behind: jump when it's over a second
 * out, play a little slower or faster when it's a few tenths out, else nothing.
 */
export function driftAction(diff: number): { seek: true } | { rate: number } {
  const a = Math.abs(diff);
  if (a > 1) return { seek: true };
  if (a > 0.3) return { rate: diff > 0 ? 0.95 : 1.05 };
  return { rate: 1 };
}

/**
 * Server clock minus this one (ms), from a request sent at `t0` and answered at `t1` with the
 * server's `now`: the answer was written about halfway through the round trip.
 */
export function clockOffset(t0: number, t1: number, serverNow: number): number {
  return serverNow - (t0 + t1) / 2;
}

export function partyLink(code: string, origin = window.location.origin): string {
  return `${origin}/party/${code}`;
}
