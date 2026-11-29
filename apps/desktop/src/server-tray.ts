/**
 * opex Server: `opex.exe --server`. No window of its own: a tray icon that runs the bundled
 * server, starts with Windows, and keeps going whether or not the opex Player is open. The web UI
 * opens in the default browser, so phones and other PCs use the same server.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, shell, Tray, type IpcMainInvokeEvent } from 'electron';
import {
  hasOpexData,
  loadServerSettings,
  missingPieces,
  moveDataFolder,
  type MoveProgress,
  saveServerSettings,
  serverLayout,
  ServerProcess,
  type ServerSettings,
  type ServerState,
} from './server-host';

const LOGIN_ITEM_NAME = 'opex Server';

/** IPv4 addresses other devices on the network could use. */
function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

export function runServerTray(assets: string): void {
  // Its own profile folder, so it runs alongside the Player (each has a single-instance lock).
  app.setPath('userData', path.join(app.getPath('appData'), 'opex', 'tray'));
  if (!app.requestSingleInstanceLock()) {
    // Another copy is running: it gets our arguments (--quit closes it) and this one ends.
    app.quit();
    return;
  }
  // --quit with nothing running: nothing to close.
  if (process.argv.includes('--quit')) {
    app.exit(0);
    return;
  }
  app.setAppUserModelId('com.opex.server');

  const defaultDataDir = path.join(app.getPath('appData'), 'opex', 'server');
  const settingsFile = path.join(app.getPath('userData'), 'server-settings.json');
  // The installer can write the settings (port, folders) and mark them `fromInstaller`: then
  // this first start skips the welcome window and goes straight to the server.
  const fromInstaller = readFromInstaller(settingsFile);
  const firstRun = !fs.existsSync(settingsFile) || fromInstaller;
  let settings: ServerSettings = loadServerSettings(settingsFile);
  const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'vendor');
  const layout = serverLayout(resources);

  let tray: Tray | null = null;
  let settingsWin: BrowserWindow | null = null;
  let quitting = false;
  let openWhenReady = firstRun;
  /** First run: the welcome window chooses port and data folder before anything starts. */
  let welcoming = false;
  let started = false;
  /** A data folder move in progress (the server is stopped meanwhile). */
  let moving: (MoveProgress & { to: string; error: string | null }) | null = null;
  const dataDirOf = () => settings.dataDir ?? defaultDataDir;

  const loginArgs = () => (app.isPackaged ? ['--server'] : [app.getAppPath(), '--server']);
  const startsAtLogin = () => app.getLoginItemSettings({ args: loginArgs(), name: LOGIN_ITEM_NAME } as Electron.LoginItemSettingsOptions).openAtLogin;
  const setStartAtLogin = (on: boolean) => app.setLoginItemSettings({ openAtLogin: on, args: loginArgs(), name: LOGIN_ITEM_NAME });

  const server = new ServerProcess({
    layout,
    dataDir: dataDirOf,
    settings: () => settings,
    onState: (s) => onState(s),
  });

  function notify(title: string, body: string) {
    if (Notification.isSupported()) new Notification({ title, body, icon: path.join(assets, 'icon.png') }).show();
  }

  function onState(s: ServerState) {
    refreshMenu();
    if (s === 'running' && openWhenReady) {
      openWhenReady = false;
      void shell.openExternal(server.url);
    }
    if (s === 'port-in-use') notify('opex Server couldn’t start', `Port ${settings.port} is used by another program. Choose another port in opex Server settings.`);
    if (s === 'failed' && !quitting) notify('opex Server stopped', 'It exited unexpectedly. “Show logs” in the tray menu has the details.');
  }

  function statusLabel(): string {
    switch (server.state) {
      case 'running':
        return `Running on port ${settings.port}`;
      case 'starting':
        return 'Starting…';
      case 'stopped':
        return moving && !moving.error ? 'Moving the data folder…' : 'Stopped';
      case 'port-in-use':
        return `Port ${settings.port} is in use: change it in Settings`;
      case 'failed':
        return 'Stopped unexpectedly: see logs';
      default:
        return 'Stopped';
    }
  }

  function openPlayer() {
    const args = app.isPackaged ? [] : [app.getAppPath()];
    spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
  }

  function refreshMenu() {
    if (!tray) return;
    const running = server.state === 'running';
    tray.setToolTip(`opex Server: ${statusLabel()}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `opex Server ${app.getVersion()}`, enabled: false },
        { label: statusLabel(), enabled: false },
        { type: 'separator' },
        { label: 'Open opex in your browser', enabled: running, click: () => void shell.openExternal(server.url) },
        { label: 'Open the opex Player', click: openPlayer },
        { type: 'separator' },
        {
          label: 'Allow other devices on my network',
          type: 'checkbox',
          checked: settings.allowNetwork,
          click: (i) => void applySettings({ ...settings, allowNetwork: i.checked }),
        },
        { label: 'Start with Windows', type: 'checkbox', checked: startsAtLogin(), click: (i) => setStartAtLogin(i.checked) },
        { label: 'Settings…', click: () => openSettings() },
        { type: 'separator' },
        { label: 'Show logs', click: () => void shell.openPath(path.dirname(server.logFile)) },
        { label: 'Restart server', click: () => void server.restart() },
        { label: 'Quit opex Server', click: () => void quit() },
      ]),
    );
  }

  function startServer() {
    if (started) return;
    started = true;
    const missing = missingPieces(layout);
    if (missing.length) {
      refreshMenu();
      notify('opex Server is incomplete', `Missing: ${missing.map((m) => path.basename(m)).join(', ')}. Reinstall opex.`);
      return;
    }
    server.start();
    refreshMenu();
  }

  async function applySettings(next: ServerSettings) {
    const changed = next.port !== settings.port || next.allowNetwork !== settings.allowNetwork || next.dataDir !== settings.dataDir || next.cacheDir !== settings.cacheDir;
    settings = next;
    saveServerSettings(settingsFile, settings);
    refreshMenu();
    if (!started) startServer();
    else if (changed) await server.restart();
    if (next.allowNetwork) {
      const addrs = lanAddresses();
      if (addrs.length) notify('opex is on your network', `Other devices can open http://${addrs[0]}:${settings.port}`);
    }
  }

  function openSettings(welcome = false) {
    if (settingsWin && !settingsWin.isDestroyed()) return settingsWin.focus();
    welcoming = welcome;
    settingsWin = new BrowserWindow({
      width: 560,
      height: welcome ? 680 : 620,
      resizable: false,
      minimizable: false,
      maximizable: false,
      title: welcome ? 'Welcome to opex Server' : 'opex Server settings',
      icon: path.join(assets, 'icon.png'),
      backgroundColor: '#141414',
      autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
    });
    void settingsWin.loadFile(path.join(assets, 'server.html'), welcome ? { search: 'welcome=1' } : undefined);
    settingsWin.on('closed', () => {
      settingsWin = null;
      // Closed the welcome window without choosing: start with what's there (the defaults).
      if (welcoming && !started) startServer();
      welcoming = false;
    });
  }

  const fromSettings = (e: IpcMainInvokeEvent) => !!settingsWin && e.sender === settingsWin.webContents;
  ipcMain.handle('server:get', (e) => {
    if (!fromSettings(e)) return null;
    return {
      settings,
      startAtLogin: startsAtLogin(),
      state: server.state,
      url: server.url,
      lan: lanAddresses().map((a) => `http://${a}:${settings.port}`),
      dataDir: dataDirOf(),
      defaultDataDir,
      hasData: hasOpexData(dataDirOf()),
      move: moving,
      welcome: welcoming,
      version: app.getVersion(),
    };
  });
  ipcMain.handle('server:save', async (e, patch: Partial<ServerSettings> & { startAtLogin?: boolean; moveData?: boolean }) => {
    if (!fromSettings(e)) throw new Error('Not allowed');
    if (moving && !moving.error) throw new Error('Wait for the move to finish');
    const port = Number(patch.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a port from 1024 to 65535');
    if (typeof patch.startAtLogin === 'boolean') setStartAtLogin(patch.startAtLogin);
    const dataDir = typeof patch.dataDir === 'string' && patch.dataDir.trim() ? patch.dataDir.trim() : null;
    if (dataDir && !path.isAbsolute(dataDir)) throw new Error('Choose a full folder path, e.g. E:\\opex-server');
    const current = dataDirOf();
    const target = dataDir ?? defaultDataDir;
    if (patch.moveData === true && path.resolve(target) !== path.resolve(current) && hasOpexData(current) && !hasOpexData(target)) {
      // Move the library: stop the server, move the folder, start again from the new place.
      moving = { to: target, copiedBytes: 0, totalBytes: 0, error: null };
      refreshMenu();
      await server.stop();
      try {
        await moveDataFolder(current, target, (p) => moving && Object.assign(moving, p));
      } catch (err) {
        moving.error = (err as Error).message;
        server.start();
        refreshMenu();
        throw new Error(`Couldn’t move the data folder: ${moving.error}. Nothing was changed.`);
      }
      moving = null;
    }
    if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
    await applySettings({ port, allowNetwork: patch.allowNetwork === true, dataDir: dataDir && path.resolve(dataDir) !== path.resolve(defaultDataDir) ? dataDir : null, cacheDir: settings.cacheDir });
    welcoming = false;
    return { ok: true };
  });
  ipcMain.handle('server:pick-folder', async (e) => {
    if (!fromSettings(e) || !settingsWin) return null;
    const r = await dialog.showOpenDialog(settingsWin, { title: 'Where opex keeps its data', defaultPath: dataDirOf(), properties: ['openDirectory', 'createDirectory'] });
    const dir = r.canceled ? null : (r.filePaths[0] ?? null);
    return dir ? { dir, hasData: hasOpexData(dir) } : null;
  });
  ipcMain.handle('server:check-folder', (e, dir: unknown) => {
    if (!fromSettings(e) || typeof dir !== 'string' || !path.isAbsolute(dir)) return { hasData: false };
    return { hasData: hasOpexData(dir) };
  });
  ipcMain.handle('server:open-data', (e) => {
    if (!fromSettings(e)) return;
    void shell.openPath(dataDirOf());
  });

  async function quit() {
    quitting = true;
    tray?.destroy();
    tray = null;
    await server.stop();
    app.quit();
  }

  app.on('second-instance', (_e, argv) => {
    // The installer, before replacing the files: stop the server cleanly and quit.
    if (argv.includes('--quit')) {
      void quit();
      return;
    }
    // The Player starting a server it found down: this one is already up, so nothing to show.
    if (argv.includes('--background')) return;
    if (server.state === 'running') void shell.openExternal(server.url);
    else openSettings();
  });
  app.on('window-all-closed', () => {
    /* the tray keeps it running */
  });
  app.on('before-quit', (e) => {
    if (!quitting) {
      e.preventDefault();
      void quit();
    }
  });

  void app.whenReady().then(() => {
    const img = nativeImage.createFromPath(path.join(assets, 'tray.png')).resize({ width: 16, height: 16, quality: 'best' });
    tray = new Tray(img);
    tray.on('click', () => tray?.popUpContextMenu());
    tray.on('double-click', () => {
      if (server.state === 'running') void shell.openExternal(server.url);
    });
    refreshMenu();
    if (firstRun) {
      setStartAtLogin(true);
      if (fromInstaller) {
        saveServerSettings(settingsFile, settings);
        startServer();
        return;
      }
      openSettings(true);
      return;
    }
    startServer();
  });
}

/** True when the settings file was written by the installer and hasn't been used yet. */
function readFromInstaller(file: string): boolean {
  try {
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as { fromInstaller?: unknown }).fromInstaller === true;
  } catch {
    return false;
  }
}
