import { describe, expect, it } from 'vitest';
import { clockOffset, driftAction, partyLink, partyPosition } from './party';

describe('watch together sync', () => {
  it('moves the room on in real time while it plays', () => {
    expect(partyPosition({ playing: true, positionS: 10, at: 1000 }, 3500)).toBe(12.5);
    expect(partyPosition({ playing: false, positionS: 10, at: 1000 }, 9000)).toBe(10);
    // A clock a little behind never moves it backwards.
    expect(partyPosition({ playing: true, positionS: 10, at: 1000 }, 900)).toBe(10);
  });

  it('jumps when far out, nudges the speed when a little out', () => {
    expect(driftAction(1.5)).toEqual({ seek: true });
    expect(driftAction(-2)).toEqual({ seek: true });
    expect(driftAction(0.6)).toEqual({ rate: 0.95 });
    expect(driftAction(-0.6)).toEqual({ rate: 1.05 });
    expect(driftAction(0.1)).toEqual({ rate: 1 });
  });

  it('lines clocks up from a round trip', () => {
    expect(clockOffset(1000, 1200, 5100)).toBe(4000);
  });

  it('links to the room', () => {
    expect(partyLink('ABC234', 'https://opex.example')).toBe('https://opex.example/party/ABC234');
  });
});
