import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareVersions, installKind, sumFor, UpdateService } from '../src/services/updates';
import { createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let server: http.Server;
let base: string;
let latest = '99.0.0';
let exe = Buffer.from('fake installer');
let sumsHash = '';
/** The test release's signing key (installed copies trust only the built-in one). */
const signer = crypto.generateKeyPairSync('ed25519');
const testKeys = [signer.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')];
/** Whether the release carries SHA256SUMS.sig, and whether it's made with the test key. */
let signature: 'ours' | 'theirs' | 'none' = 'ours';
const sums = () => `${sumsHash}  opex-Setup-${latest}.exe\nabc  other.tar.gz\n`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = req.url!;
    const json = (b: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(b));
    };
    const release = () => ({
      tag_name: `v${latest}`,
      html_url: `https://github.com/syhros/opex/releases/tag/v${latest}`,
      body: '## What’s new\n- Things',
      published_at: '2026-11-30T12:00:00Z',
      assets: [
        { name: `opex-Setup-${latest}.exe`, browser_download_url: `${base}/dl/setup.exe` },
        { name: 'SHA256SUMS', browser_download_url: `${base}/dl/SHA256SUMS` },
        ...(signature === 'none' ? [] : [{ name: 'SHA256SUMS.sig', browser_download_url: `${base}/dl/SHA256SUMS.sig` }]),
      ],
    });
    if (url === '/repos/syhros/opex/releases/latest') return json(release());
    if (url === `/repos/syhros/opex/releases/tags/v${latest}`) return json(release());
    if (url === '/dl/setup.exe') {
      res.writeHead(200);
      return res.end(exe);
    }
    if (url === '/dl/SHA256SUMS') {
      res.writeHead(200);
      return res.end(sums());
    }
    if (url === '/dl/SHA256SUMS.sig') {
      const key = signature === 'ours' ? signer.privateKey : crypto.generateKeyPairSync('ed25519').privateKey;
      res.writeHead(200);
      return res.end(crypto.sign(null, Buffer.from(sums()), key).toString('base64'));
    }
    json({}, 404);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  env = await createTestEnv();
});

afterAll(async () => {
  await env?.close();
  server.close();
});

describe('updates', () => {
  it('compares versions numerically, with pre-releases first', () => {
    expect(compareVersions('1.0.10', '1.0.9')).toBe(1);
    expect(compareVersions('v1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('1.2.0-beta.1', '1.2.0')).toBe(-1);
    expect(compareVersions('1.0.2', '1.1.0')).toBe(-1);
  });

  it('tells how opex was installed', () => {
    expect(installKind({ OPEX_HOST: 'docker' }, () => false)).toBe('docker');
    expect(installKind({ OPEX_HOST: 'systemd' }, () => false)).toBe('linux');
    expect(installKind({}, () => false)).toBe('other');
  });

  it('reads a file’s hash from SHA256SUMS', () => {
    const h = 'a'.repeat(64);
    expect(sumFor(`${h}  opex-Setup-1.0.3.exe\n${'b'.repeat(64)} *other`, 'opex-Setup-1.0.3.exe')).toBe(h);
    expect(sumFor('nothing', 'x')).toBeNull();
  });

  it('finds a newer release and keeps it for the admin', async () => {
    const svc = new UpdateService(env.ctx, fetch, base, 'linux', () => undefined, testKeys);
    const info = await svc.check();
    expect(info).toMatchObject({ latest: '99.0.0', available: true, kind: 'linux', notesUrl: expect.stringContaining('v99.0.0') });
    expect(info.notes).toContain('Things');
    // Linux updates by hand.
    await expect(svc.installNow()).rejects.toThrow(/by hand/);
  });

  it('Windows: downloads the installer, checks its hash and runs it silently', async () => {
    const runs: [string, string[]][] = [];
    const svc = new UpdateService(env.ctx, fetch, base, 'windows', (f, a) => runs.push([f, a]), testKeys);
    sumsHash = crypto.createHash('sha256').update(exe).digest('hex');
    const info = await svc.installNow();
    expect(info.install).toEqual({ state: 'installing', error: null });
    expect(runs).toHaveLength(1);
    expect(runs[0]![1]).toEqual(['/auto']);
    expect(fs.readFileSync(runs[0]![0]).equals(exe)).toBe(true);
  });

  it('Windows: downloads in the background without installing, then installs at night only when asked to and nobody is watching', async () => {
    const runs: [string, string[]][] = [];
    latest = '99.0.2';
    exe = Buffer.from('fake installer 2');
    sumsHash = crypto.createHash('sha256').update(exe).digest('hex');
    const svc = new UpdateService(env.ctx, fetch, base, 'windows', (f, a) => runs.push([f, a]), testKeys);
    await svc.check();
    const ready = await svc.prepare();
    expect(ready.install).toEqual({ state: 'ready', error: null });
    expect(ready.watching).toBe(0);
    expect(runs).toHaveLength(0);
    // Off by default: nothing happens at night.
    expect(await svc.maybeInstallAtNight(new Date(2026, 11, 2, 3, 0))).toBe(false);
    env.ctx.settings.update({ autoUpdate: true });
    expect(await svc.maybeInstallAtNight(new Date(2026, 11, 2, 14, 0))).toBe(false); // daytime
    expect(runs).toHaveLength(0);
    expect(await svc.maybeInstallAtNight(new Date(2026, 11, 2, 3, 0))).toBe(true);
    expect(runs).toHaveLength(1);
    env.ctx.settings.update({ autoUpdate: false });
  });

  it('“Check now” on Windows starts the download too, so Home offers it straight away', async () => {
    const runs: [string, string[]][] = [];
    latest = '99.0.3';
    exe = Buffer.from('fake installer 3');
    sumsHash = crypto.createHash('sha256').update(exe).digest('hex');
    const svc = new UpdateService(env.ctx, fetch, base, 'windows', (f, a) => runs.push([f, a]), testKeys);
    const info = await svc.checkNow();
    expect(info.latest).toBe('99.0.3');
    for (let i = 0; i < 50 && svc.info().install.state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 100));
    expect(svc.info().install).toEqual({ state: 'ready', error: null });
    expect(runs).toHaveLength(0);
    // Elsewhere it only checks.
    const linux = new UpdateService(env.ctx, fetch, base, 'linux', (f, a) => runs.push([f, a]), testKeys);
    expect((await linux.checkNow()).install.state).toBe('idle');
  });

  it('refuses an installer whose hash doesn’t match', async () => {
    const runs: unknown[] = [];
    latest = '99.0.1';
    exe = Buffer.from('tampered');
    const svc = new UpdateService(env.ctx, fetch, base, 'windows', () => runs.push(1), testKeys);
    await svc.check();
    const info = await svc.installNow();
    expect(info.install.state).toBe('error');
    expect(info.install.error).toMatch(/checksum/);
    expect(runs).toHaveLength(0);
  });

  it('refuses a release whose SHA256SUMS isn’t signed with a trusted key', async () => {
    exe = Buffer.from('signed elsewhere');
    sumsHash = crypto.createHash('sha256').update(exe).digest('hex');
    for (const [v, sig] of [
      ['99.1.0', 'none'],
      ['99.1.1', 'theirs'],
    ] as const) {
      const runs: unknown[] = [];
      latest = v;
      signature = sig;
      const svc = new UpdateService(env.ctx, fetch, base, 'windows', () => runs.push(1), testKeys);
      await svc.check();
      const info = await svc.installNow();
      expect(info.install.state, sig).toBe('error');
      expect(info.install.error).toMatch(/isn’t signed/);
      expect(runs).toHaveLength(0);
    }
    signature = 'ours';
  });

  it('serves the update state to admins', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/admin/update', headers: { cookie: env.cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty('current');
  });
});
