/** Desktop settings: a small JSON file in the app's userData folder. */
import fs from 'node:fs';
import path from 'node:path';

export interface DesktopConfig {
  /** opex server the window loads (local, LAN or tailnet address). */
  serverUrl: string;
  /** Start opex Server on this PC (opex.exe --server) when the address is local and nothing answers. */
  startServer: boolean;
  /** mpv.exe to use; empty = bundled copy, then PATH. */
  mpvPath: string;
  /** Closing the window keeps opex in the tray. */
  closeToTray: boolean;
  /** Pass Dolby/DTS bitstreams to an AV receiver instead of decoding them. */
  audioPassthrough: boolean;
  bounds: { x?: number; y?: number; width: number; height: number; maximized: boolean };
}

export const DEFAULT_CONFIG: DesktopConfig = {
  serverUrl: 'http://127.0.0.1:6739',
  startServer: true,
  mpvPath: '',
  closeToTray: true,
  audioPassthrough: false,
  bounds: { width: 1280, height: 800, maximized: false },
};

/** Normalise a server URL typed by a person: scheme, no trailing slash. Throws if unusable. */
export function normaliseServerUrl(input: string): string {
  let s = input.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^https?:\/\//i.test(s)) throw new Error('Use an http:// or https:// address');
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  const u = new URL(s);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Use an http:// or https:// address');
  return u.origin;
}

export function parseConfig(raw: unknown): DesktopConfig {
  const c = { ...DEFAULT_CONFIG, ...(raw && typeof raw === 'object' ? (raw as Partial<DesktopConfig>) : {}) };
  try {
    c.serverUrl = normaliseServerUrl(c.serverUrl);
  } catch {
    c.serverUrl = DEFAULT_CONFIG.serverUrl;
  }
  c.bounds = { ...DEFAULT_CONFIG.bounds, ...(c.bounds ?? {}) };
  return c;
}

export class ConfigStore {
  private value: DesktopConfig;
  constructor(private readonly file: string) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* first run or unreadable: defaults */
    }
    this.value = parseConfig(raw);
  }
  get(): DesktopConfig {
    return this.value;
  }
  set(patch: Partial<DesktopConfig>): DesktopConfig {
    this.value = parseConfig({ ...this.value, ...patch });
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.value, null, 2));
    return this.value;
  }
}

/** First existing mpv.exe: configured path, bundled copy, then PATH. */
export function findMpv(configured: string, bundledDirs: string[], envPath = process.env.PATH ?? ''): string | null {
  const candidates = [
    configured,
    ...bundledDirs.map((d) => path.join(d, 'mpv.exe')),
    ...envPath.split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'mpv.exe')),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}
