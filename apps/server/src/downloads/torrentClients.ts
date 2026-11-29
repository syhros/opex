/**
 * Torrent clients besides qBittorrent, behind the one interface the download service uses.
 *
 * Every client answers in qBittorrent's shapes (QbitTorrent, QbitFile, its state names), so
 * the service's logic (placing files, streaming while downloading, finishing) is the same for
 * all of them. What a client can't do is said by `canOrganize`: without renaming and moving,
 * downloads stay where the client saves them and opex picks them up from there.
 */
import path from 'node:path';
import { ServiceError, type QbitFile, type QbitTorrent } from './clients';

export type TorrentClientKind = 'qbittorrent' | 'transmission' | 'deluge' | 'utorrent';

export const TORRENT_CLIENT_NAMES: Record<TorrentClientKind, string> = {
  qbittorrent: 'qBittorrent',
  transmission: 'Transmission',
  deluge: 'Deluge',
  utorrent: 'µTorrent / BitTorrent',
};

export interface TorrentClient {
  readonly kind: TorrentClientKind;
  /** Can rename files inside a torrent and move it to another folder. */
  readonly canOrganize: boolean;
  version(): Promise<string>;
  /** Where new torrents are saved, as the client sees the disk. */
  defaultSavePath(): Promise<string | null>;
  ensureCategory(name: string): Promise<void>;
  add(src: { magnet: string } | { torrent: Buffer }, opts: { category: string; tags: string }): Promise<void>;
  torrents(hashes: string[]): Promise<QbitTorrent[]>;
  files(hash: string): Promise<QbitFile[]>;
  properties(hash: string): Promise<{ piece_size: number; pieces_num: number; save_path: string }>;
  /** Per piece: 2 = downloaded, 0 = not yet (qBittorrent's pieceStates). */
  pieceStates(hash: string): Promise<number[]>;
  setFilePriority(hash: string, indexes: number[], priority: number): Promise<void>;
  renameFile(hash: string, oldPath: string, newPath: string): Promise<void>;
  setLocation(hash: string, location: string): Promise<void>;
  pause(hash: string): Promise<void>;
  resume(hash: string): Promise<void>;
  remove(hash: string, deleteFiles: boolean): Promise<void>;
}

function friendly(name: string, err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string } };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return `${name} didn’t answer in time`;
  const code = e?.cause?.code;
  if (code === 'ECONNREFUSED') return `${name} isn’t running at that address`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Can’t find ${name} at that address`;
  return `${name}: ${e?.message ?? String(err)}`;
}

const basicAuth = (user: string, pass: string): Record<string, string> =>
  user || pass ? { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` } : {};

/** Pieces in order of a file list, marked done from each file's progress (clients that only report that). */
export function piecesFromFiles(files: { size: number; progress: number }[], pieceSize: number): number[] {
  const total = files.reduce((n, f) => n + f.size, 0);
  const count = Math.max(1, Math.ceil(total / Math.max(1, pieceSize)));
  const out = new Array<number>(count).fill(0);
  let offset = 0;
  for (const f of files) {
    // Sequential downloads fill a file from its start: its first `progress` share is on disk.
    const doneEnd = offset + Math.floor(f.size * Math.max(0, Math.min(1, f.progress)));
    const first = Math.floor(offset / pieceSize);
    const last = Math.ceil((offset + f.size) / pieceSize) - 1;
    for (let p = first; p <= last && p < count; p++) {
      const pieceEnd = Math.min((p + 1) * pieceSize, offset + f.size);
      if (f.progress >= 1 || pieceEnd <= doneEnd) out[p] = Math.max(out[p]!, 2);
    }
    offset += f.size;
  }
  return out;
}

const state = (paused: boolean, done: boolean, active: string, idle?: string) => (paused ? (done ? 'pausedUP' : 'pausedDL') : idle ?? active);

// ── Transmission (RPC) ───────────────────────────────────────────────────

interface TrTorrent {
  hashString: string;
  name: string;
  status: number;
  percentDone: number;
  rateDownload: number;
  rateUpload: number;
  eta: number;
  peersSendingToUs: number;
  peersGettingFromUs: number;
  sizeWhenDone: number;
  totalSize: number;
  leftUntilDone: number;
  downloadDir: string;
  error: number;
  metadataPercentComplete: number;
  files?: { name: string; length: number; bytesCompleted: number }[];
  fileStats?: { wanted: boolean; priority: number }[];
  pieceSize?: number;
  pieceCount?: number;
  pieces?: string;
}

export class TransmissionClient implements TorrentClient {
  readonly kind = 'transmission' as const;
  readonly canOrganize = true;
  private session = '';
  private readonly endpoint: string;

  constructor(
    baseUrl: string,
    private readonly username: string,
    private readonly password: string,
  ) {
    this.endpoint = /\/rpc$/.test(baseUrl) ? baseUrl : `${baseUrl}/transmission/rpc`;
  }

  async rpc<T>(method: string, args: Record<string, unknown> = {}, retry = true): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Transmission-Session-Id': this.session, ...basicAuth(this.username, this.password) },
        body: JSON.stringify({ method, arguments: args }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new ServiceError('qbit', friendly('Transmission', err));
    }
    // The first call (and any after a restart) is answered 409 with the session id to use.
    if (res.status === 409 && retry) {
      this.session = res.headers.get('X-Transmission-Session-Id') ?? '';
      return this.rpc(method, args, false);
    }
    if (res.status === 401) throw new ServiceError('qbit', 'Transmission refused the user name or password', 401);
    if (!res.ok) throw new ServiceError('qbit', `Transmission answered ${res.status}`, res.status);
    const body = (await res.json()) as { result: string; arguments: T };
    if (body.result !== 'success') throw new ServiceError('qbit', `Transmission: ${body.result}`);
    return body.arguments;
  }

  private async one(hash: string, fields: string[]): Promise<TrTorrent> {
    const r = await this.rpc<{ torrents: TrTorrent[] }>('torrent-get', { ids: [hash], fields: ['hashString', ...fields] });
    const t = r.torrents[0];
    if (!t) throw new ServiceError('qbit', 'Transmission doesn’t know that torrent', 404);
    return t;
  }

  async version(): Promise<string> {
    return (await this.rpc<{ version: string }>('session-get', { fields: ['version'] })).version;
  }

  async defaultSavePath(): Promise<string | null> {
    return (await this.rpc<{ 'download-dir'?: string }>('session-get', { fields: ['download-dir'] }))['download-dir'] ?? null;
  }

  async ensureCategory(): Promise<void> {
    /* labels are set per torrent when it's added */
  }

  async add(src: { magnet: string } | { torrent: Buffer }, opts: { category: string; tags: string }): Promise<void> {
    const r = await this.rpc<{ 'torrent-added'?: { hashString: string }; 'torrent-duplicate'?: { hashString: string } }>(
      'torrent-add',
      'magnet' in src ? { filename: src.magnet, paused: false } : { metainfo: src.torrent.toString('base64'), paused: false },
    );
    const hash = (r['torrent-added'] ?? r['torrent-duplicate'])?.hashString;
    if (!hash) throw new ServiceError('qbit', 'Transmission wouldn’t add the torrent');
    // Labels (3.0+) and sequential download (4.1+): nice to have, so older versions are fine.
    await this.rpc('torrent-set', { ids: [hash], labels: [opts.category] }).catch(() => undefined);
    await this.rpc('torrent-set', { ids: [hash], sequentialDownload: true }).catch(() => undefined);
  }

  async torrents(hashes: string[]): Promise<QbitTorrent[]> {
    if (!hashes.length) return [];
    const r = await this.rpc<{ torrents: TrTorrent[] }>('torrent-get', {
      ids: hashes,
      fields: ['hashString', 'name', 'status', 'percentDone', 'rateDownload', 'rateUpload', 'eta', 'peersSendingToUs', 'peersGettingFromUs', 'sizeWhenDone', 'totalSize', 'leftUntilDone', 'downloadDir', 'error', 'metadataPercentComplete'],
    });
    return r.torrents.map((t) => {
      const done = t.percentDone >= 1;
      const st =
        t.error > 0
          ? 'error'
          : t.metadataPercentComplete < 1
            ? 'metaDL'
            : t.status === 0
              ? state(true, done, '')
              : t.status === 1 || t.status === 2
                ? 'checkingDL'
                : t.status === 3
                  ? 'queuedDL'
                  : t.status === 4
                    ? t.rateDownload > 0
                      ? 'downloading'
                      : 'stalledDL'
                    : t.status === 5
                      ? 'queuedUP'
                      : 'uploading';
      return {
        hash: t.hashString.toLowerCase(),
        name: t.name,
        state: st,
        progress: t.percentDone,
        dlspeed: t.rateDownload,
        upspeed: t.rateUpload,
        eta: t.eta < 0 ? 8640000 : t.eta,
        num_seeds: t.peersSendingToUs,
        num_leechs: t.peersGettingFromUs,
        size: t.sizeWhenDone,
        total_size: t.totalSize,
        amount_left: t.leftUntilDone,
        save_path: t.downloadDir,
        content_path: path.join(t.downloadDir, t.name),
      };
    });
  }

  async files(hash: string): Promise<QbitFile[]> {
    const t = await this.one(hash, ['files', 'fileStats']);
    return (t.files ?? []).map((f, i) => ({
      index: i,
      name: f.name.replace(/\\/g, '/'),
      size: f.length,
      progress: f.length ? f.bytesCompleted / f.length : 1,
      priority: t.fileStats?.[i]?.wanted === false ? 0 : 1,
    }));
  }

  async properties(hash: string): Promise<{ piece_size: number; pieces_num: number; save_path: string }> {
    const t = await this.one(hash, ['pieceSize', 'pieceCount', 'downloadDir']);
    return { piece_size: t.pieceSize ?? 0, pieces_num: t.pieceCount ?? 0, save_path: t.downloadDir };
  }

  async pieceStates(hash: string): Promise<number[]> {
    const t = await this.one(hash, ['pieces', 'pieceCount']);
    const bits = Buffer.from(t.pieces ?? '', 'base64');
    const out: number[] = [];
    for (let i = 0; i < (t.pieceCount ?? 0); i++) out.push((bits[i >> 3]! >> (7 - (i & 7))) & 1 ? 2 : 0);
    return out;
  }

  async setFilePriority(hash: string, indexes: number[], priority: number): Promise<void> {
    if (!indexes.length) return;
    await this.rpc('torrent-set', { ids: [hash], [priority > 0 ? 'files-wanted' : 'files-unwanted']: indexes });
  }

  /**
   * Transmission renames one path component at a time, in place. Folders and the file are
   * renamed level by level; a folder already renamed for another file is left as it is.
   */
  async renameFile(hash: string, oldPath: string, newPath: string): Promise<void> {
    const from = oldPath.split('/');
    const to = newPath.split('/');
    if (from.length !== to.length) throw new ServiceError('qbit', `Transmission can’t move ${oldPath} into another folder`);
    for (let depth = to.length; depth >= 1; depth--) {
      const current = [...to.slice(0, depth - 1), from[depth - 1]].join('/');
      const name = to[depth - 1]!;
      if (from[depth - 1] === name) continue;
      try {
        await this.rpc('torrent-rename-path', { ids: [hash], path: current, name });
      } catch (err) {
        // Shared folder already renamed while placing an earlier file.
        if (depth === to.length) throw err;
      }
    }
  }

  async setLocation(hash: string, location: string): Promise<void> {
    await this.rpc('torrent-set-location', { ids: [hash], location, move: true });
  }

  async pause(hash: string): Promise<void> {
    await this.rpc('torrent-stop', { ids: [hash] });
  }

  async resume(hash: string): Promise<void> {
    await this.rpc('torrent-start', { ids: [hash] });
  }

  async remove(hash: string, deleteFiles: boolean): Promise<void> {
    await this.rpc('torrent-remove', { ids: [hash], 'delete-local-data': deleteFiles });
  }
}

// ── Deluge (Web UI JSON-RPC) ─────────────────────────────────────────────

interface DelugeTorrent {
  name: string;
  state: string;
  progress: number;
  download_payload_rate: number;
  upload_payload_rate: number;
  eta: number;
  num_seeds: number;
  num_peers: number;
  total_wanted: number;
  total_size: number;
  total_done: number;
  save_path: string;
  files?: { index: number; path: string; size: number }[];
  file_progress?: number[];
  file_priorities?: number[];
  piece_length?: number;
  num_pieces?: number;
}

export class DelugeClient implements TorrentClient {
  readonly kind = 'deluge' as const;
  readonly canOrganize = true;
  private cookie = '';
  private id = 0;
  private connected = false;

  constructor(
    private readonly baseUrl: string,
    private readonly password: string,
  ) {}

  private async raw<T>(method: string, params: unknown[]): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
        body: JSON.stringify({ method, params, id: ++this.id }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new ServiceError('qbit', friendly('Deluge', err));
    }
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    if (!res.ok) throw new ServiceError('qbit', `Deluge answered ${res.status}`, res.status);
    const body = (await res.json()) as { result: T; error: { message: string; code: number } | null };
    if (body.error) {
      // Code 1: not signed in (the session expired).
      if (body.error.code === 1) throw new ServiceError('qbit', 'Deluge: not signed in', 401);
      throw new ServiceError('qbit', `Deluge: ${body.error.message}`);
    }
    return body.result;
  }

  private async login(): Promise<void> {
    if (!(await this.raw<boolean>('auth.login', [this.password]))) throw new ServiceError('qbit', 'Deluge refused the password', 401);
    // The web UI talks to a daemon: connect to the first one if it isn't already.
    if (!(await this.raw<boolean>('web.connected', []))) {
      const hosts = await this.raw<[string, string, number, string][]>('web.get_hosts', []);
      if (!hosts.length) throw new ServiceError('qbit', 'Deluge’s web UI has no daemon to connect to');
      await this.raw('web.connect', [hosts[0]![0]]);
    }
    this.connected = true;
  }

  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    if (!this.connected) await this.login();
    try {
      return await this.raw<T>(method, params);
    } catch (err) {
      if ((err as ServiceError).status !== 401) throw err;
      this.connected = false;
      await this.login();
      return this.raw<T>(method, params);
    }
  }

  private async status(hash: string, keys: string[]): Promise<DelugeTorrent> {
    const r = await this.call<Record<string, DelugeTorrent>>('core.get_torrents_status', [{ id: [hash] }, keys]);
    const t = r[hash] ?? r[hash.toLowerCase()];
    if (!t) throw new ServiceError('qbit', 'Deluge doesn’t know that torrent', 404);
    return t;
  }

  async version(): Promise<string> {
    return String(await this.call<string>('daemon.info'));
  }

  async defaultSavePath(): Promise<string | null> {
    return (await this.call<string>('core.get_config_value', ['download_location'])) || null;
  }

  async ensureCategory(name: string): Promise<void> {
    // The Label plugin, if it's on.
    await this.call('label.add', [name]).catch(() => undefined);
  }

  async add(src: { magnet: string } | { torrent: Buffer }, opts: { category: string; tags: string }): Promise<void> {
    const options = { add_paused: false, sequential_download: true, prioritize_first_last_pieces: true };
    const id =
      'magnet' in src
        ? await this.call<string | null>('core.add_torrent_magnet', [src.magnet, options])
        : await this.call<string | null>('core.add_torrent_file', ['release.torrent', src.torrent.toString('base64'), options]);
    if (id) await this.call('label.set_torrent', [id, opts.category]).catch(() => undefined);
  }

  async torrents(hashes: string[]): Promise<QbitTorrent[]> {
    if (!hashes.length) return [];
    const keys = ['name', 'state', 'progress', 'download_payload_rate', 'upload_payload_rate', 'eta', 'num_seeds', 'num_peers', 'total_wanted', 'total_size', 'total_done', 'save_path'];
    const r = await this.call<Record<string, DelugeTorrent>>('core.get_torrents_status', [{ id: hashes }, keys]);
    return Object.entries(r).map(([hash, t]) => {
      const done = t.progress >= 100;
      const st =
        t.total_size === 0
          ? 'metaDL'
          : t.state === 'Paused'
            ? state(true, done, '')
            : t.state === 'Seeding'
              ? 'uploading'
              : t.state === 'Checking' || t.state === 'Allocating'
                ? 'checkingDL'
                : t.state === 'Queued'
                  ? done
                    ? 'queuedUP'
                    : 'queuedDL'
                  : t.state === 'Error'
                    ? 'error'
                    : t.state === 'Moving'
                      ? 'moving'
                      : t.download_payload_rate > 0
                        ? 'downloading'
                        : 'stalledDL';
      return {
        hash: hash.toLowerCase(),
        name: t.name,
        state: st,
        progress: t.progress / 100,
        dlspeed: t.download_payload_rate,
        upspeed: t.upload_payload_rate,
        eta: t.eta > 0 ? t.eta : 8640000,
        num_seeds: t.num_seeds,
        num_leechs: t.num_peers,
        size: t.total_wanted,
        total_size: t.total_size,
        amount_left: Math.max(0, t.total_wanted - t.total_done),
        save_path: t.save_path,
        content_path: path.join(t.save_path, t.name),
      };
    });
  }

  async files(hash: string): Promise<QbitFile[]> {
    const t = await this.status(hash, ['files', 'file_progress', 'file_priorities']);
    return (t.files ?? []).map((f) => ({
      index: f.index,
      name: f.path.replace(/\\/g, '/'),
      size: f.size,
      progress: t.file_progress?.[f.index] ?? 0,
      priority: t.file_priorities?.[f.index] ?? 1,
    }));
  }

  async properties(hash: string): Promise<{ piece_size: number; pieces_num: number; save_path: string }> {
    const t = await this.status(hash, ['piece_length', 'num_pieces', 'save_path']);
    return { piece_size: t.piece_length ?? 0, pieces_num: t.num_pieces ?? 0, save_path: t.save_path };
  }

  async pieceStates(hash: string): Promise<number[]> {
    const [files, props] = await Promise.all([this.files(hash), this.properties(hash)]);
    return piecesFromFiles(files, props.piece_size || 4 * 1024 * 1024);
  }

  async setFilePriority(hash: string, indexes: number[], priority: number): Promise<void> {
    if (!indexes.length) return;
    const t = await this.status(hash, ['file_priorities']);
    const prios = [...(t.file_priorities ?? [])];
    for (const i of indexes) prios[i] = priority;
    await this.call('core.set_torrent_options', [[hash], { file_priorities: prios }]);
  }

  async renameFile(hash: string, oldPath: string, newPath: string): Promise<void> {
    const files = await this.files(hash);
    const f = files.find((x) => x.name === oldPath);
    if (!f) throw new ServiceError('qbit', `Deluge has no file ${oldPath} in that torrent`);
    await this.call('core.rename_files', [hash, [[f.index, newPath]]]);
  }

  async setLocation(hash: string, location: string): Promise<void> {
    await this.call('core.move_storage', [[hash], location]);
  }

  async pause(hash: string): Promise<void> {
    await this.call('core.pause_torrent', [[hash]]);
  }

  async resume(hash: string): Promise<void> {
    await this.call('core.resume_torrent', [[hash]]);
  }

  async remove(hash: string, deleteFiles: boolean): Promise<void> {
    await this.call('core.remove_torrent', [hash, deleteFiles]);
  }
}

// ── µTorrent / BitTorrent (Web UI) ───────────────────────────────────────

/**
 * µTorrent and BitTorrent share one web API. It can't rename files or move a torrent, so
 * downloads stay in its download folder (which needs to be one of your library folders).
 */
export class UTorrentClient implements TorrentClient {
  readonly kind = 'utorrent' as const;
  readonly canOrganize = false;
  private token = '';
  private cookie = '';

  constructor(
    private readonly baseUrl: string,
    private readonly username: string,
    private readonly password: string,
  ) {}

  private headers(): Record<string, string> {
    return { ...basicAuth(this.username, this.password), ...(this.cookie ? { Cookie: this.cookie } : {}) };
  }

  private async login(): Promise<void> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/gui/token.html`, { headers: this.headers(), signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      throw new ServiceError('qbit', friendly('µTorrent', err));
    }
    if (res.status === 401) throw new ServiceError('qbit', 'µTorrent refused the user name or password', 401);
    if (!res.ok) throw new ServiceError('qbit', `µTorrent answered ${res.status}`, res.status);
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    this.token = />([^<]+)</.exec(await res.text())?.[1]?.trim() ?? '';
    if (!this.token) throw new ServiceError('qbit', 'µTorrent didn’t give a sign-in token');
  }

  async call<T>(query: Record<string, string | string[]>, body?: FormData, retry = true): Promise<T> {
    if (!this.token) await this.login();
    const qs = new URLSearchParams({ token: this.token });
    for (const [k, v] of Object.entries(query)) for (const x of Array.isArray(v) ? v : [v]) qs.append(k, x);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/gui/?${qs}`, { method: body ? 'POST' : 'GET', body, headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      throw new ServiceError('qbit', friendly('µTorrent', err));
    }
    if ((res.status === 400 || res.status === 401) && retry) {
      this.token = '';
      return this.call(query, body, false);
    }
    if (!res.ok) throw new ServiceError('qbit', `µTorrent answered ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  async version(): Promise<string> {
    const r = await this.call<{ build?: number }>({ list: '1' });
    return r.build ? `build ${r.build}` : 'Web UI';
  }

  async defaultSavePath(): Promise<string | null> {
    const r = await this.call<{ settings?: [string, number, string][] }>({ action: 'getsettings' });
    const get = (k: string) => r.settings?.find((s) => s[0] === k)?.[2];
    return get('dir_active_download_flag') === 'true' ? (get('dir_active_download') ?? null) : null;
  }

  async ensureCategory(): Promise<void> {
    /* labels are set per torrent */
  }

  async add(src: { magnet: string } | { torrent: Buffer }): Promise<void> {
    if ('magnet' in src) {
      await this.call({ action: 'add-url', s: src.magnet });
      return;
    }
    const form = new FormData();
    form.set('torrent_file', new Blob([new Uint8Array(src.torrent)], { type: 'application/x-bittorrent' }), 'release.torrent');
    await this.call({ action: 'add-file' }, form);
  }

  async torrents(hashes: string[]): Promise<QbitTorrent[]> {
    if (!hashes.length) return [];
    const want = new Set(hashes.map((h) => h.toLowerCase()));
    const r = await this.call<{ torrents?: unknown[][] }>({ list: '1' });
    return (r.torrents ?? [])
      .filter((t) => want.has(String(t[0]).toLowerCase()))
      .map((t) => {
        const status = Number(t[1]);
        const permille = Number(t[4]);
        const done = permille >= 1000;
        const started = (status & 1) !== 0;
        const paused = (status & 32) !== 0 || !started;
        const st = (status & 16) !== 0 ? 'error' : (status & 2) !== 0 ? 'checkingDL' : paused ? state(true, done, '') : done ? 'uploading' : Number(t[9]) > 0 ? 'downloading' : 'stalledDL';
        const savePath = String(t[26] ?? '');
        return {
          hash: String(t[0]).toLowerCase(),
          name: String(t[2]),
          state: st,
          progress: permille / 1000,
          dlspeed: Number(t[9]),
          upspeed: Number(t[8]),
          eta: Number(t[10]) > 0 ? Number(t[10]) : 8640000,
          num_seeds: Number(t[14]),
          num_leechs: Number(t[12]),
          size: Number(t[3]),
          total_size: Number(t[3]),
          amount_left: Number(t[18]),
          save_path: savePath ? path.dirname(savePath) : '',
          content_path: savePath,
        };
      });
  }

  async files(hash: string): Promise<QbitFile[]> {
    const r = await this.call<{ files?: [string, [string, number, number, number][]] }>({ action: 'getfiles', hash: hash.toUpperCase() });
    const [, list] = r.files ?? ['', []];
    const [t] = await this.torrents([hash]);
    // µTorrent lists paths inside the torrent's own folder: prefix it, as qBittorrent does.
    const root = list.length > 1 && t ? `${t.name}/` : '';
    return list.map((f, i) => ({ index: i, name: `${root}${f[0].replace(/\\/g, '/')}`, size: f[1], progress: f[1] ? f[2] / f[1] : 1, priority: f[3] }));
  }

  async properties(hash: string): Promise<{ piece_size: number; pieces_num: number; save_path: string }> {
    const [t] = await this.torrents([hash]);
    const pieceSize = 4 * 1024 * 1024;
    return { piece_size: pieceSize, pieces_num: Math.ceil((t?.total_size ?? 0) / pieceSize), save_path: t?.save_path ?? '' };
  }

  async pieceStates(hash: string): Promise<number[]> {
    return piecesFromFiles(await this.files(hash), 4 * 1024 * 1024);
  }

  async setFilePriority(hash: string, indexes: number[], priority: number): Promise<void> {
    if (!indexes.length) return;
    await this.call({ action: 'setprio', hash: hash.toUpperCase(), p: String(priority), f: indexes.map(String) });
  }

  async renameFile(): Promise<void> {
    throw new ServiceError('qbit', 'µTorrent can’t rename files: downloads stay where it saves them');
  }

  async setLocation(): Promise<void> {
    throw new ServiceError('qbit', 'µTorrent can’t move downloads: they stay where it saves them');
  }

  async pause(hash: string): Promise<void> {
    await this.call({ action: 'stop', hash: hash.toUpperCase() });
  }

  async resume(hash: string): Promise<void> {
    await this.call({ action: 'start', hash: hash.toUpperCase() });
  }

  async remove(hash: string, deleteFiles: boolean): Promise<void> {
    await this.call({ action: deleteFiles ? 'removedata' : 'remove', hash: hash.toUpperCase() });
  }
}
