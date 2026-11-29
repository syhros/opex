import { describe, expect, it } from 'vitest';
import { pollFor } from '../src/routes/playback';

describe('pollFor (waiting for a subtitle chunk the transcoder is writing)', () => {
  it('returns the value as soon as it appears', async () => {
    let calls = 0;
    const v = await pollFor(() => (++calls >= 3 ? 'chunk' : null), () => true, { timeoutMs: 2000, stepMs: 10 });
    expect(v).toBe('chunk');
    expect(calls).toBe(3);
  });

  it('stops when the producer will never get there', async () => {
    const v = await pollFor(() => null, () => false, { timeoutMs: 2000, stepMs: 10 });
    expect(v).toBeNull();
  });

  it('stops as soon as the client has gone, long before the deadline', async () => {
    let calls = 0;
    let gone = false;
    setTimeout(() => (gone = true), 50);
    const started = Date.now();
    const v = await pollFor(() => (calls++, null), () => true, { timeoutMs: 5000, stepMs: 10, gone: () => gone });
    expect(v).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(calls).toBeLessThan(30);
  });

  it('gives up at the deadline', async () => {
    const started = Date.now();
    expect(await pollFor(() => null, () => true, { timeoutMs: 120, stepMs: 20 })).toBeNull();
    expect(Date.now() - started).toBeGreaterThanOrEqual(110);
  });
});
