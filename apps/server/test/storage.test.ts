import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StorageInfo } from '@opex/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { trickplayDir } from '../src/library/trickplay';
import { resetCacheMoveStatus } from '../src/services/storage';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let elsewhere: string;

beforeAll(async () => {
  env = await createTestEnv();
  elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-cache-'));
  resetCacheMoveStatus();
});
afterAll(async () => {
  await env?.close();
  fs.rmSync(elsewhere, { recursive: true, force: true });
});

const info = async () => (await env.app.inject({ method: 'GET', url: '/api/admin/storage', headers: { cookie: env.cookie } })).json() as StorageInfo;
const move = (p: string | null) => env.app.inject({ method: 'POST', url: '/api/admin/storage/cache', headers: { cookie: env.cookie }, payload: { path: p } });
async function settled(): Promise<StorageInfo> {
  for (let i = 0; i < 100; i++) {
    const s = await info();
    if (s.move.state !== 'moving') return s;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('move never finished');
}

describe('moving the cache', () => {
  it('moves the thumbnails and image cache to another folder, and back again', async () => {
    const sheet = path.join(env.dir, 'trickplay', '5', '0.jpg');
    const img = path.join(env.dir, 'cache', 'img', '3', '3-320.webp');
    for (const f of [sheet, img]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, 'bytes');
    }
    const before = await info();
    expect(before.customCache).toBe(false);
    expect(before.trickplayDir).toBe(path.join(env.dir, 'trickplay'));

    const target = path.join(elsewhere, 'opex-cache');
    expect((await move(target)).statusCode).toBe(202);
    const after = await settled();
    expect(after.move.state).toBe('done');
    expect(after.customCache).toBe(true);
    expect(after.cacheDir).toBe(target);
    expect(trickplayDir(env.ctx, 5)).toBe(path.join(target, 'trickplay', '5'));
    expect(fs.readFileSync(path.join(target, 'trickplay', '5', '0.jpg'), 'utf8')).toBe('bytes');
    expect(fs.existsSync(path.join(target, 'img', '3', '3-320.webp'))).toBe(true);
    expect(fs.existsSync(sheet)).toBe(false);
    expect(fs.existsSync(img)).toBe(false);

    expect((await move(target)).statusCode).toBe(400); // already there
    expect((await move(null)).statusCode).toBe(202);
    const back = await settled();
    expect(back.customCache).toBe(false);
    expect(fs.existsSync(sheet)).toBe(true);
    expect(fs.existsSync(path.join(target, 'trickplay'))).toBe(false);
  });

  it('refuses a relative path or the data folder itself', async () => {
    expect((await move('cache-here')).statusCode).toBe(400);
    expect((await move(env.dir)).statusCode).toBe(400);
  });
});
