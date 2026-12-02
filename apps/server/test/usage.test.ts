import type { UsageResponse } from '@opex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SystemProbe, UsageService, pmonUse, type UsageSample } from '../src/services/usage';
import { addUser, call } from './browse-seed';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.close();
});

const sample = (cpu: number, gpu: number | null = null): UsageSample => ({
  cpuSys: cpu,
  cpuOpex: cpu / 2,
  memSys: 8e9,
  memOpex: 5e8,
  netInSys: 1000,
  netOutSys: 2000,
  netInOpex: 100,
  netOutOpex: 1500,
  gpuEncSys: gpu,
  gpuEncOpex: gpu === null ? null : 0,
  gpuDecSys: gpu === null ? null : gpu / 2,
  gpuDecOpex: gpu === null ? null : 0,
});

const machine = { cpus: 8, cpuModel: 'Test CPU', memTotal: 16e9, gpu: null, systemNet: true };

describe('usage', () => {
  it('averages 10-second samples into points for the range, with gaps where opex was off', () => {
    const svc = new UsageService(env.ctx, { read: async () => sample(0), machine: () => machine });
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    const s = now / 1000;
    svc.record(sample(10), s - 20);
    svc.record(sample(30), s - 10);
    svc.record(sample(50), s);
    const r = svc.query('15m', now);
    expect(r.intervalS).toBe(10);
    expect(r.t).toHaveLength(90);
    expect(r.t.at(-1)).toBe(s);
    expect(r.cpu.system.slice(-3)).toEqual([10, 30, 50]);
    expect(r.cpu.opex.at(-1)).toBe(25);
    expect(r.cpu.system[0]).toBeNull();
    expect(r.gpu).toBeNull(); // no GPU readings on this machine

    // A day at 15-minute points: the three samples share one.
    const d = svc.query('1d', now);
    expect(d.intervalS).toBe(900);
    expect(d.t).toHaveLength(96);
    expect(d.cpu.system.at(-1)).toBe(50);
    expect(d.cpu.system.at(-2)).toBe(20);
  });

  it('keeps 7 days', () => {
    const svc = new UsageService(env.ctx, { read: async () => sample(0), machine: () => machine });
    const now = Date.UTC(2026, 11, 20);
    svc.record(sample(5, 40), now / 1000 - 8 * 86400);
    svc.record(sample(5, 40), now / 1000 - 60);
    expect(svc.prune(now)).toBeGreaterThanOrEqual(1);
    const r = svc.query('7d', now);
    expect(r.intervalS).toBe(7200);
    expect(r.gpu?.encode.system.filter((v) => v !== null)).toEqual([40]);
    expect(r.gpu?.decode.system.filter((v) => v !== null)).toEqual([20]);
  });

  it('counts only opex’s own processes on the GPU’s video encoder and decoder, not other apps', () => {
    const out = [
      '# gpu         pid   type     sm    mem    enc    dec    jpg    ofa    command',
      '# Idx           #    C/G      %      %      %      %      %      %    name',
      '    0      15728   C+G     23     13     42      -      -      -    obs64.exe',
      '    0       4100     C      6      2     18     11      -      -    ffmpeg.exe',
      '    0       4200     C      -      -      9      4      -      -    ffmpeg.exe',
    ].join(String.fromCharCode(13, 10));
    expect(pmonUse(out, [4100, 4200])).toEqual({ enc: 27, dec: 15 });
    expect(pmonUse(out, [])).toEqual({ enc: 0, dec: 0 });
  });

  it('reads this machine', async () => {
    const probe = new SystemProbe(() => ({ rx: 0, tx: 0 }));
    await new Promise((ok) => setTimeout(ok, 200));
    const s = await probe.read();
    expect(s.cpuSys === null || (s.cpuSys >= 0 && s.cpuSys <= 100)).toBe(true);
    expect(s.memOpex).toBeGreaterThan(0);
    expect(probe.machine().cpus).toBeGreaterThan(0);
  }, 20_000);

  it('is for admins only', async () => {
    await env.ctx.usage.sample();
    const r = await call<UsageResponse>(env, 'GET', '/api/admin/usage?range=1h');
    expect(r.status).toBe(200);
    expect(r.body.intervalS).toBe(40);
    expect((await call(env, 'GET', '/api/admin/usage?range=5y')).status).toBe(400);
    const u = addUser(env, 'viewer');
    expect((await call(env, 'GET', '/api/admin/usage', undefined, u.cookie)).status).toBe(403);
  });
});
