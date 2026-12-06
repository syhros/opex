import { describe, expect, it } from 'vitest';
import type { TitleSource } from '@opex/shared';
import { friendIds, pickSource, sourceLabel } from './playSource';

const src = (serverId: number | null, itemId: number, resolution: string | null = '1080p'): TitleSource => ({
  serverId,
  serverName: serverId === null ? null : `Friend ${serverId}`,
  itemId,
  resolution,
  hdr: null,
});

describe('picking which copy to play', () => {
  it('plays your own copy whenever you have one', () => {
    expect(pickSource([src(2, 9, '4K'), src(null, 1, '720p')], { '2': { mbps: 900, latencyMs: 5 } })).toEqual(src(null, 1, '720p'));
  });

  it('otherwise the friend with the fastest connection, then the better resolution', () => {
    const sources = [src(2, 9, '4K'), src(3, 4, '1080p')];
    expect(pickSource(sources, { '2': { mbps: 20, latencyMs: 40 }, '3': { mbps: 80, latencyMs: 20 } })!.serverId).toBe(3);
    expect(pickSource(sources, {})!.serverId).toBe(2);
    expect(pickSource(sources, { '2': null, '3': { mbps: 1, latencyMs: 300 } })!.serverId).toBe(3);
  });

  it('lists the friends to test and names copies', () => {
    expect(friendIds([src(null, 1), src(2, 9), src(2, 10), src(3, 4)])).toEqual([2, 3]);
    expect(sourceLabel(src(null, 1))).toEqual({ name: 'Your library', quality: '1080p' });
    expect(sourceLabel({ ...src(2, 9, '4K'), hdr: 'HDR10' })).toEqual({ name: 'Friend 2', quality: '4K HDR10' });
  });
});
