import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SERVER_SETTINGS,
  driveRoots,
  hasOpexData,
  isPortInUse,
  missingPieces,
  moveDataFolder,
  parseServerSettings,
  rotateLog,
  serverEnv,
  serverLayout,
  ServerProcess,
  type ServerState,
} from './server-host';
import { serverTrayCommand } from './server';

describe('server settings', () => {
  it('defaults to port 6739 on this PC only', () => {
    expect(parseServerSettings(null)).toEqual({ port: 6739, allowNetwork: false, dataDir: null, cacheDir: null });
    expect(DEFAULT_SERVER_SETTINGS.port).toBe(6739);
  });
  it('rejects ports outside 1024–65535 and non-integers', () => {
    expect(parseServerSettings({ port: 80 }).port).toBe(6739);
    expect(parseServerSettings({ port: 70000 }).port).toBe(6739);
    expect(parseServerSettings({ port: 'abc' }).port).toBe(6739);
    expect(parseServerSettings({ port: 8097, allowNetwork: true })).toEqual({ port: 8097, allowNetwork: true, dataDir: null, cacheDir: null });
  });
  it('keeps an absolute data folder and ignores anything else', () => {
    const abs = path.resolve('opex-data');
    expect(parseServerSettings({ dataDir: abs }).dataDir).toBe(abs);
    expect(parseServerSettings({ dataDir: 'relative/dir' }).dataDir).toBeNull();
    expect(parseServerSettings({ dataDir: 5 }).dataDir).toBeNull();
  });
  it('spots an existing opex library in a folder', () => {
    const dir = path.resolve('old-opex-data');
    expect(hasOpexData(dir, (p) => p === path.join(dir, 'opex.db'))).toBe(true);
    expect(hasOpexData(path.resolve('empty'), () => false)).toBe(false);
  });
  it('only turns network access on for a literal true', () => {
    expect(parseServerSettings({ allowNetwork: 'yes' }).allowNetwork).toBe(false);
  });
});

describe('server environment', () => {
  const layout = serverLayout('C:\\opex\\resources');
  it('lists every existing drive root as a media root', () => {
    expect(driveRoots((p) => p === 'C:\\' || p === 'F:\\')).toEqual(['C:\\', 'F:\\']);
  });
  it('binds to loopback unless network access is allowed', () => {
    const local = serverEnv(layout, 'D:\\data', { port: 6739, allowNetwork: false, dataDir: null, cacheDir: null }, ['C:\\', 'D:\\'], {});
    expect(local.HOST).toBe('127.0.0.1');
    expect(local.PORT).toBe('6739');
    expect(local.MEDIA_ROOTS).toBe('C:\\;D:\\');
    expect(local.DATA_DIR).toBe('D:\\data');
    expect(local.FFMPEG_PATH).toBe(path.join('C:\\opex\\resources', 'ffmpeg', 'ffmpeg.exe'));
    expect(local.FFPROBE_PATH).toBe(path.join('C:\\opex\\resources', 'ffmpeg', 'ffprobe.exe'));
    expect(local.MIGRATIONS_DIR).toBe(path.join('C:\\opex\\resources', 'server', 'drizzle'));
    expect(serverEnv(layout, 'D:\\data', { port: 6739, allowNetwork: true, dataDir: null, cacheDir: null }, [], {}).HOST).toBe('0.0.0.0');
    expect(local.CACHE_DIR).toBeUndefined();
    expect(local.OPEX_HOST).toBe('tray');
  });
  it('puts the cache where the installer or settings say', () => {
    const env = serverEnv(layout, 'D:\\data', { port: 6739, allowNetwork: false, dataDir: null, cacheDir: 'E:\\opex-cache' }, [], {});
    expect(env.CACHE_DIR).toBe('E:\\opex-cache');
    expect(parseServerSettings({ cacheDir: 'E:\\opex-cache' }).cacheDir).toBe(process.platform === 'win32' ? 'E:\\opex-cache' : null);
  });
  it('names what is missing from an incomplete install', () => {
    const missing = missingPieces(layout, (p) => !p.endsWith('ffmpeg.exe'));
    expect(missing).toEqual([layout.ffmpeg]);
  });
  it('recognises a port clash in the server output', () => {
    expect(isPortInUse('Error: listen EADDRINUSE: address already in use 127.0.0.1:6739')).toBe(true);
    expect(isPortInUse('opex listening')).toBe(false);
  });
  it('starts the tray as the same executable with --server', () => {
    expect(serverTrayCommand('C:\\opex\\opex.exe', true, 'ignored')).toEqual(['C:\\opex\\opex.exe', ['--server']]);
    expect(serverTrayCommand('electron.exe', false, 'E:\\app')).toEqual(['electron.exe', ['E:\\app', '--server']]);
  });
});

describe('log rotation', () => {
  it('keeps one previous log once the current one is too big', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-log-'));
    const file = path.join(dir, 'opex.log');
    fs.writeFileSync(file, 'x'.repeat(50));
    rotateLog(file, 100);
    expect(fs.existsSync(`${file}.1`)).toBe(false);
    rotateLog(file, 10);
    expect(fs.readFileSync(`${file}.1`, 'utf8')).toHaveLength(50);
    expect(fs.existsSync(file)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

// A stand-in for the opex server: answers /api/health, and on the IPC "shutdown" message writes a
// marker (proving it shut down cleanly rather than being killed) and exits.
const FAKE_SERVER = `
const http = require('node:http');
const fs = require('node:fs');
const s = http.createServer((req, res) => { res.writeHead(req.url === '/api/health' ? 200 : 404); res.end('{}'); });
s.on('error', (e) => { console.error(String(e)); process.exit(1); });
s.listen(Number(process.env.PORT), process.env.HOST, () => console.log('listening on ' + process.env.PORT));
process.on('message', (m) => { if (m === 'shutdown') { fs.writeFileSync(process.env.DATA_DIR + '/clean-exit', 'ok'); s.close(); process.exit(0); } });
`;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

describe('ServerProcess', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  function setup(port: number) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-host-'));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const layout = { node: process.execPath, serverDir: path.join(root, 'server'), webDir: path.join(root, 'web'), ffmpeg: path.join(root, 'ffmpeg', 'ffmpeg.exe') };
    fs.mkdirSync(path.join(layout.serverDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(layout.serverDir, 'dist', 'index.js'), FAKE_SERVER);
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    const states: ServerState[] = [];
    const proc = new ServerProcess({
      layout,
      dataDir: () => dataDir,
      settings: () => ({ port, allowNetwork: false, dataDir: null, cacheDir: null }),
      onState: (s) => states.push(s),
    });
    return { proc, states, dataDir };
  }

  const until = async (cond: () => boolean, ms = 10_000) => {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    return cond();
  };

  it('starts, reports running once healthy, and stops cleanly over IPC', async () => {
    const port = await freePort();
    const { proc, states, dataDir } = setup(port);
    proc.start();
    expect(await until(() => proc.state === 'running')).toBe(true);
    await proc.stop();
    expect(proc.state).toBe('stopped');
    expect(states).toEqual(['starting', 'running', 'stopped']);
    expect(fs.readFileSync(path.join(dataDir, 'clean-exit'), 'utf8')).toBe('ok');
    expect(fs.readFileSync(path.join(dataDir, 'logs', 'opex.log'), 'utf8')).toContain(`listening on ${port}`);
  });

  it('reports port-in-use when another program holds the port', async () => {
    const port = await freePort();
    const blocker = net.createServer().listen(port, '127.0.0.1');
    cleanups.push(() => blocker.close());
    await new Promise((r) => blocker.once('listening', r));
    const { proc } = setup(port);
    proc.start();
    expect(await until(() => proc.state === 'port-in-use')).toBe(true);
  });
});

describe('moving the data folder', () => {
  const make = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-move-'));
    const from = path.join(root, 'old');
    fs.mkdirSync(path.join(from, 'trickplay', '7'), { recursive: true });
    fs.writeFileSync(path.join(from, 'opex.db'), 'db');
    fs.writeFileSync(path.join(from, 'trickplay', '7', '0.jpg'), 'jpeg-bytes');
    return { root, from };
  };

  it('copies everything across drives, then removes the old folder', async () => {
    const { root, from } = make();
    const to = path.join(root, 'new');
    const seen: number[] = [];
    await moveDataFolder(from, to, (p) => seen.push(p.copiedBytes), { allowRename: false });
    expect(fs.readFileSync(path.join(to, 'opex.db'), 'utf8')).toBe('db');
    expect(fs.readFileSync(path.join(to, 'trickplay', '7', '0.jpg'), 'utf8')).toBe('jpeg-bytes');
    expect(fs.existsSync(from)).toBe(false);
    expect(seen.at(-1)).toBe(12);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('renames on the same drive, into an empty folder too', async () => {
    const { root, from } = make();
    const to = path.join(root, 'empty');
    fs.mkdirSync(to);
    await moveDataFolder(from, to);
    expect(fs.existsSync(path.join(to, 'opex.db'))).toBe(true);
    expect(fs.existsSync(from)).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('refuses a folder that already has files, or one inside the data folder', async () => {
    const { root, from } = make();
    const busy = path.join(root, 'busy');
    fs.mkdirSync(busy);
    fs.writeFileSync(path.join(busy, 'x.txt'), 'x');
    await expect(moveDataFolder(from, busy)).rejects.toThrow(/isn’t empty/);
    await expect(moveDataFolder(from, path.join(from, 'inner'))).rejects.toThrow(/outside/);
    expect(fs.existsSync(path.join(from, 'opex.db'))).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
