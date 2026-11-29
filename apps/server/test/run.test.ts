import { describe, expect, it } from 'vitest';
import { run } from '../src/playback/hw';

describe('run (child processes with a deadline)', () => {
  it('returns the output of a process that finishes', async () => {
    const r = await run(process.execPath, ['-e', 'process.stdout.write("ok")'], 10_000);
    expect(r).toMatchObject({ code: 0, stdout: 'ok' });
  });

  it('kills a process that hangs past its deadline', async () => {
    const started = Date.now();
    const r = await run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 300);
    expect(r.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('reports a missing binary instead of throwing', async () => {
    const r = await run('opex-no-such-binary', [], 1000);
    expect(r.code).toBe(-1);
  });
});
