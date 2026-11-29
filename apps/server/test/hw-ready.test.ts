import { describe, expect, it } from 'vitest';
import type { Ctx } from '../src/context';
import type { HwInfo } from '@opex/shared';
import { HwService } from '../src/playback/hw';

function service(disableHw = false): HwService {
  return new HwService({ config: { disableHw, ffmpegPath: 'ffmpeg' } } as unknown as Ctx);
}
const inflight = (svc: HwService, p: Promise<HwInfo>) => {
  (svc as unknown as { probing: Promise<HwInfo> | null }).probing = p;
};

describe('HwService.ready', () => {
  it('waits for the boot probe so early sessions see the GPU', async () => {
    const svc = service();
    let done = false;
    inflight(svc, new Promise((r) => setTimeout(() => { done = true; r({} as HwInfo); }, 80)));
    await svc.ready();
    expect(done).toBe(true);
  });

  it('gives up after the timeout and survives a failed probe', async () => {
    const svc = service();
    inflight(svc, new Promise(() => undefined));
    const t = Date.now();
    await svc.ready(60);
    expect(Date.now() - t).toBeLessThan(1000);
    inflight(svc, Promise.reject(new Error('no ffmpeg')));
    await expect(svc.ready()).resolves.toBeUndefined();
  });

  it('returns at once with no probe running or with hardware disabled', async () => {
    await expect(service().ready()).resolves.toBeUndefined();
    const off = service(true);
    inflight(off, new Promise(() => undefined));
    await expect(off.ready(5_000)).resolves.toBeUndefined();
  });
});
