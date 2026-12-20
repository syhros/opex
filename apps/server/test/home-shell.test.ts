import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemSummary } from '@opex/shared';
import { heroPreloads, jsonForScript } from '../src/app';
import { createTestEnv, type TestEnv } from './helpers';

describe('jsonForScript', () => {
  it('cannot break out of an inline <script>', () => {
    const LS = String.fromCharCode(0x2028);
    const PS = String.fromCharCode(0x2029);
    const value = { title: '</script><script>alert(1)</script>', note: '<!-- x', sep: `a${LS}b${PS}c` };
    const out = jsonForScript(value);
    expect(out).not.toContain('<');
    expect(out.includes(LS) || out.includes(PS)).toBe(false);
    expect(JSON.parse(out)).toEqual(value);
  });
});

describe('heroPreloads', () => {
  const art = (id: number) => ({ id, blurhash: null, width: null, height: null });
  it('matches the <picture>: poster below 640px, backdrop above', () => {
    const tags = heroPreloads({ id: 1, backdrop: art(10), poster: art(11), still: null } as unknown as ItemSummary);
    expect(tags).toHaveLength(2);
    expect(tags[0]).toContain('media="(max-width: 639px)"');
    expect(tags[0]).toContain('/img/11?w=480&amp;f=webp 480w');
    expect(tags[1]).toContain('media="(min-width: 640px)"');
    expect(tags[1]).toContain('/img/10?w=1920&amp;f=webp 1920w');
  });
  it('uses a single tag when there is only one image, and nothing without art', () => {
    expect(heroPreloads({ id: 1, backdrop: null, poster: art(11), still: null } as unknown as ItemSummary)).toHaveLength(1);
    expect(heroPreloads({ id: 1, backdrop: null, poster: null, still: null } as unknown as ItemSummary)).toEqual([]);
    expect(heroPreloads(undefined)).toEqual([]);
  });
});

const PRE_PAINT = "document.documentElement.setAttribute('data-theme','dark')";
const sha256 = (s: string) => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;

describe('home shell', () => {
  let env: TestEnv;
  let web: string;
  beforeAll(async () => {
    web = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-web-'));
    fs.writeFileSync(
      path.join(web, 'index.html'),
      `<!doctype html><html><head><title>opex</title><script>${PRE_PAINT}</script><script type="module" src="/assets/app.js"></script></head><body><div id="root"></div></body></html>`,
    );
    env = await createTestEnv({ webDist: web });
  });
  afterAll(async () => {
    await env.close();
    fs.rmSync(web, { recursive: true, force: true });
  });

  it('inlines Home for a signed-in request to / and marks it private', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/', headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.headers.vary).toContain('Cookie');
    const m = /window\.__OPEX_HOME__=(.*?)<\/script>/.exec(res.body);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1]!)).toHaveProperty('hero');
  });

  it('serves the plain shell when signed out, and for other routes', async () => {
    const anon = await env.app.inject({ method: 'GET', url: '/' });
    expect(anon.statusCode).toBe(200);
    expect(anon.body).not.toContain('__OPEX_HOME__');
    const other = await env.app.inject({ method: 'GET', url: '/library/1', headers: { cookie: env.cookie } });
    expect(other.body).not.toContain('__OPEX_HOME__');
  });

  it('answers a malformed URL escape with a client error, not a server error', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/%E0%A4%A' });
    expect(res.statusCode).toBe(400);
  });

  it('never serves a file from a sibling folder whose name starts like the web folder', async () => {
    const sibling = `${web}-private`;
    fs.mkdirSync(sibling, { recursive: true });
    fs.writeFileSync(path.join(sibling, 'secret.txt'), 'do not serve');
    try {
      const res = await env.app.inject({ method: 'GET', url: `/..%2F${path.basename(sibling)}%2Fsecret.txt` });
      expect(res.body).not.toContain('do not serve');
    } finally {
      fs.rmSync(sibling, { recursive: true, force: true });
    }
  });

  it("sends a CSP that allows only the page's own inline script, by hash", async () => {
    const res = await env.app.inject({ method: 'GET', url: '/library/1' });
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain(sha256(PRE_PAINT));
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("'unsafe-inline' 'self'"); // scripts: no unsafe-inline
    expect(csp.split('; ').find((d) => d.startsWith('script-src'))).not.toContain('unsafe-inline');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it("lets pages show TMDB's posters (titles not in a library), and no other outside images", async () => {
    for (const url of ['/search?q=x', '/']) {
      const res = await env.app.inject({ method: 'GET', url, headers: { cookie: env.cookie } });
      const img = String(res.headers['content-security-policy']).split('; ').find((d) => d.startsWith('img-src'));
      expect(img).toBe("img-src 'self' data: blob: https://image.tmdb.org https://s4.anilist.co");
      // hls.js gives subtitle tracks a "data:,WEBVTT" source.
      expect(String(res.headers['content-security-policy'])).toContain("media-src 'self' blob: data:");
    }
  });

  it('allows the inlined Home data with a fresh nonce per response', async () => {
    const a = await env.app.inject({ method: 'GET', url: '/', headers: { cookie: env.cookie } });
    const b = await env.app.inject({ method: 'GET', url: '/', headers: { cookie: env.cookie } });
    const nonceOf = (body: string) => /<script nonce="([^"]+)">window\.__OPEX_HOME__/.exec(body)?.[1];
    const na = nonceOf(a.body);
    expect(na).toBeTruthy();
    expect(String(a.headers['content-security-policy'])).toContain(`'nonce-${na}'`);
    expect(String(a.headers['content-security-policy'])).toContain(sha256(PRE_PAINT));
    expect(nonceOf(b.body)).not.toBe(na);
  });

  it('marks API responses nosniff with a same-origin referrer policy', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('same-origin');
    expect(res.headers['content-security-policy']).toBeUndefined();
  });
});
