// The Windows installer (installer/Setup.cs), built with a tiny stand-in payload and run headless
// in a sandbox: /test-root puts AppData, the Start menu, the desktop and the registry entry under
// a temp folder, so nothing on this PC is touched.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const windows = process.platform === 'win32';
const sys32 = path.join(process.env.WINDIR ?? 'C:\\Windows', 'System32');

describe.skipIf(!windows)('opex Setup', () => {
  let tmp = '';
  let sandbox = '';
  let payload = '';
  const installDir = () => path.join(sandbox, 'AppData', 'Local', 'Programs', 'opex');

  const build = (version: string) => {
    const out = path.join(tmp, `opex-Setup-${version}.exe`);
    execFileSync(process.execPath, [path.join(root, 'scripts', 'build-installer.mjs'), '--payload', payload, '--out', out, '--version', version], { stdio: 'pipe' });
    return out;
  };
  const run = (exe: string, ...args: string[]) => {
    const r = spawnSync(exe, [`/test-root:${sandbox}`, '/auto', ...args], { timeout: 90_000 });
    const err = path.join(sandbox, 'setup-error.txt');
    if (fs.existsSync(err)) throw new Error(fs.readFileSync(err, 'utf8'));
    return r.status;
  };
  const registry = () => fs.readFileSync(path.join(sandbox, 'registry.txt'), 'utf8');
  const exists = (...p: string[]) => fs.existsSync(path.join(sandbox, ...p));

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opex-setup-'));
    sandbox = path.join(tmp, 'root');
    payload = path.join(tmp, 'payload');
    fs.mkdirSync(path.join(payload, 'resources', 'old'), { recursive: true });
    fs.mkdirSync(sandbox);
    fs.copyFileSync(path.join(sys32, 'PING.EXE'), path.join(payload, 'opex.exe'));
    fs.writeFileSync(path.join(payload, 'resources', 'old', 'gone.txt'), 'only in 1.0.0');
    fs.writeFileSync(path.join(payload, 'resources', 'kept.txt'), 'in both');
  });
  afterAll(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('installs: files, uninstaller, shortcuts, first-run server settings, Apps & features entry', () => {
    expect(run(build('1.0.0'))).toBe(0);
    for (const f of ['opex.exe', 'resources/kept.txt', 'resources/old/gone.txt', 'Uninstall opex.exe']) expect(fs.existsSync(path.join(installDir(), f))).toBe(true);
    expect(exists('StartMenu', 'opex Server.lnk')).toBe(true);
    expect(exists('StartMenu', 'opex Player.lnk')).toBe(true);
    expect(exists('Desktop', 'opex Player.lnk')).toBe(true);
    const settings = JSON.parse(fs.readFileSync(path.join(sandbox, 'AppData', 'Roaming', 'opex', 'tray', 'server-settings.json'), 'utf8'));
    expect(settings).toMatchObject({ port: 6739, allowNetwork: false, cacheDir: null, fromInstaller: true });
    expect(settings.dataDir).toBe(path.join(sandbox, 'AppData', 'Roaming', 'opex', 'server'));
    expect(registry()).toContain('DisplayVersion=1.0.0');
    expect(registry()).toContain(`InstallLocation=${installDir()}`);
    // The uninstaller is the setup program without the app inside it.
    expect(fs.statSync(path.join(installDir(), 'Uninstall opex.exe')).size).toBeLessThan(1_000_000);
    // A silent run says what it did, since it has no window.
    const log = fs.readFileSync(path.join(sandbox, 'AppData', 'Roaming', 'opex', 'setup-log.txt'), 'utf8');
    expect(log).toMatch(/opex 1\.0\.0 silent install started/);
    expect(log).toMatch(/Done/);
  });

  it('the uninstaller run silently without /uninstall changes nothing', () => {
    const r = spawnSync(path.join(installDir(), 'Uninstall opex.exe'), [`/test-root:${sandbox}`, '/auto'], { timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(fs.existsSync(path.join(installDir(), 'opex.exe'))).toBe(true);
    expect(fs.readFileSync(path.join(sandbox, 'AppData', 'Roaming', 'opex', 'setup-log.txt'), 'utf8')).toMatch(/Failed: .*incomplete/);
    // It refused (it has no app inside it to install); clear that so later runs start clean.
    const err = path.join(sandbox, 'setup-error.txt');
    expect(fs.readFileSync(err, 'utf8')).toMatch(/incomplete/);
    fs.rmSync(err);
  });

  it('updates over a running opex: closes it without closing itself, drops removed files, keeps settings', async () => {
    const settings = path.join(sandbox, 'AppData', 'Roaming', 'opex', 'tray', 'server-settings.json');
    fs.writeFileSync(settings, '{"port": 8080}');
    fs.rmSync(path.join(payload, 'resources', 'old'), { recursive: true });
    fs.writeFileSync(path.join(payload, 'resources', 'new.txt'), 'only in 1.1.0');
    const setup = build('1.1.0');

    // "opex" (a stand-in that doesn't know --quit) running from the install folder.
    const running = spawn(path.join(installDir(), 'opex.exe'), ['-n', '300', '127.0.0.1'], { stdio: 'ignore' });
    const exited = new Promise((ok) => running.once('exit', ok));
    await new Promise((ok) => setTimeout(ok, 500));

    expect(run(setup, '/player:0')).toBe(0);
    await exited;
    expect(fs.existsSync(path.join(installDir(), 'resources', 'new.txt'))).toBe(true);
    expect(fs.existsSync(path.join(installDir(), 'resources', 'old'))).toBe(false);
    expect(fs.existsSync(path.join(installDir(), 'resources', 'kept.txt'))).toBe(true);
    expect(registry()).toContain('DisplayVersion=1.1.0');
    expect(fs.readFileSync(settings, 'utf8')).toBe('{"port": 8080}');
    // Unticking the Player removes its shortcuts; the server's stays.
    expect(exists('StartMenu', 'opex Player.lnk')).toBe(false);
    expect(exists('Desktop', 'opex Player.lnk')).toBe(false);
    expect(exists('StartMenu', 'opex Server.lnk')).toBe(true);
  }, 90_000);

  it('opens the Player again after an update if Setup closed it, and can leave the server off', () => {
    const note = path.join(sandbox, 'AppData', 'Roaming', 'opex', 'reopen-player');
    const started = () => fs.readFileSync(path.join(sandbox, 'started.txt'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    const setup = build('1.2.0');
    expect(run(setup)).toBe(0);
    expect(started()).toEqual(['--server']);
    // The update keeps the Player unticked, as it was.
    expect(exists('Desktop', 'opex Player.lnk')).toBe(false);

    fs.writeFileSync(note, new Date().toISOString());
    expect(run(setup, '/noserver')).toBe(0);
    expect(started()).toEqual(['(player)']);
    expect(fs.existsSync(note)).toBe(false);

    // A note from long ago is ignored (and cleared).
    fs.writeFileSync(note, 'old');
    const old = new Date(Date.now() - 60 * 60_000);
    fs.utimesSync(note, old, old);
    expect(run(setup)).toBe(0);
    expect(started()).toEqual(['--server']);
    expect(fs.existsSync(note)).toBe(false);
  }, 90_000);

  it('uninstalls from its own folder, keeping library data unless asked', async () => {
    fs.mkdirSync(path.join(sandbox, 'AppData', 'Roaming', 'opex', 'server'), { recursive: true });
    fs.writeFileSync(path.join(sandbox, 'AppData', 'Roaming', 'opex', 'server', 'opex.db'), '');
    const uninstaller = path.join(installDir(), 'Uninstall opex.exe');
    // The copy in the install folder hands over to one in %TEMP%, which waits for it to exit.
    expect(spawnSync(uninstaller, ['/uninstall', `/test-root:${sandbox}`, '/auto'], { timeout: 30_000 }).status).toBe(0);
    for (let i = 0; i < 60 && fs.existsSync(installDir()); i++) await new Promise((ok) => setTimeout(ok, 500));
    expect(fs.existsSync(installDir())).toBe(false);
    expect(exists('registry.txt')).toBe(false);
    expect(exists('StartMenu', 'opex Server.lnk')).toBe(false);
    expect(exists('AppData', 'Roaming', 'opex', 'server', 'opex.db')).toBe(true);
    expect(exists('setup-error.txt')).toBe(false);
  }, 60_000);

  it('finds an install that has no Apps & features entry from its Start menu shortcut', () => {
    const box = path.join(tmp, 'by-shortcut');
    const existing = path.join(box, 'Apps', 'opex');
    fs.mkdirSync(existing, { recursive: true });
    fs.mkdirSync(path.join(box, 'StartMenu'));
    fs.copyFileSync(path.join(sys32, 'PING.EXE'), path.join(existing, 'opex.exe'));
    const lnk = path.join(box, 'StartMenu', 'opex Server.lnk');
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)}); $s.TargetPath = ${q(path.join(existing, 'opex.exe'))}; $s.Arguments = '--server'; $s.Save()`]);
    const r = spawnSync(build('1.1.0'), [`/test-root:${box}`, '/auto'], { timeout: 90_000 });
    expect(fs.existsSync(path.join(box, 'setup-error.txt')) ? fs.readFileSync(path.join(box, 'setup-error.txt'), 'utf8') : '').toBe('');
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(existing, 'resources', 'kept.txt'))).toBe(true);
    expect(fs.existsSync(path.join(box, 'AppData', 'Local', 'Programs', 'opex'))).toBe(false);
    expect(fs.readFileSync(path.join(box, 'registry.txt'), 'utf8')).toContain(`InstallLocation=${existing}`);
  });

  it('refuses to install the program into the library data folder', () => {
    const box = path.join(tmp, 'into-data');
    const data = path.join(box, 'Library', 'opex');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'opex.db'), '');
    const r = spawnSync(build('1.1.0'), [`/test-root:${box}`, '/auto', `/dir:${data}`], { timeout: 90_000 });
    expect(r.status).toBe(1);
    expect(fs.readFileSync(path.join(box, 'setup-error.txt'), 'utf8')).toContain('where opex keeps your library data');
    expect(fs.readdirSync(data)).toEqual(['opex.db']);
  });

  it('deletes library data only when asked, and only from a folder that is opex’s', async () => {
    expect(run(build('1.1.0'))).toBe(0);
    const stranger = path.join(tmp, 'not-opex');
    fs.mkdirSync(stranger);
    fs.writeFileSync(path.join(stranger, 'keep.txt'), 'someone else’s');
    const settings = path.join(sandbox, 'AppData', 'Roaming', 'opex', 'tray', 'server-settings.json');
    fs.writeFileSync(settings, JSON.stringify({ dataDir: stranger }));
    const copy = path.join(tmp, 'uninstall-copy.exe');
    fs.copyFileSync(path.join(installDir(), 'Uninstall opex.exe'), copy);
    const r = spawnSync(copy, [`/uninstall-run:${installDir()}`, `/test-root:${sandbox}`, '/auto', '/delete-data'], { timeout: 30_000 });
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(stranger, 'keep.txt'))).toBe(true);
    expect(exists('AppData', 'Roaming', 'opex')).toBe(false);
    expect(fs.existsSync(installDir())).toBe(false);
  }, 60_000);
});
