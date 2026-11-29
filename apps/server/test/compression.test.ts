import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestEnv, type TestEnv } from './helpers';

describe('JSON response compression', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv();
    for (let i = 0; i < 30; i++) {
      const r = await env.app.inject({ method: 'POST', url: '/api/playlists', headers: { cookie: env.cookie }, payload: { name: `Compression check playlist number ${i}` } });
      expect(r.statusCode, r.body).toBeLessThan(300);
    }
  });
  afterAll(async () => {
    await env.close();
  });
  const get = (url: string, enc?: string) =>
    env.app.inject({ method: 'GET', url, headers: { cookie: env.cookie, ...(enc ? { 'accept-encoding': enc } : {}) } });

  it('brotli- or gzip-encodes large JSON and leaves small JSON alone', async () => {
    const plain = await get('/api/playlists');
    expect(plain.statusCode).toBe(200);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.rawPayload.length).toBeGreaterThan(1024);

    const br = await get('/api/playlists', 'gzip, deflate, br');
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toContain('accept-encoding');
    expect(br.rawPayload.length).toBeLessThan(plain.rawPayload.length);
    expect(JSON.parse(zlib.brotliDecompressSync(br.rawPayload).toString())).toHaveLength(30);

    const gz = await get('/api/playlists', 'gzip');
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(zlib.gunzipSync(gz.rawPayload).toString())).toHaveLength(30);

    const small = await get('/api/setup/status', 'br');
    expect(small.rawPayload.length).toBeLessThan(1024);
    expect(small.headers['content-encoding']).toBeUndefined();
  });
});
