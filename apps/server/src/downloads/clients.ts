/** Thin HTTP clients for Prowlarr (search) and qBittorrent's Web API (downloads). */
import { HttpError } from '../auth/auth';
import type { ReleaseSearch } from './indexers';
import type { TorrentClient } from './torrentClients';

export class ServiceError extends Error {
  constructor(
    readonly service: 'prowlarr' | 'qbit',
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

function friendly(service: 'Prowlarr' | 'qBittorrent', err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string } };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError')
    return `${service} didn’t answer in time`;
  const code = e?.cause?.code;
  if (code === 'ECONNREFUSED') return `${service} isn’t running at that address`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Can’t find ${service} at that address`;
  return `${service}: ${e?.message ?? String(err)}`;
}

export function serviceHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof ServiceError) return new HttpError(502, `${err.service}_error`, err.message);
  return new HttpError(502, 'download_service_error', (err as Error)?.message ?? String(err));
}

// ── Prowlarr ─────────────────────────────────────────────────────────────

export interface ProwlarrRelease {
  guid: string;
  title: string;
  size?: number;
  indexer?: string;
  indexerId?: number;
  seeders?: number;
  leechers?: number;
  publishDate?: string;
  downloadUrl?: string;
  magnetUrl?: string;
  infoUrl?: string;
  protocol?: string;
  categories?: { id: number; name?: string }[];
}

export class ProwlarrClient implements ReleaseSearch {
  readonly name = 'Prowlarr';
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  /** Whether a URL points at this Prowlarr (same scheme, host and port). */
  isOwnOrigin(url: string): boolean {
    try {
      return new URL(url).origin === new URL(this.baseUrl).origin;
    } catch {
      return false;
    }
  }

  private async get<T>(path: string, timeoutMs = 20_000): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        headers: { 'X-Api-Key': this.apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new ServiceError('prowlarr', friendly('Prowlarr', err));
    }
    if (res.status === 401 || res.status === 403)
      throw new ServiceError('prowlarr', 'Prowlarr refused the API key', res.status);
    if (!res.ok) throw new ServiceError('prowlarr', `Prowlarr answered ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  async status(): Promise<{ version: string }> {
    return this.get('/api/v1/system/status');
  }

  async indexerCount(): Promise<number> {
    const list = await this.get<{ enable?: boolean }[]>('/api/v1/indexer');
    return list.filter((i) => i.enable !== false).length;
  }

  /** Search every enabled indexer. Categories: 2000 = films, 5000 = TV. */
  async search(query: string, categories: number[]): Promise<ProwlarrRelease[]> {
    const qs = new URLSearchParams({ query, type: 'search', limit: '200' });
    for (const c of categories) qs.append('categories', String(c));
    return this.get<ProwlarrRelease[]>(`/api/v1/search?${qs}`, 90_000);
  }

  /**
   * Fetch what a release's download link points at: a magnet link (Prowlarr answers with a
   * redirect) or the .torrent file itself.
   */
  async fetchTorrent(downloadUrl: string): Promise<{ magnet: string } | { torrent: Buffer }> {
    let link = downloadUrl;
    for (let hop = 0; hop < 4; hop++) {
      if (link.startsWith('magnet:')) return { magnet: link };
      let res: Response;
      try {
        res = await fetch(link, {
          redirect: 'manual',
          // The key is Prowlarr's: never send it to an indexer a link or redirect points at.
          headers: this.isOwnOrigin(link) ? { 'X-Api-Key': this.apiKey } : {},
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        throw new ServiceError('prowlarr', friendly('Prowlarr', err));
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new ServiceError('prowlarr', 'The indexer sent an empty redirect');
        link = new URL(loc, link).toString();
        continue;
      }
      if (!res.ok)
        throw new ServiceError(
          'prowlarr',
          `The indexer answered ${res.status} for the torrent`,
          res.status,
        );
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 20 * 1024 * 1024)
        throw new ServiceError('prowlarr', 'That torrent file is too big');
      return { torrent: buf };
    }
    throw new ServiceError('prowlarr', 'Too many redirects fetching the torrent');
  }
}

// ── qBittorrent ──────────────────────────────────────────────────────────

export interface QbitTorrent {
  hash: string;
  name: string;
  state: string;
  progress: number;
  dlspeed: number;
  upspeed: number;
  eta: number;
  num_seeds: number;
  num_leechs: number;
  size: number;
  total_size: number;
  amount_left: number;
  save_path: string;
  content_path?: string;
  seq_dl?: boolean;
  f_l_piece_prio?: boolean;
}

export interface QbitFile {
  index?: number;
  name: string;
  size: number;
  progress: number;
  priority: number;
  piece_range?: [number, number];
}

export class QbitClient implements TorrentClient {
  readonly kind = 'qbittorrent' as const;
  readonly canOrganize = true;
  private sid: string | null = null;
  private v5: boolean | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly username: string,
    private readonly password: string,
  ) {}

  private async login(): Promise<void> {
    const body = new URLSearchParams({ username: this.username, password: this.password });
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/v2/auth/login`, {
        method: 'POST',
        body,
        headers: { Referer: this.baseUrl, Origin: this.baseUrl },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new ServiceError('qbit', friendly('qBittorrent', err));
    }
    const text = await res.text();
    if (res.status === 403)
      throw new ServiceError(
        'qbit',
        'qBittorrent has blocked this address after failed sign-ins',
        403,
      );
    if (!res.ok || !/^ok/i.test(text.trim()))
      throw new ServiceError('qbit', 'qBittorrent refused the user name or password', res.status);
    const cookie = res.headers.get('set-cookie') ?? '';
    this.sid = /SID=([^;]+)/.exec(cookie)?.[1] ?? null;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: URLSearchParams | FormData,
    retry = true,
  ): Promise<Response> {
    const headers: Record<string, string> = { Referer: this.baseUrl, Origin: this.baseUrl };
    if (this.sid) headers.Cookie = `SID=${this.sid}`;
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/v2${path}`, {
        method,
        body,
        headers,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new ServiceError('qbit', friendly('qBittorrent', err));
    }
    if (res.status === 403 && retry) {
      // Not signed in (or the session expired): sign in once and try again.
      await this.login();
      return this.call(method, path, body, false);
    }
    if (res.status === 403)
      throw new ServiceError('qbit', 'qBittorrent wants a user name and password', 403);
    return res;
  }

  private async json<T>(path: string): Promise<T> {
    const res = await this.call('GET', path);
    if (res.status === 404)
      throw new ServiceError('qbit', 'qBittorrent doesn’t know that torrent', 404);
    if (!res.ok) throw new ServiceError('qbit', `qBittorrent answered ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  private async post(path: string, fields: Record<string, string>): Promise<Response> {
    const res = await this.call('POST', path, new URLSearchParams(fields));
    return res;
  }

  private async postOk(path: string, fields: Record<string, string>, what: string): Promise<void> {
    const res = await this.post(path, fields);
    if (!res.ok) {
      const text = (await res.text()).trim();
      throw new ServiceError(
        'qbit',
        `qBittorrent couldn’t ${what}${text ? `: ${text}` : ` (${res.status})`}`,
        res.status,
      );
    }
  }

  async version(): Promise<string> {
    const res = await this.call('GET', '/app/version');
    if (!res.ok) throw new ServiceError('qbit', `qBittorrent answered ${res.status}`, res.status);
    const v = (await res.text()).trim();
    this.v5 = /^v?([5-9]|\d{2,})\./.test(v);
    return v;
  }

  /** Where qBittorrent saves new torrents, as qBittorrent sees the disk. */
  async defaultSavePath(): Promise<string | null> {
    const p = await this.json<{ save_path?: string }>('/app/preferences');
    return p.save_path || null;
  }

  async ensureCategory(name: string): Promise<void> {
    const cats = await this.json<Record<string, unknown>>('/torrents/categories');
    if (cats[name]) return;
    const res = await this.post('/torrents/createCategory', { category: name, savePath: '' });
    if (!res.ok && res.status !== 409)
      throw new ServiceError(
        'qbit',
        `qBittorrent couldn’t create the "${name}" category`,
        res.status,
      );
  }

  async add(
    src: { magnet: string } | { torrent: Buffer },
    opts: { category: string; tags: string },
  ): Promise<void> {
    const form = new FormData();
    if ('magnet' in src) form.set('urls', src.magnet);
    else
      form.set(
        'torrents',
        new Blob([new Uint8Array(src.torrent)], { type: 'application/x-bittorrent' }),
        'release.torrent',
      );
    form.set('category', opts.category);
    form.set('tags', opts.tags);
    form.set('autoTMM', 'false');
    form.set('sequentialDownload', 'true');
    form.set('firstLastPiecePrio', 'true');
    form.set('paused', 'false');
    form.set('stopped', 'false');
    const res = await this.call('POST', '/torrents/add', form);
    const text = (await res.text()).trim();
    if (!res.ok || /^fails/i.test(text))
      throw new ServiceError(
        'qbit',
        `qBittorrent wouldn’t add the torrent${text ? ` (${text})` : ''}`,
        res.status,
      );
  }

  async torrents(hashes: string[]): Promise<QbitTorrent[]> {
    if (!hashes.length) return [];
    return this.json<QbitTorrent[]>(`/torrents/info?hashes=${hashes.join('|')}`);
  }

  async files(hash: string): Promise<QbitFile[]> {
    const list = await this.json<QbitFile[]>(`/torrents/files?hash=${hash}`);
    return list.map((f, i) => ({ ...f, index: f.index ?? i, name: f.name.replace(/\\/g, '/') }));
  }

  async properties(
    hash: string,
  ): Promise<{ piece_size: number; pieces_num: number; save_path: string }> {
    return this.json(`/torrents/properties?hash=${hash}`);
  }

  async pieceStates(hash: string): Promise<number[]> {
    return this.json(`/torrents/pieceStates?hash=${hash}`);
  }

  async setFilePriority(hash: string, indexes: number[], priority: number): Promise<void> {
    if (!indexes.length) return;
    await this.postOk(
      '/torrents/filePrio',
      { hash, id: indexes.join('|'), priority: String(priority) },
      'skip the extra files',
    );
  }

  async renameFile(hash: string, oldPath: string, newPath: string): Promise<void> {
    await this.postOk('/torrents/renameFile', { hash, oldPath, newPath }, `rename ${oldPath}`);
  }

  async setLocation(hash: string, location: string): Promise<void> {
    await this.postOk('/torrents/setLocation', { hashes: hash, location }, 'move the download');
  }

  async pause(hash: string): Promise<void> {
    if (this.v5 === null) await this.version().catch(() => {});
    await this.postOk(
      this.v5 ? '/torrents/stop' : '/torrents/pause',
      { hashes: hash },
      'pause the download',
    );
  }

  async resume(hash: string): Promise<void> {
    if (this.v5 === null) await this.version().catch(() => {});
    await this.postOk(
      this.v5 ? '/torrents/start' : '/torrents/resume',
      { hashes: hash },
      'resume the download',
    );
  }

  async remove(hash: string, deleteFiles: boolean): Promise<void> {
    await this.postOk(
      '/torrents/delete',
      { hashes: hash, deleteFiles: String(deleteFiles) },
      'remove the download',
    );
  }
}
