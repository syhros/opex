import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveTrustedProxies } from './auth/trustedProxies';

function env(name: string, fallback?: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function bool(name: string, fallback: boolean): boolean {
  const v = env(name);
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function int(name: string, fallback: number): number {
  const v = env(name);
  const n = v ? Number.parseInt(v, 10) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
}

function findFfmpeg(): { ffmpeg: string; ffprobe: string } {
  const explicit = env('FFMPEG_PATH');
  if (explicit) {
    const dir = path.dirname(explicit);
    const ext = path.extname(explicit);
    return { ffmpeg: explicit, ffprobe: env('FFPROBE_PATH', path.join(dir, `ffprobe${ext}`))! };
  }
  const candidates = [
    '/usr/lib/jellyfin-ffmpeg/ffmpeg',
    'C:\\Program Files\\Jellyfin\\Server\\ffmpeg.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      const dir = path.dirname(c);
      const ext = path.extname(c);
      return { ffmpeg: c, ffprobe: path.join(dir, `ffprobe${ext}`) };
    }
  }
  return { ffmpeg: 'ffmpeg', ffprobe: env('FFPROBE_PATH', 'ffprobe')! };
}

/**
 * The server's own version, from its package.json: the nearest one named @opex/server above this
 * file (src/config.ts in development, dist/index.js once built or deployed).
 */
export function serverPackageVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    const file = path.join(dir, 'package.json');
    try {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { name?: string; version?: string };
      if (pkg.name === '@opex/server' && pkg.version) return pkg.version;
    } catch {
      // not here
    }
    dir = path.dirname(dir);
  }
  return '0.0.0-dev';
}

export interface Config {
  env: 'development' | 'production' | 'test';
  host: string;
  port: number;
  dataDir: string;
  cacheDir: string;
  dbPath: string;
  webDist: string | null;
  /** Folders an admin may pick library paths from (folder browser). */
  mediaRoots: string[];
  ffmpegPath: string;
  ffprobePath: string;
  tmdbApiKey: string | null;
  tmdbApiBase: string;
  tmdbImageBase: string;
  openSubtitlesApiBase: string;
  /** AniList's GraphQL API, for anime that TMDB can't find or numbers differently. */
  anilistApiBase: string;
  /** The anime ID mapping list (AniList ↔ TMDB, with seasons and episode offsets). */
  animeIdsUrl: string;
  /** "auto" | "true" | "false" */
  cookieSecure: 'auto' | 'true' | 'false';
  /**
   * Peers (IPs or IPv4 CIDRs) besides loopback whose Tailscale identity headers are trusted,
   * e.g. the Docker bridge gateway that `tailscale serve` on the host arrives through
   * (TRUSTED_PROXIES=gateway; see auth/trustedProxies.ts).
   */
  trustedProxies: string[];
  /** Problems found while reading TRUSTED_PROXIES, logged at start. */
  trustedProxyWarnings: string[];
  sessionDays: number;
  logLevel: string;
  /** Disable the GPU probe entirely (CPU-only hosts / CI). */
  disableHw: boolean;
  /** The sharing port friends' servers reach (only token requests are answered there). */
  sharePort: number;
  /** Where the sharing port listens in Tailscale mode; router mode always uses every interface. */
  shareHost: string;
  /** Skip starting background workers (unit tests). */
  workers: boolean;
  watcherPolling: boolean;
  version: string;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const nodeEnv = (env('NODE_ENV', 'development') as Config['env']) ?? 'development';
  const dataDir = path.resolve(env('DATA_DIR', './data')!);
  const cacheDir = path.resolve(env('CACHE_DIR', path.join(dataDir, 'cache'))!);
  const ff = findFfmpeg();
  const webDistEnv = env('WEB_DIST');
  const defaultDist = path.resolve(process.cwd(), '../web/dist');
  const webDist = webDistEnv ? path.resolve(webDistEnv) : fs.existsSync(defaultDist) ? defaultDist : null;
  const proxies = resolveTrustedProxies(env('TRUSTED_PROXIES', '') ?? '', env('PUBLISHED_BIND'));
  const cfg: Config = {
    env: nodeEnv,
    host: env('HOST', '0.0.0.0')!,
    port: int('PORT', 6739),
    dataDir,
    cacheDir,
    dbPath: path.join(dataDir, 'opex.db'),
    webDist,
    mediaRoots: (env('MEDIA_ROOTS', '/media') ?? '/media')
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter(Boolean),
    ffmpegPath: ff.ffmpeg,
    ffprobePath: ff.ffprobe,
    tmdbApiKey: env('TMDB_API_KEY') ?? null,
    tmdbApiBase: env('TMDB_API_BASE', 'https://api.themoviedb.org/3')!,
    tmdbImageBase: env('TMDB_IMAGE_BASE', 'https://image.tmdb.org/t/p')!,
    openSubtitlesApiBase: env('OPENSUBTITLES_API_BASE', 'https://api.opensubtitles.com/api/v1')!,
    anilistApiBase: env('ANILIST_API_BASE', 'https://graphql.anilist.co')!,
    animeIdsUrl: env('ANIME_IDS_URL', 'https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json')!,
    cookieSecure: (env('COOKIE_SECURE', 'auto') as Config['cookieSecure']) ?? 'auto',
    trustedProxies: proxies.proxies,
    trustedProxyWarnings: proxies.warnings,
    sessionDays: int('SESSION_DAYS', 90),
    logLevel: env('LOG_LEVEL', nodeEnv === 'production' ? 'info' : 'debug')!,
    disableHw: bool('DISABLE_HW', false),
    sharePort: int('SHARE_PORT', 6740),
    shareHost: env('SHARE_HOST', '127.0.0.1')!,
    workers: bool('WORKERS', true),
    watcherPolling: bool('WATCHER_POLLING', false),
    version: env('OPEX_VERSION') ?? serverPackageVersion(),
    ...overrides,
  };
  return cfg;
}
