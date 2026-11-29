/**
 * Downloads: Prowlarr search → qBittorrent → the library.
 *
 * As soon as qBittorrent knows a torrent's files, opex renames them to clean library names
 * and moves the torrent into its library folder (qBittorrent does the moving, so it keeps
 * seeding from there). Files are downloaded in order, first and last pieces first, so a film
 * can be watched before it finishes: the scanner leaves a file alone until its start and end
 * are on disk, and playback reads it through a gate that waits for pieces that aren't there
 * yet. "Watch now" opens once the rest will arrive at least 5 minutes before playback needs it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  DEFAULT_DOWNLOAD_SETTINGS,
  WATCH_NOW_BUFFER_S,
  type DownloadFileInfo,
  type DownloadInfo,
  type DownloadSettings,
  type DownloadSettingsPatch,
  type DownloadSettingsResponse,
  type DownloadState,
  type DownloadTestResult,
  type Release,
  type ReleaseSearchInput,
  type ReleaseSearchResponse,
} from '@opex/shared';
import { eq, isNotNull, isNull } from 'drizzle-orm';
import { HttpError, type AuthUser } from '../auth/auth';
import type { Ctx } from '../context';
import { downloads, libraries, type Download, type PlannedFile } from '../db/schema';
import { row } from '../dto/queries';
import { isWithin } from '../library/paths';
import { getTmdb } from '../metadata/tmdb';
import { JackettClient, type ReleaseSearch } from './indexers';
import {
  DelugeClient,
  TORRENT_CLIENT_NAMES,
  TransmissionClient,
  UTorrentClient,
  type TorrentClient,
} from './torrentClients';
import {
  ProwlarrClient,
  QbitClient,
  ServiceError,
  type ProwlarrRelease,
  type QbitFile,
  type QbitTorrent,
} from './clients';
import { planTorrent } from './plan';
import { parseQuality, parseScope, qualityRank, releaseTitle, sameTitle } from './release';
import { magnetInfoHash, torrentInfoHash } from './torrent';

const SETTINGS_KEY = 'downloads';
const SECRETS_KEY = 'downloads_secrets';
const POLL_MS = 2000;
const SEARCH_TTL_MS = 60 * 60_000;
const GATE_CHUNK = 1024 * 1024;
const GATE_TIMEOUT_MS = 15 * 60_000;
/** Completed downloads stay listed this long. */
const KEEP_COMPLETED_MS = 3 * 24 * 3600_000;

interface Secrets {
  prowlarrApiKey?: string;
  jackettApiKey?: string;
  qbitPassword?: string;
}

interface CachedRelease {
  rel: ProwlarrRelease;
  input: {
    kind: 'movie' | 'show';
    tmdbId: number;
    title: string;
    year: number | null;
    season: number | null;
    episode: number | null;
  };
  at: number;
}

interface Live {
  torrent: QbitTorrent;
  files: QbitFile[];
  pieceSize?: number;
  pieces?: { at: number; states: number[] };
  /** When opex last asked qBittorrent to move the torrent into the library. */
  movedAt?: number;
  /** qBittorrent still hasn't moved it (shown as the error until it has). */
  moveProblem?: string;
}

/** Paths as qBittorrent reports them, comparable across slash styles and Windows case. */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-z]:/i.test(s) ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}

/** How long qBittorrent gets to finish a move before opex calls it stuck (and asks again). */
const MOVE_GRACE_MS = 15_000;

interface TitleInfo {
  title: string;
  year: number | null;
  titles: string[];
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });

const winLike = process.platform === 'win32';
const keyOf = (p: string) => {
  const r = path.resolve(p);
  return winLike ? r.toLowerCase() : r;
};

export function mapQbitState(s: string): DownloadState {
  if (s === 'metaDL' || s === 'forcedMetaDL') return 'metadata';
  if (s === 'stalledDL') return 'stalled';
  if (s === 'pausedDL' || s === 'stoppedDL') return 'paused';
  if (s === 'error' || s === 'missingFiles') return 'error';
  if (/UP$/.test(s) || s === 'uploading') return 'completed';
  return 'downloading';
}

/** Watch-now rule: the rest of the file arrives at least WATCH_NOW_BUFFER_S before playback needs it. */
export function watchVerdict(f: {
  progress: number;
  inLibrary: boolean;
  held: boolean;
  /** The last piece isn't in yet, so the file can't be read (probed) yet. */
  endPending?: boolean;
  runtimeS: number | null;
  etaS: number | null;
}): { canWatch: boolean; note: string | null } {
  if (f.progress >= 1)
    return f.inLibrary
      ? { canWatch: true, note: null }
      : { canWatch: false, note: 'Adding to the library…' };
  // How long until the rest arrives 5 minutes ahead of playback, when that's known.
  const wait = f.runtimeS && f.etaS !== null ? f.etaS + WATCH_NOW_BUFFER_S - f.runtimeS : null;
  const slow = wait !== null && wait > 0 ? `Ready to watch in about ${waitText(wait)}` : null;
  if (f.held) return { canWatch: false, note: slow ?? 'Waiting for the start of the file' };
  if (f.endPending) return { canWatch: false, note: slow ?? 'Waiting for the end of the file' };
  if (!f.inLibrary) return { canWatch: false, note: 'Adding to the library…' };
  if (!f.runtimeS) return { canWatch: false, note: 'Working out the running time…' };
  if (f.etaS === null) return { canWatch: false, note: 'Not downloading right now' };
  if (wait! <= 0) return { canWatch: true, note: null };
  return { canWatch: false, note: slow };
}

/** "8 min", "2 h 10 min", "about a day" style, for watch-now waits. */
function waitText(s: number): string {
  const min = Math.max(1, Math.ceil(s / 60));
  if (min < 90) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h >= 48) return `${Math.round(h / 24)} days`;
  const m = Math.round((min - h * 60) / 10) * 10;
  return m && h < 10 ? `${h} h ${m} min` : `${h} h`;
}

export class DownloadService {
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private searches = new Map<string, CachedRelease>();
  private live = new Map<number, Live>();
  /** Files whose start isn't on disk yet: the scanner leaves them alone. */
  private held = new Set<string>();
  /** Videos whose last piece isn't on disk yet: ffprobe waits for it. */
  private endPending = new Set<string>();
  /** Files in unfinished downloads: read through the gate. */
  private partial = new Map<string, { downloadId: number; index: number }>();
  private tokens = new Map<string, string>();
  private lastSent = new Map<number, string>();
  private qbit: { key: string; client: TorrentClient } | null = null;

  constructor(private readonly ctx: Ctx) {}

  // ── Settings ─────────────────────────────────────────────────────────

  settings(): DownloadSettings {
    const stored = this.ctx.settings.getValue<Partial<DownloadSettings>>(SETTINGS_KEY) ?? {};
    const s = { ...DEFAULT_DOWNLOAD_SETTINGS, ...stored };
    const paths = this.libraryPaths();
    if (!s.moviesPath) s.moviesPath = paths.movies[0] ?? '';
    if (!s.showsPath) s.showsPath = paths.shows[0] ?? '';
    return s;
  }

  private secrets(): Secrets {
    return this.ctx.settings.getValue<Secrets>(SECRETS_KEY) ?? {};
  }

  private libraryPaths(): { movies: string[]; shows: string[] } {
    const out = { movies: [] as string[], shows: [] as string[] };
    for (const l of this.ctx.db.select().from(libraries).all())
      (l.type === 'movies' ? out.movies : out.shows).push(...l.paths);
    return out;
  }

  settingsResponse(): DownloadSettingsResponse {
    const s = this.settings();
    const sec = this.secrets();
    return {
      ...s,
      prowlarrApiKeySet: !!sec.prowlarrApiKey,
      jackettApiKeySet: !!sec.jackettApiKey,
      qbitPasswordSet: !!sec.qbitPassword,
      configured: !!(
        (s.searchProvider === 'jackett' ? s.jackettUrl && sec.jackettApiKey : s.prowlarrUrl && sec.prowlarrApiKey) && s.qbitUrl
      ),
      libraryPaths: this.libraryPaths(),
    };
  }

  updateSettings(patch: DownloadSettingsPatch): DownloadSettingsResponse {
    const { prowlarrApiKey, jackettApiKey, qbitPassword, ...rest } = patch;
    const paths = this.libraryPaths();
    if (rest.moviesPath && !paths.movies.some((p) => keyOf(p) === keyOf(rest.moviesPath!))) {
      throw new HttpError(400, 'bad_path', 'Pick one of your film library folders');
    }
    if (rest.showsPath && !paths.shows.some((p) => keyOf(p) === keyOf(rest.showsPath!))) {
      throw new HttpError(400, 'bad_path', 'Pick one of your TV library folders');
    }
    const stored = this.ctx.settings.getValue<Partial<DownloadSettings>>(SETTINGS_KEY) ?? {};
    const clean = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    this.ctx.settings.setValue(SETTINGS_KEY, { ...stored, ...clean });
    if (prowlarrApiKey !== undefined || jackettApiKey !== undefined || qbitPassword !== undefined) {
      const sec = this.secrets();
      if (prowlarrApiKey !== undefined) sec.prowlarrApiKey = prowlarrApiKey || undefined;
      if (jackettApiKey !== undefined) sec.jackettApiKey = jackettApiKey || undefined;
      if (qbitPassword !== undefined) sec.qbitPassword = qbitPassword || undefined;
      this.ctx.settings.setValue(SECRETS_KEY, sec);
    }
    this.qbit = null;
    this.kick();
    return this.settingsResponse();
  }

  /** The search source in use (Prowlarr or Jackett). */
  private prowlarr(): ReleaseSearch {
    const s = this.settings();
    if (s.searchProvider === 'jackett') {
      const key = this.secrets().jackettApiKey;
      if (!s.jackettUrl || !key) throw new HttpError(409, 'prowlarr_not_set_up', 'Add your Jackett address and API key in Settings → Downloads');
      return new JackettClient(s.jackettUrl, key);
    }
    const key = this.secrets().prowlarrApiKey;
    if (!s.prowlarrUrl || !key)
      throw new HttpError(
        409,
        'prowlarr_not_set_up',
        'Add your Prowlarr address and API key in Settings → Downloads',
      );
    return new ProwlarrClient(s.prowlarrUrl, key);
  }

  /** The torrent client in use; the qbit* settings hold its address and sign-in. */
  private client(): TorrentClient {
    const s = this.settings();
    const name = TORRENT_CLIENT_NAMES[s.torrentClient] ?? 'qBittorrent';
    if (!s.qbitUrl)
      throw new HttpError(
        409,
        'qbit_not_set_up',
        `Add your ${name} address in Settings → Downloads`,
      );
    const pw = this.secrets().qbitPassword ?? '';
    const key = [s.torrentClient, s.qbitUrl, s.qbitUsername, pw].join('\n');
    if (this.qbit?.key !== key) {
      const client: TorrentClient =
        s.torrentClient === 'transmission'
          ? new TransmissionClient(s.qbitUrl, s.qbitUsername, pw)
          : s.torrentClient === 'deluge'
            ? new DelugeClient(s.qbitUrl, pw)
            : s.torrentClient === 'utorrent'
              ? new UTorrentClient(s.qbitUrl, s.qbitUsername, pw)
              : new QbitClient(s.qbitUrl, s.qbitUsername, pw);
      this.qbit = { key, client };
    }
    return this.qbit.client;
  }

  /** Files are renamed and moved into the library, unless the person chose (or the client forces) leaving them. */
  private organizes(client: TorrentClient): boolean {
    return client.canOrganize && this.settings().organize !== 'leave';
  }

  async test(): Promise<DownloadTestResult> {
    const out: DownloadTestResult = {
      prowlarr: { ok: false, message: '' },
      qbit: { ok: false, message: '' },
    };
    try {
      const p = this.prowlarr();
      const st = await p.status();
      const n = await p.indexerCount();
      out.prowlarr = {
        ok: n > 0,
        message:
          n > 0
            ? `${p.name}${st.version ? ` ${st.version}` : ''}, ${n} indexer${n === 1 ? '' : 's'}`
            : `${p.name} has no indexers turned on`,
        indexers: n,
      };
    } catch (err) {
      out.prowlarr = { ok: false, message: (err as Error).message };
    }
    try {
      const qbit = this.client();
      const v = await qbit.version();
      let note = '';
      const save = await qbit.defaultSavePath().catch(() => null);
      if (save && this.autoMap(save)) {
        const s = this.settings();
        note = ` · folders: ${s.remotePathPrefix} = ${s.localPathPrefix}`;
      } else if (save && !this.reachable(save)) {
        note = ` · it saves to ${save}, which opex can’t see: set the folder mapping below`;
      }
      if (save && !this.organizes(qbit) && !this.inLibrary(this.toLocal(save))) {
        note += ` · downloads stay in ${save}: add that folder to a library so they show up`;
      }
      out.qbit = { ok: true, message: `${TORRENT_CLIENT_NAMES[qbit.kind]} ${v}${note}`, version: v };
    } catch (err) {
      out.qbit = { ok: false, message: (err as Error).message };
    }
    return out;
  }

  // ── Paths (qBittorrent may see the disk under another prefix) ─────────

  toRemote(local: string): string {
    const { localPathPrefix: lp, remotePathPrefix: rp } = this.settings();
    if (!lp || !rp || !isWithin(lp, local) || keyOf(lp) === keyOf(local)) return local;
    const rest = path.relative(path.resolve(lp), path.resolve(local)).split(/[\\/]+/);
    const winRemote = /^[a-z]:/i.test(rp) || rp.includes('\\');
    return [rp.replace(/[\\/]+$/, ''), ...rest].join(winRemote ? '\\' : '/');
  }

  /** A path the torrent client gave, as opex sees it (the folder mapping applied). */
  toLocal(remote: string): string {
    const { localPathPrefix: lp, remotePathPrefix: rp } = this.settings();
    if (
      lp &&
      rp &&
      remote
        .replace(/\\/g, '/')
        .toLowerCase()
        .startsWith(rp.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase())
    ) {
      const rest = remote
        .slice(rp.replace(/[\\/]+$/, '').length)
        .split(/[\\/]+/)
        .filter(Boolean);
      return path.join(lp, ...rest);
    }
    return remote;
  }

  /** A path qBittorrent gave (after the folder mapping) exists for opex. */
  private reachable(remote: string): boolean {
    const p = this.toLocal(remote);
    try {
      return path.isAbsolute(p) && fs.existsSync(p);
    } catch {
      return false;
    }
  }

  /** Inside one of the library folders (so the scanner picks it up). */
  private inLibrary(local: string): boolean {
    const lib = this.libraryPaths();
    return [...lib.movies, ...lib.shows].some((r) => isWithin(r, local));
  }

  /**
   * When qBittorrent sees the disk under another path (opex in Docker, qBittorrent on Windows)
   * and no mapping is set: find where a qBittorrent folder sits under the library roots and
   * save the mapping, e.g. "D:\Media\0-Unsorted" + "/media/library/0-Unsorted" exists
   * → "D:\Media" = "/media/library". True when a mapping is in place afterwards.
   */
  autoMap(remote: string): boolean {
    const s = this.settings();
    if (s.remotePathPrefix && s.localPathPrefix) return true;
    if (this.reachable(remote)) return false;
    const segs = remote.split(/[\\/]+/).filter((x, i) => x || i === 0);
    const win = /^[a-z]:/i.test(remote) || remote.includes('\\');
    const lib = this.libraryPaths();
    const roots = [...new Set([...lib.movies, ...lib.shows].flatMap((p) => [p, path.dirname(p)]))];
    for (let i = 1; i < segs.length; i++) {
      const suffix = segs.slice(i);
      for (const root of roots) {
        const local = path.join(root, ...suffix);
        let isDir = false;
        try {
          isDir = fs.statSync(local).isDirectory();
        } catch {
          // not there
        }
        if (!isDir) continue;
        const remotePathPrefix = segs.slice(0, i).join(win ? '\\' : '/') || '/';
        this.ctx.settings.setValue(SETTINGS_KEY, {
          ...(this.ctx.settings.getValue<Partial<DownloadSettings>>(SETTINGS_KEY) ?? {}),
          remotePathPrefix:
            win && /^[a-z]:$/i.test(remotePathPrefix) ? `${remotePathPrefix}\\` : remotePathPrefix,
          localPathPrefix: root,
        });
        this.ctx.log.info(
          { remotePathPrefix, localPathPrefix: root },
          'download folder mapping worked out',
        );
        return true;
      }
    }
    return false;
  }

  // ── Search ───────────────────────────────────────────────────────────

  private async titleInfo(kind: 'movie' | 'show', tmdbId: number): Promise<TitleInfo> {
    const it = row<{ title: string; originalTitle: string | null; year: number | null }>(
      this.ctx,
      `SELECT title, original_title AS originalTitle, year FROM items WHERE kind = ? AND tmdb_id = ? LIMIT 1`,
      kind,
      tmdbId,
    );
    if (it)
      return {
        title: it.title,
        year: it.year,
        titles: [it.title, it.originalTitle].filter((t): t is string => !!t),
      };
    const tmdb = getTmdb(this.ctx);
    if (!tmdb.hasKey()) throw new HttpError(409, 'no_tmdb_key', 'TMDB isn’t set up on this server');
    const yearOf = (d?: string | null) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);
    if (kind === 'movie') {
      const m = await tmdb.movie(tmdbId);
      return {
        title: m.title,
        year: yearOf(m.release_date),
        titles: [m.title, m.original_title].filter((t): t is string => !!t),
      };
    }
    const t = await tmdb.tv(tmdbId);
    return {
      title: t.name,
      year: yearOf(t.first_air_date),
      titles: [t.name, t.original_name].filter((x): x is string => !!x),
    };
  }

  async search(input: ReleaseSearchInput): Promise<ReleaseSearchResponse> {
    const prowlarr = this.prowlarr();
    const info = await this.titleInfo(input.kind, input.tmdbId);
    const season = input.kind === 'show' ? (input.season ?? null) : null;
    const episode = season !== null ? (input.episode ?? null) : null;
    const pad = (n: number) => String(n).padStart(2, '0');
    const query =
      input.query ||
      (input.kind === 'movie'
        ? `${info.title}${info.year ? ` ${info.year}` : ''}`
        : `${info.title}${season !== null ? ` S${pad(season)}${episode !== null ? `E${pad(episode)}` : ''}` : ''}`);
    const raw = (await prowlarr.search(query, [input.kind === 'movie' ? 2000 : 5000])).filter(
      (r) => (r.protocol ?? 'torrent') === 'torrent' && (r.magnetUrl || r.downloadUrl),
    );
    this.pruneSearches();
    const ctxInput = {
      kind: input.kind,
      tmdbId: input.tmdbId,
      title: info.title,
      year: info.year,
      season,
      episode,
    };
    const releases: Release[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
      const dedupe = `${r.indexerId ?? r.indexer}:${r.guid}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const id = crypto.randomBytes(9).toString('hex');
      this.searches.set(id, { rel: r, input: ctxInput, at: Date.now() });
      releases.push(this.describe(id, r, info, season, episode, input.kind));
    }
    const rank = (r: Release) => (r.quality.source === 'cam' ? -1 : 0);
    releases.sort(
      (a, b) =>
        Number(b.matches) - Number(a.matches) ||
        rank(b) - rank(a) ||
        (b.seeders ?? -1) - (a.seeders ?? -1) ||
        qualityRank(b.quality) - qualityRank(a.quality),
    );
    return { query, releases };
  }

  private describe(
    id: string,
    r: ProwlarrRelease,
    info: TitleInfo,
    season: number | null,
    episode: number | null,
    kind: 'movie' | 'show',
  ): Release {
    const quality = parseQuality(r.title);
    const scope = parseScope(r.title);
    const rt = releaseTitle(r.title);
    const titleOk = sameTitle(rt.title, info.titles);
    let matches = titleOk;
    let warning: string | null = titleOk ? null : 'Different title';
    if (kind === 'movie') {
      if (info.year && rt.year && Math.abs(info.year - rt.year) > 1) {
        matches = false;
        warning ??= `From ${rt.year}`;
      }
      if (scope.seasons.length || scope.episode !== null) {
        matches = false;
        warning ??= 'A TV release';
      }
    } else if (season !== null) {
      const hasSeason = scope.seasons.includes(season);
      if (episode !== null) {
        if (!(hasSeason && (scope.episode === episode || scope.episode === null))) {
          matches = false;
          warning ??= 'Different episode';
        }
      } else if (!hasSeason || scope.episode !== null) {
        matches = false;
        warning ??= scope.episode !== null ? 'A single episode' : 'Different season';
      }
    }
    if (quality.source === 'cam') warning ??= 'Cinema recording';
    if (r.seeders === 0) warning ??= 'No seeders';
    return {
      id,
      title: r.title,
      indexer: r.indexer ?? 'Unknown',
      size: r.size ?? 0,
      seeders: r.seeders ?? null,
      leechers: r.leechers ?? null,
      publishDate: r.publishDate ?? null,
      infoUrl: r.infoUrl ?? null,
      quality,
      seasons: scope.seasons,
      episode: scope.episode,
      matches,
      warning,
    };
  }

  private pruneSearches(): void {
    const cutoff = Date.now() - SEARCH_TTL_MS;
    for (const [k, v] of this.searches) if (v.at < cutoff) this.searches.delete(k);
    while (this.searches.size > 5000) this.searches.delete(this.searches.keys().next().value!);
  }

  // ── Grab ─────────────────────────────────────────────────────────────

  async grab(user: AuthUser, releaseId: string): Promise<DownloadInfo> {
    const hit = this.searches.get(releaseId);
    if (!hit)
      throw new HttpError(410, 'release_expired', 'That search result has expired — search again');
    const qbit = this.client();
    const s = this.settings();
    const target = hit.input.kind === 'movie' ? s.moviesPath : s.showsPath;
    if (!target)
      throw new HttpError(
        409,
        'no_library_folder',
        `Pick a ${hit.input.kind === 'movie' ? 'film' : 'TV'} library folder in Settings → Downloads`,
      );

    let src: { magnet: string } | { torrent: Buffer };
    if (hit.rel.magnetUrl?.startsWith('magnet:')) src = { magnet: hit.rel.magnetUrl };
    else src = await this.prowlarr().fetchTorrent((hit.rel.downloadUrl ?? hit.rel.magnetUrl)!);
    const hash = 'magnet' in src ? magnetInfoHash(src.magnet) : torrentInfoHash(src.torrent);
    if (!hash) throw new HttpError(502, 'bad_torrent', 'The indexer didn’t send a usable torrent');

    const existing = this.ctx.db.select().from(downloads).where(eq(downloads.hash, hash)).get();
    if (existing)
      throw new HttpError(409, 'already_downloading', 'That release is already in your downloads');
    const [known] = await qbit.torrents([hash]);
    if (known) throw new HttpError(409, 'already_in_qbit', 'qBittorrent already has that torrent');

    await qbit.ensureCategory(s.qbitCategory);
    await qbit.add(src, { category: s.qbitCategory, tags: 'opex' });
    // Two grabs of one release at once both get past the checks above: the hash is unique,
    // so the second insert fails. That's "already downloading", not a server error.
    let dl: Download;
    try {
      dl = this.ctx.db
        .insert(downloads)
        .values({
          userId: user.id,
          kind: hit.input.kind,
          tmdbId: hit.input.tmdbId,
          title: hit.input.title,
          year: hit.input.year,
          season: hit.input.season,
          episode: hit.input.episode,
          releaseTitle: hit.rel.title,
          indexer: hit.rel.indexer ?? null,
          size: hit.rel.size ?? 0,
          hash,
          state: 'adding',
        })
        .returning()
        .get();
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') throw err;
      throw new HttpError(409, 'already_downloading', 'That release is already in your downloads');
    }
    this.ctx.log.info(
      { id: dl.id, release: dl.releaseTitle, kind: dl.kind, tmdbId: dl.tmdbId },
      'download added',
    );
    const info = this.toInfo(dl);
    this.ctx.events.broadcast({ type: 'download', download: info });
    this.kick();
    return info;
  }

  // ── Listing and actions ─────────────────────────────────────────────

  list(): DownloadInfo[] {
    const cutoff = new Date(Date.now() - KEEP_COMPLETED_MS).toISOString();
    return this.ctx.db
      .select()
      .from(downloads)
      .all()
      .filter((d) => !d.completedAt || d.completedAt > cutoff)
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
      .map((d) => this.toInfo(d));
  }

  private get(id: number): Download {
    const d = this.ctx.db.select().from(downloads).where(eq(downloads.id, id)).get();
    if (!d) throw new HttpError(404, 'not_found', 'Download not found');
    return d;
  }

  async pause(id: number): Promise<DownloadInfo> {
    const d = this.get(id);
    await this.client().pause(d.hash);
    await this.pollNow();
    return this.toInfo(this.get(id));
  }

  async resume(id: number): Promise<DownloadInfo> {
    const d = this.get(id);
    await this.client().resume(d.hash);
    await this.pollNow();
    return this.toInfo(this.get(id));
  }

  /** Remove from opex; `fromQbit` also removes the torrent, `deleteFiles` its files too. */
  async remove(id: number, opts: { fromQbit: boolean; deleteFiles: boolean }): Promise<void> {
    const d = this.get(id);
    if (opts.fromQbit) {
      try {
        await this.client().remove(d.hash, opts.deleteFiles);
      } catch (err) {
        if (!(err instanceof ServiceError && err.status === 404)) throw err;
      }
    }
    this.ctx.db.delete(downloads).where(eq(downloads.id, id)).run();
    this.forgetPaths(d);
    this.live.delete(id);
    this.lastSent.delete(id);
    this.ctx.events.broadcast({ type: 'download-removed', id });
    if (opts.deleteFiles && d.placed) this.scanFor(d.files ?? []);
  }

  // ── Polling ──────────────────────────────────────────────────────────

  start(): void {
    this.rebuildPaths();
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private kick(): void {
    if (this.timer) setImmediate(() => void this.tick());
  }

  private active(): Download[] {
    return this.ctx.db.select().from(downloads).where(isNull(downloads.completedAt)).all();
  }

  /**
   * Finished downloads whose videos aren't where opex expects them (qBittorrent never moved
   * them into the library): keep checking those too, for as long as the list shows them.
   */
  private unmoved(): Download[] {
    const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
    return this.ctx.db
      .select()
      .from(downloads)
      .where(isNotNull(downloads.completedAt))
      .all()
      .filter(
        (d) =>
          d.placed &&
          !d.error &&
          d.completedAt! > since &&
          // Still missing, or a move opex asked for that hasn't been confirmed (and scanned) yet.
          (!!this.live.get(d.id)?.moveProblem ||
            (d.files ?? []).some((f) => !f.sidecar && !fs.existsSync(f.local))),
      );
  }

  /** On boot: unfinished downloads are partial and held until the next poll looks at them. */
  private rebuildPaths(): void {
    for (const d of this.active()) {
      if (!d.placed) continue;
      for (const f of d.files ?? []) {
        this.partial.set(keyOf(f.local), { downloadId: d.id, index: f.index });
        // Already scanned (watchable before the restart): don't hide it from the scanner again.
        const known = row<{ id: number }>(
          this.ctx,
          `SELECT id FROM media_files WHERE path = ?`,
          f.local,
        );
        if (!known) this.held.add(keyOf(f.local));
        // Until the next poll says the end is in, reading the file (ffprobe) waits.
        if (!f.sidecar) this.endPending.add(keyOf(f.local));
      }
    }
  }

  private async tick(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.pollNow();
    } catch (err) {
      this.ctx.log.debug({ err: (err as Error).message }, 'download poll failed');
    } finally {
      this.polling = false;
    }
  }

  async pollNow(): Promise<void> {
    const active = [...this.active(), ...this.unmoved()];
    if (!active.length) return;
    const qbit = this.client();
    const torrents = new Map(
      (await qbit.torrents(active.map((d) => d.hash))).map((t) => [t.hash.toLowerCase(), t]),
    );
    for (const d of active) {
      try {
        await this.pollOne(qbit, d, torrents.get(d.hash));
      } catch (err) {
        this.ctx.log.warn({ id: d.id, err: (err as Error).message }, 'download update failed');
      }
    }
  }

  private async pollOne(qbit: TorrentClient, d: Download, t: QbitTorrent | undefined): Promise<void> {
    if (!t) {
      if (Date.now() - Date.parse(d.addedAt) > 60_000 && d.state !== 'error') {
        this.patch(d, { state: 'error', error: `It’s no longer in ${TORRENT_CLIENT_NAMES[qbit.kind]}` });
      }
      return;
    }
    let state = mapQbitState(t.state);
    const live: Live = {
      ...(this.live.get(d.id) ?? {}),
      torrent: t,
      files: this.live.get(d.id)?.files ?? [],
    };
    this.live.set(d.id, live);
    if (state !== 'metadata') live.files = await qbit.files(d.hash);

    let cur = d;
    if (!cur.placed && !cur.error && state !== 'metadata' && live.files.length) {
      cur = await this.place(qbit, cur, live.files, t.save_path);
    }
    if (cur.placed && !cur.error && cur.targetPath && !/^moving/i.test(t.state) && this.organizes(qbit)) {
      await this.ensureMoved(qbit, cur, t, live);
    }
    if (cur.completedAt) {
      // Finished before it reached the library: once qBittorrent has moved it, add it.
      const videos = (cur.files ?? []).filter((f) => !f.sidecar);
      if (!live.moveProblem && videos.length && videos.every((f) => fs.existsSync(f.local))) {
        this.ctx.log.info({ id: cur.id }, 'finished download now in the library; adding it');
        this.scanFor(cur.files ?? []);
      }
      this.send(cur);
      return;
    }
    if (cur.error && state !== 'error') {
      // A placement problem sticks until the download is removed.
      state = 'error';
    }

    const planned = (cur.files ?? []).filter((f) => !f.sidecar);
    const byIndex = new Map(live.files.map((f) => [f.index!, f]));
    let progress = t.progress;
    if (planned.length && live.files.length) {
      const total = planned.reduce((n, f) => n + f.size, 0);
      const done = planned.reduce((n, f) => n + f.size * (byIndex.get(f.index)?.progress ?? 0), 0);
      progress = total > 0 ? done / total : t.progress;
    }

    if (
      cur.placed &&
      planned.some((f) => this.held.has(keyOf(f.local)) || this.endPending.has(keyOf(f.local)))
    )
      await this.releaseStreamable(qbit, cur, live);

    const allDone =
      cur.placed &&
      !live.moveProblem &&
      (cur.files ?? []).every(
        (f) =>
          (byIndex.get(f.index)?.progress ?? 0) >= 1 && (!!f.sidecar || fs.existsSync(f.local)),
      );
    if (allDone && !cur.completedAt) {
      cur = this.patch(cur, {
        state: 'completed',
        progress: 1,
        completedAt: new Date().toISOString(),
      });
      this.forgetPaths(cur);
      this.scanFor(cur.files ?? []);
      this.ctx.log.info({ id: cur.id, release: cur.releaseTitle }, 'download complete');
    } else if (!cur.completedAt) {
      cur = this.patch(cur, {
        state: state === 'completed' ? 'downloading' : state,
        progress: Math.min(progress, 0.9999),
      });
    }
    this.send(cur);
  }

  private patch(d: Download, p: Partial<Download>): Download {
    this.ctx.db.update(downloads).set(p).where(eq(downloads.id, d.id)).run();
    return { ...d, ...p };
  }

  private send(d: Download): void {
    const info = this.toInfo(d);
    const json = JSON.stringify(info);
    if (this.lastSent.get(d.id) === json) return;
    this.lastSent.set(d.id, json);
    this.ctx.events.broadcast({ type: 'download', download: info });
  }

  // ── Placement ────────────────────────────────────────────────────────

  /** The folder of a show that's already in the library (the one above its season folders). */
  private existingShowFolder(tmdbId: number): string | null {
    const f = row<{ path: string }>(
      this.ctx,
      `SELECT mf.path AS path FROM media_files mf JOIN items e ON e.id = mf.item_id JOIN items s ON s.id = e.show_id
       WHERE s.kind = 'show' AND s.tmdb_id = ? AND mf.missing_since IS NULL LIMIT 1`,
      tmdbId,
    );
    if (!f) return null;
    let dir = path.dirname(f.path);
    if (
      /^(season|series|saison|staffel|temporada|stagione)[ ._-]*\d+$|^s\d{1,3}$|^specials?$/i.test(
        path.basename(dir),
      )
    )
      dir = path.dirname(dir);
    const roots = this.libraryPaths().shows;
    // A file loose in the library root has no show folder of its own.
    if (roots.some((r) => keyOf(r) === keyOf(dir))) return null;
    return dir;
  }

  /**
   * qBittorrent really moved the torrent into the library folder. setLocation can be accepted
   * and still do nothing (a path qBittorrent can't use, e.g. opex's Docker path), so check, work
   * out a folder mapping if one is missing, and ask again until it lands.
   */
  private async ensureMoved(
    qbit: TorrentClient,
    d: Download,
    t: QbitTorrent,
    live: Live,
  ): Promise<void> {
    if (samePath(t.save_path, this.toRemote(d.targetPath!))) {
      if (live.moveProblem) this.ctx.log.info({ id: d.id }, 'download moved into the library');
      live.moveProblem = undefined;
      return;
    }
    if (Date.now() - (live.movedAt ?? 0) < MOVE_GRACE_MS) return;
    this.autoMap(t.save_path);
    const want = this.toRemote(d.targetPath!);
    live.movedAt = Date.now();
    try {
      await qbit.setLocation(d.hash, want);
    } catch (err) {
      this.ctx.log.warn({ id: d.id, err: (err as Error).message }, 'download move failed');
    }
    if (!live.moveProblem)
      this.ctx.log.warn({ id: d.id, at: t.save_path, want }, 'download not in the library yet');
    live.moveProblem =
      `qBittorrent hasn’t moved it into the library yet (it’s still in ${t.save_path}). ` +
      `If qBittorrent sees your drive under a different path from opex, set the folder mapping in Settings → Downloads.`;
  }

  private async place(
    qbit: TorrentClient,
    d: Download,
    files: QbitFile[],
    savePath?: string,
  ): Promise<Download> {
    const s = this.settings();
    if (savePath) this.autoMap(savePath);
    const plan = planTorrent(
      {
        kind: d.kind,
        title: d.title,
        year: d.year,
        tmdbId: d.tmdbId,
        season: d.season,
        episode: d.episode,
        releaseTitle: d.releaseTitle,
      },
      files.map((f) => ({ index: f.index!, name: f.name, size: f.size })),
    );
    const fail = async (error: string) => {
      this.ctx.log.warn({ id: d.id, error }, 'download not placed');
      await qbit.pause(d.hash).catch(() => {});
      return this.patch(d, { state: 'error', error });
    };
    if (!plan.keep.some((k) => !k.sidecar)) return fail('There are no video files in this torrent');
    if (!this.organizes(qbit)) return this.placeInPlace(qbit, d, plan, savePath);
    const base = d.kind === 'movie' ? s.moviesPath : s.showsPath;
    if (!base) return fail('No library folder is set for downloads');
    const target =
      (d.kind === 'show' ? this.existingShowFolder(d.tmdbId) : null) ??
      path.join(base, plan.folderName);

    // Never overwrite a file that's already in the library.
    const clash = new Set<number>();
    for (const k of plan.keep)
      if (fs.existsSync(path.join(target, ...k.renamed.split('/')))) clash.add(k.index);
    const keep = plan.keep.filter((k) => {
      if (clash.has(k.index)) return false;
      if (!k.sidecar) return true;
      const owner = plan.keep.find(
        (v) => !v.sidecar && v.season === k.season && v.episode === k.episode,
      );
      return !owner || !clash.has(owner.index);
    });
    if (!keep.some((k) => !k.sidecar)) return fail('Those files are already in your library');
    const skip = [...plan.skip, ...plan.keep.filter((k) => !keep.includes(k)).map((k) => k.index)];

    await qbit.setFilePriority(d.hash, skip, 0);
    for (const k of keep)
      if (k.original !== k.renamed) await qbit.renameFile(d.hash, k.original, k.renamed);
    await qbit.setLocation(d.hash, this.toRemote(target));
    const live = this.live.get(d.id);
    if (live) live.movedAt = Date.now();

    const planned: PlannedFile[] = keep.map((k) => ({
      ...k,
      local: path.join(target, ...k.renamed.split('/')),
    }));
    for (const f of planned) {
      this.partial.set(keyOf(f.local), { downloadId: d.id, index: f.index });
      this.held.add(keyOf(f.local));
      if (!f.sidecar) this.endPending.add(keyOf(f.local));
    }
    this.ctx.log.info(
      { id: d.id, target, files: planned.length, skipped: skip.length },
      'download placed in the library',
    );
    return this.patch(d, { placed: true, targetPath: target, files: planned, error: null });
  }

  /**
   * "Leave them where they are": no renaming or moving. The files are tracked at the client's
   * own save path, which has to be inside a library folder for the scanner to find them.
   */
  private async placeInPlace(qbit: TorrentClient, d: Download, plan: ReturnType<typeof planTorrent>, savePath?: string): Promise<Download> {
    const target = this.toLocal(savePath ?? (await qbit.properties(d.hash)).save_path);
    if (!this.inLibrary(target)) {
      this.ctx.log.warn({ id: d.id, target }, 'download folder is outside the libraries');
      return this.patch(d, {
        state: 'error',
        error: `${TORRENT_CLIENT_NAMES[qbit.kind]} saves to ${target}, which isn’t in a library. Add that folder to a library, or let opex rename and move downloads (Settings → Downloads).`,
      });
    }
    await qbit.setFilePriority(d.hash, plan.skip, 0).catch(() => undefined);
    const planned: PlannedFile[] = plan.keep.map((k) => ({ ...k, renamed: k.original, local: path.join(target, ...k.original.split('/')) }));
    for (const f of planned) {
      this.partial.set(keyOf(f.local), { downloadId: d.id, index: f.index });
      this.held.add(keyOf(f.local));
      if (!f.sidecar) this.endPending.add(keyOf(f.local));
    }
    this.ctx.log.info({ id: d.id, target, files: planned.length }, 'download left where the client saves it');
    return this.patch(d, { placed: true, targetPath: target, files: planned, error: null });
  }

  /**
   * The start of a video is on disk: let the scanner add it to the library (it shows there,
   * greyed, with its progress). Reading it with ffprobe waits for the end too, since a file's
   * index can sit there; until then `endPending` holds the probe back.
   */
  private async releaseStreamable(qbit: TorrentClient, d: Download, live: Live): Promise<void> {
    live.pieceSize ??= (await qbit.properties(d.hash)).piece_size;
    const states = await qbit.pieceStates(d.hash);
    live.pieces = { at: Date.now(), states };
    const offsets = this.offsets(live.files);
    const released: PlannedFile[] = [];
    for (const f of (d.files ?? []).filter(
      (x) => !x.sidecar && (this.held.has(keyOf(x.local)) || this.endPending.has(keyOf(x.local))),
    )) {
      const qf = live.files.find((x) => x.index === f.index);
      const off = offsets.get(f.index);
      // Only once qBittorrent has moved it into the library folder.
      if (!qf || off === undefined || !live.pieceSize || !fs.existsSync(f.local)) continue;
      const first = Math.floor(off / live.pieceSize);
      const last = Math.floor((off + Math.max(qf.size, 1) - 1) / live.pieceSize);
      const whole = qf.progress >= 1;
      if (whole || states[last] === 2) this.endPending.delete(keyOf(f.local));
      if (
        this.held.has(keyOf(f.local)) &&
        (whole || (states[first] === 2 && states[Math.min(first + 1, last)] === 2))
      )
        released.push(f);
    }
    if (!released.length) return;
    for (const f of released) {
      this.held.delete(keyOf(f.local));
      for (const sc of (d.files ?? []).filter(
        (x) => x.sidecar && x.season === f.season && x.episode === f.episode,
      ))
        this.held.delete(keyOf(sc.local));
    }
    this.ctx.log.info(
      { id: d.id, files: released.length },
      'download ready to stream; adding to the library',
    );
    this.scanFor(released);
  }

  private offsets(files: QbitFile[]): Map<number, number> {
    const out = new Map<number, number>();
    let off = 0;
    for (const f of files.slice().sort((a, b) => a.index! - b.index!)) {
      out.set(f.index!, off);
      off += f.size;
    }
    return out;
  }

  private forgetPaths(d: Download): void {
    for (const f of d.files ?? []) {
      this.held.delete(keyOf(f.local));
      this.endPending.delete(keyOf(f.local));
      this.partial.delete(keyOf(f.local));
    }
  }

  private scanFor(files: PlannedFile[]): void {
    const libs = this.ctx.db.select().from(libraries).all();
    const ids = new Set<number>();
    for (const f of files)
      for (const l of libs) if (l.paths.some((p) => isWithin(p, f.local))) ids.add(l.id);
    for (const id of ids) {
      try {
        this.ctx.library.scan(id, 'incremental');
      } catch (err) {
        this.ctx.log.warn(
          { err: (err as Error).message, libraryId: id },
          'scan after download failed',
        );
      }
    }
  }

  // ── Scanner / playback hooks ─────────────────────────────────────────

  /** The scanner should leave this file alone for now. */
  isHeld(p: string): boolean {
    return this.held.size > 0 && this.held.has(keyOf(p));
  }

  /** A downloading video whose end isn't on disk yet: reading it with ffprobe should wait. */
  probeShouldWait(p: string): boolean {
    return this.endPending.size > 0 && this.endPending.has(keyOf(p));
  }

  /** Part of an unfinished download (read through the gate, no thumbnails / intro scans yet). */
  isPartial(p: string): boolean {
    return this.partial.size > 0 && this.partial.has(keyOf(p));
  }

  /** What ffmpeg should open for a file: the file itself, or the gated loopback URL while it downloads. */
  inputFor(p: string): string {
    if (!this.isPartial(p)) return p;
    const k = keyOf(p);
    let token = [...this.tokens].find(([, v]) => v === k)?.[0];
    if (!token) {
      token = crypto.randomBytes(16).toString('hex');
      this.tokens.set(token, k);
    }
    const host = ['0.0.0.0', '::', '127.0.0.1', 'localhost', ''].includes(this.ctx.config.host)
      ? '127.0.0.1'
      : this.ctx.config.host;
    return `http://${host.includes(':') ? `[${host}]` : host}:${this.ctx.config.port}/api/internal/partial/${token}`;
  }

  /** Path behind a gate token (loopback reads by ffmpeg). */
  pathForToken(token: string): string | null {
    // Still valid after the download finishes: the gate then lets every read straight through.
    return this.tokens.get(token) ?? null;
  }

  /** Watch-now verdict for a library file (null when it isn't downloading). */
  watchCheck(p: string): { canWatch: boolean; note: string | null } | null {
    const hit = this.partial.get(keyOf(p));
    if (!hit) return null;
    const d = this.ctx.db.select().from(downloads).where(eq(downloads.id, hit.downloadId)).get();
    if (!d) return null;
    const f = this.toInfo(d).files.find((x) => keyOf(x.path) === keyOf(p));
    return f ? { canWatch: f.canWatch, note: f.watchNote } : null;
  }

  /** Wait until bytes [start, end] of a downloading file are on disk. */
  async waitForBytes(p: string, start: number, end: number, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + GATE_TIMEOUT_MS;
    for (;;) {
      const hit = this.partial.get(keyOf(p));
      if (!hit) return;
      const live = this.live.get(hit.downloadId);
      const d = this.ctx.db.select().from(downloads).where(eq(downloads.id, hit.downloadId)).get();
      if (!d) return;
      if (live?.files.length) {
        const qf = live.files.find((f) => f.index === hit.index);
        if (qf && qf.progress >= 1) return;
        const off = this.offsets(live.files).get(hit.index);
        const qbit = this.client();
        live.pieceSize ??= (await qbit.properties(d.hash)).piece_size;
        if (!live.pieces || Date.now() - live.pieces.at > 1000)
          live.pieces = { at: Date.now(), states: await qbit.pieceStates(d.hash) };
        if (off !== undefined && live.pieceSize) {
          const a = Math.floor((off + start) / live.pieceSize);
          const b = Math.floor((off + end) / live.pieceSize);
          let ok = true;
          for (let i = a; i <= b && ok; i++) ok = live.pieces.states[i] === 2;
          if (ok) return;
        }
      }
      if (Date.now() > deadline) throw new Error('timed out waiting for the download');
      await sleep(1000, signal);
    }
  }

  /** A readable over [start, end] that waits for each chunk to download first. */
  gatedStream(p: string, start: number, end: number): Readable {
    const ac = new AbortController();
    const wait = (from: number, to: number) => this.waitForBytes(p, from, to, ac.signal);
    async function* gen() {
      const fh = await fs.promises.open(p, 'r');
      try {
        let pos = start;
        while (pos <= end) {
          const to = Math.min(end, pos + GATE_CHUNK - 1);
          await wait(pos, to);
          const buf = Buffer.allocUnsafe(to - pos + 1);
          const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
          if (bytesRead <= 0) break;
          yield buf.subarray(0, bytesRead);
          pos += bytesRead;
        }
      } finally {
        await fh.close();
      }
    }
    const stream = Readable.from(gen());
    stream.on('close', () => ac.abort());
    return stream;
  }

  // ── DTO ──────────────────────────────────────────────────────────────

  toInfo(d: Download): DownloadInfo {
    const live = this.live.get(d.id);
    const t = live?.torrent;
    const bps = t?.dlspeed ?? 0;
    const byIndex = new Map((live?.files ?? []).map((f) => [f.index!, f]));
    const itemId =
      row<{ id: number }>(
        this.ctx,
        `SELECT id FROM items WHERE kind = ? AND tmdb_id = ? LIMIT 1`,
        d.kind,
        d.tmdbId,
      )?.id ?? null;
    const videos = (d.files ?? []).filter((f) => !f.sidecar).sort((a, b) => a.index - b.index);
    // Sequential download: a file is done once everything before it is too.
    let before = 0;
    const files: DownloadFileInfo[] = videos.map((f) => {
      const progress = d.completedAt ? 1 : (byIndex.get(f.index)?.progress ?? 0);
      before += f.size * (1 - progress);
      const mf = row<{ itemId: number | null; duration: number | null; probeState: string }>(
        this.ctx,
        `SELECT item_id AS itemId, duration, probe_state AS probeState FROM media_files WHERE path = ? AND missing_since IS NULL`,
        f.local,
      );
      const runtimeMin =
        mf?.itemId != null
          ? row<{ r: number | null }>(
              this.ctx,
              `SELECT runtime_min AS r FROM items WHERE id = ?`,
              mf.itemId,
            )?.r
          : null;
      const runtimeS = mf?.duration ? Math.round(mf.duration) : runtimeMin ? runtimeMin * 60 : null;
      const etaS = progress >= 1 ? 0 : bps > 0 ? Math.round(before / bps) : null;
      const inLibrary = mf?.itemId != null && mf.probeState === 'done';
      const v = watchVerdict({
        progress,
        inLibrary,
        held: this.held.has(keyOf(f.local)),
        endPending: this.endPending.has(keyOf(f.local)),
        runtimeS,
        etaS,
      });
      return {
        path: f.local,
        size: f.size,
        progress,
        itemId: mf?.itemId ?? null,
        season: f.season,
        episode: f.episode,
        etaS,
        runtimeS,
        canWatch: v.canWatch,
        watchNote: v.note,
      };
    });
    const eta = t && t.eta > 0 && t.eta < 8640000 ? t.eta : null;
    return {
      id: d.id,
      kind: d.kind,
      tmdbId: d.tmdbId,
      title: d.title,
      year: d.year,
      season: d.season,
      episode: d.episode,
      releaseTitle: d.releaseTitle,
      indexer: d.indexer,
      size: videos.length ? (d.files ?? []).reduce((n, f) => n + f.size, 0) : d.size,
      state: (live?.moveProblem ? 'error' : d.state) as DownloadState,
      progress: d.completedAt ? 1 : d.progress,
      downloadBps: d.completedAt ? 0 : bps,
      uploadBps: t?.upspeed ?? 0,
      etaS: d.completedAt ? 0 : eta,
      seeds: t?.num_seeds ?? 0,
      peers: t?.num_leechs ?? 0,
      itemId,
      targetPath: d.targetPath,
      files,
      error: d.error ?? live?.moveProblem ?? null,
      addedAt: d.addedAt,
      completedAt: d.completedAt,
    };
  }
}

/** Downloads in a library item's folder (for the "Downloading" bar on its page). */
export function downloadsForItem(ctx: Ctx, itemId: number): DownloadInfo[] {
  const it = row<{ kind: string; tmdbId: number | null }>(
    ctx,
    `SELECT kind, tmdb_id AS tmdbId FROM items WHERE id = ?`,
    itemId,
  );
  if (!it?.tmdbId || (it.kind !== 'movie' && it.kind !== 'show')) return [];
  return ctx.downloads.list().filter((d) => d.kind === it.kind && d.tmdbId === it.tmdbId);
}
