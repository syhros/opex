import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { images } from '../src/db/schema';
import { ensureImageLocal } from '../src/metadata/artwork';
import { createTestEnv, type TestEnv } from './helpers';

describe('an SVG logo from TMDB', () => {
  let env: TestEnv;
  let server: http.Server;
  const asked: string[] = [];

  beforeAll(async () => {
    const png = await sharp({ create: { width: 40, height: 10, channels: 4, background: '#fff' } }).png().toBuffer();
    server = http.createServer((req, res) => {
      asked.push(req.url!);
      if (req.url!.endsWith('.svg')) {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      } else {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(png);
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    env = await createTestEnv({ tmdbImageBase: `http://127.0.0.1:${(server.address() as AddressInfo).port}/t/p` });
  });
  afterAll(async () => {
    await env.close();
    server.close();
  });

  it('is fetched as the PNG TMDB draws from it (WALL·E, Severance)', async () => {
    const row = env.ctx.db.insert(images).values({ type: 'logo', sourcePath: '/abc.svg' }).returning().get();
    const got = await ensureImageLocal(env.ctx, row.id);
    expect(asked).toEqual(['/t/p/original/abc.png']);
    expect(got?.localPath).toMatch(/\.png$/);
    expect(fs.existsSync(got!.localPath!)).toBe(true);
    expect(got?.width).toBe(40);
  });
});
