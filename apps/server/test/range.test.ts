import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRange } from '../src/http/range';
import { createTestEnv, type TestEnv } from './helpers';

describe('parseRange', () => {
  const size = 1000;
  it.each([
    [undefined, { kind: 'full' }],
    ['', { kind: 'full' }],
    ['bytes=0-99', { kind: 'partial', start: 0, end: 99 }],
    ['bytes=900-', { kind: 'partial', start: 900, end: 999 }],
    ['bytes=900-5000', { kind: 'partial', start: 900, end: 999 }],
    ['bytes=-100', { kind: 'partial', start: 900, end: 999 }],
    ['bytes=-5000', { kind: 'partial', start: 0, end: 999 }],
    ['bytes=999-999', { kind: 'partial', start: 999, end: 999 }],
    ['bytes=1000-', { kind: 'unsatisfiable' }],
    ['bytes=500-400', { kind: 'unsatisfiable' }],
    ['bytes=-0', { kind: 'unsatisfiable' }],
    ['bytes=-', { kind: 'unsatisfiable' }],
    ['bytes=0-1,5-9', { kind: 'unsatisfiable' }],
    ['items=0-1', { kind: 'unsatisfiable' }],
    ['bytes=99999999999999999999-', { kind: 'unsatisfiable' }],
  ])('%s', (header, want) => {
    expect(parseRange(header, size)).toEqual(want);
  });
});

describe('the loopback partial-file route (ffmpeg reading a download)', () => {
  let env: TestEnv;
  let token: string;
  const body = Buffer.from('0123456789');
  beforeAll(async () => {
    env = await createTestEnv();
    const file = path.join(env.dir, 'growing.mkv');
    fs.writeFileSync(file, body);
    token = crypto.randomBytes(16).toString('hex');
    // A finished download: the gate lets every read straight through.
    (env.ctx.downloads as unknown as { tokens: Map<string, string> }).tokens.set(token, file);
  });
  afterAll(() => env.close());

  const get = (range?: string, remoteAddress = '127.0.0.1', t = token) =>
    env.app.inject({ method: 'GET', url: `/api/internal/partial/${t}`, headers: range ? { range } : {}, remoteAddress });

  it('serves the whole file, a range and a suffix', async () => {
    const all = await get();
    expect(all.statusCode).toBe(200);
    expect(all.rawPayload).toEqual(body);
    const mid = await get('bytes=2-5');
    expect(mid.statusCode).toBe(206);
    expect(mid.headers['content-range']).toBe('bytes 2-5/10');
    expect(mid.body).toBe('2345');
    const tail = await get('bytes=-3');
    expect(tail.body).toBe('789');
  });

  it('answers 416 outside the file', async () => {
    const res = await get('bytes=10-');
    expect(res.statusCode).toBe(416);
    expect(res.headers['content-range']).toBe('bytes */10');
  });

  it('is loopback only, behind a known token', async () => {
    expect((await get(undefined, '192.168.1.20')).statusCode).toBe(403);
    expect((await get(undefined, '127.0.0.1', 'f'.repeat(32))).statusCode).toBe(404);
  });
});
