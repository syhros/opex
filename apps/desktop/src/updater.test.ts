import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DesktopUpdate } from '@opex/shared';
import { sumsSignedBy } from './updateSignature';
import { DesktopUpdater } from './updater';

let server: http.Server;
let base = '';
let latest = '9.0.0';
let exe = Buffer.from('new installer');
let hash = '';
let tmp = '';
/** SHA256SUMS.sig's contents; null: the release has none. */
let sig: string | null = null;
const sums = () => `${hash}  opex-Setup-${latest}.exe\n`;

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
            ...(sig === null ? [] : [{ name: 'SHA256SUMS.sig', browser_download_url: `${base}/sums.sig` }]),
          ],
        }),
      );
    }
    if (req.url === '/setup') return res.end(exe);
    if (req.url === '/sums') return res.end(sums());
    if (req.url === '/sums.sig' && sig !== null) return res.end(sig);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const make = (current: string, serverRunning: boolean, signingKeys: readonly string[] = []) => {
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
    signingKeys,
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

  it('with signing keys, installs only releases whose SHA256SUMS they signed', async () => {
    const keyPair = () => {
      const k = crypto.generateKeyPairSync('ed25519');
      return { priv: k.privateKey, pub: k.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') };
    };
    const ours = keyPair();
    const theirs = keyPair();
    const sign = (key: crypto.KeyObject) => crypto.sign(null, Buffer.from(sums()), key).toString('base64');
    exe = Buffer.from('signed installer');
    hash = crypto.createHash('sha256').update(exe).digest('hex');

    // No signature, or one made with someone else's key: refused, even though the checksum matches.
    for (const [n, s] of [
      ['9.1.0', null],
      ['9.1.1', sign(theirs.priv)],
      ['9.1.2', 'not a signature'],
    ] as const) {
      latest = n;
      sig = s;
      const st = await make('1.0.4', false, [ours.pub]).u.check();
      expect(st.state, n).toBe('error');
      expect(st.error).toMatch(/isn’t signed/);
    }

    // Signed with a listed key (rotating: the old key still listed alongside the new one).
    latest = '9.1.3';
    sig = sign(ours.priv);
    expect((await make('1.0.4', false, [theirs.pub, ours.pub]).u.check()).state).toBe('ready');
    sig = null;
  });
});

describe('SHA256SUMS signatures', () => {
  it('accepts only a valid Ed25519 signature by a listed key', () => {
    const k = crypto.generateKeyPairSync('ed25519');
    const pub = k.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
    const data = Buffer.from('abc  opex-Setup-1.0.0.exe\n');
    const good = crypto.sign(null, data, k.privateKey).toString('base64');
    expect(sumsSignedBy(data, good, [pub])).toBe(true);
    expect(sumsSignedBy(Buffer.from('abd  opex-Setup-1.0.0.exe\n'), good, [pub])).toBe(false);
    expect(sumsSignedBy(data, good, [])).toBe(false);
    expect(sumsSignedBy(data, good, ['bm90IGEga2V5', pub])).toBe(true);
    expect(sumsSignedBy(data, '', [pub])).toBe(false);
  });
});
