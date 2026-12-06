/**
 * Which copy of a title to play, when it's on more than one server (joined libraries).
 *
 * Yours, whenever you have it: a friend's copy streams from their server through yours to you,
 * so it can never arrive faster than your own. Among friends' copies, the server that answered
 * fastest in a short speed test (kept for 10 minutes) wins, then the better resolution. A
 * friend whose test failed is tried last.
 */
import type { FriendSpeeds, TitleSource } from '@opex/shared';

const RES_RANK: Record<string, number> = { '4K': 4, '2160p': 4, '1080p': 3, '720p': 2, SD: 1 };
const res = (s: TitleSource) => RES_RANK[s.resolution ?? ''] ?? 0;

/** Friends' servers among these copies (the ones a speed test is needed for). */
export function friendIds(sources: readonly TitleSource[]): number[] {
  return [...new Set(sources.map((s) => s.serverId).filter((id): id is number => id !== null))];
}

export function pickSource(sources: readonly TitleSource[], speeds: FriendSpeeds = {}): TitleSource | null {
  if (!sources.length) return null;
  const mine = sources.find((s) => s.serverId === null);
  if (mine) return mine;
  const mbps = (s: TitleSource) => {
    const v = speeds[String(s.serverId)];
    return v === null ? -1 : (v?.mbps ?? 0);
  };
  return [...sources].sort((a, b) => mbps(b) - mbps(a) || res(b) - res(a))[0]!;
}

/** "Your library", or the friend's server name, with the copy's quality. */
export function sourceLabel(s: TitleSource): { name: string; quality: string } {
  return { name: s.serverId === null ? 'Your library' : (s.serverName ?? 'Friend’s server'), quality: [s.resolution, s.hdr].filter(Boolean).join(' ') };
}
