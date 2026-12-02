import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DesktopUpdate } from '@opex/shared';
import { DesktopUpdater } from './updater';

let server: http.Server;
let base = '';
let latest = '9.0.0';
let exe = Buffer.from('new installer');
let hash = '';
let tmp = '';

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-upd-'));
  server = http.createServer((req, res) => {
    if (req.url === '/repos/syhros/opex/releases/latest') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          tag_name: `v${latest}`,
          html_url: 'https://example.invalid/notes',
          assets: [
            { name: `opex-Setup-${latest}.exe`, browser_download_url: `${base}/setup` },
            { name: 'SHA256SUMS', browser_download_url: `${base}/sums` },
          ],
        }),
      );
    }
    if (req.url === '/setup') return res.end(exe);
    if (req.url === '/sums') return res.end(`${hash}  opex-Setup-${latest}.exe\n`);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const make = (current: string, serverRunning: boolean) => {
  const runs: [string, string[]][] = [];
  const changes: DesktopUpdate['state'][] = [];
  const u = new DesktopUpdater({
    current,
    dir: path.join(tmp, 'updates'),
    reopenNote: path.join(tmp, 'opex', 'reopen-player'),
    localServerRunning: async () => serverRunning,
    onChange: (s) => changes.push(s.state),
    apiBase: base,
    run: (f, a) => runs.push([f, a]),
  });
  return { u, runs, changes };
};

describe('the Player updating itself', () => {
  it('stays idle when it is up to date', async () => {
    const { u, runs } = make('9.0.0', false);
    expect((await u.check()).state).toBe('idle');
    expect(runs).toHaveLength(0);
  });

  it('downloads and checks a newer installer without installing, then installs when asked: Player back, no server started', async () => {
    hash = crypto.createHash('sha256').update(exe).digest('hex');
    const { u, runs, changes } = make('1.0.4', false);
    const s = await u.check();
    expect(s).toMatchObject({ state: 'ready', latest: '9.0.0', error: null });
    expect(changes).toEqual(['checking', 'downloading', 'ready']);
    expect(runs).toHaveLength(0);
    await u.install();
    expect(runs).toHaveLength(1);
    expect(fs.readFileSync(runs[0]![0]).equals(exe)).toBe(true);
    expect(runs[0]![1]).toEqual(['/auto', '/noserver']);
    expect(fs.existsSync(path.join(tmp, 'opex', 'reopen-player'))).toBe(true);
  });

  it('lets Setup start the server again when this PC runs one', async () => {
    const { u, runs } = make('1.0.4', true);
    await u.check();
    await u.install();
    expect(runs[0]![1]).toEqual(['/auto']);
  });

  it('refuses a download that does not match its checksum', async () => {
    latest = '9.0.1';
    exe = Buffer.from('tampered');
    const { u, runs } = make('1.0.4', false);
    const s = await u.check();
    expect(s.state).toBe('error');
    expect(s.error).toMatch(/checksum/);
    await expect(u.install()).rejects.toThrow(/checksum/);
    expect(runs).toHaveLength(0);
  });
});
