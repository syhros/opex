/**
 * Bring watch history and the watchlist over from Plex.
 *
 * Sign-in is Plex's own PIN flow (the person approves opex on plex.tv; opex never sees their
 * password) or a pasted token. opex then reads, from their Plex server, which films and
 * episodes were watched or are part-watched, and their plex.tv watchlist, matched to opex by
 * TMDB id. Titles opex hasn't matched yet are kept and applied as they are matched, so the
 * import can run right after the first scan starts.
 *
 * Opex's own progress always wins: something watched or started in opex isn't overwritten.
 */
import crypto from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Ctx } from '../context';
import { items, userItemState, wanted, watchlist } from '../db/schema';
import { HttpError } from '../auth/auth';

const CLIENT_ID_KEY = 'plex_client_id';
const SECRETS_KEY = 'plex_secrets';
const STATUS_KEY = 'plex_import_status';
const pendingKey = (userId: number) => `plex_pending_${userId}`;

export interface PlexHistoryEntry {
  kind: 'movie' | 'episode';
  /** The film's, or the episode's show's, TMDB id. */
  tmdbId: number;
  season?: number;
  episode?: number;
  title: string;
  watched: boolean;
  positionS: number;
  durationS: number;
  playCount: number;
  lastViewedAt: string | null;
}

export interface PlexWatchlistEntry {
  kind: 'movie' | 'show';
  tmdbId: number;
  title: string;
  year: number | null;
}

export interface PlexImportStatus {
  state: 'idle' | 'running' | 'done' | 'error';
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  /** What Plex had, and how much of it opex has applied so far (the rest waits for matching). */
  found: { watched: number; inProgress: number; watchlist: number };
  applied: { history: number; watchlist: number };
  waiting: number;
  /** Why the plex.tv watchlist couldn't be read (the history still came over). */
  watchlistError?: string | null;
}

export interface PlexServerInfo {
  name: string;
  /** Addresses to try, local ones first. */
  urls: string[];
  owned: boolean;
}

type Fetch = typeof fetch;

interface PlexMeta {
  ratingKey?: string;
  type?: string;
  title?: string;
  year?: number;
  Guid?: { id: string }[];
  viewCount?: number;
  viewOffset?: number;
  lastViewedAt?: number;
  duration?: number;
  grandparentRatingKey?: string;
  parentIndex?: number;
  index?: number;
}

/** The TMDB id in a Plex item's Guid list ("tmdb://603"). */
export function tmdbIdOf(m: { Guid?: { id: string }[] }): number | null {
  for (const g of m.Guid ?? []) {
    const hit = /^tmdb:\/\/(\d+)$/.exec(g.id);
    if (hit) return Number(hit[1]);
  }
  return null;
}

export class PlexService {
  private pendingTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly ctx: Ctx,
    private readonly http: Fetch = fetch,
    private readonly plexTv = 'https://plex.tv',
    private readonly discover = 'https://discover.provider.plex.tv',
  ) {}

  // ── Sign-in ──────────────────────────────────────────────────────────

  private clientId(): string {
    let id = this.ctx.settings.getValue<string>(CLIENT_ID_KEY);
    if (!id) {
      id = `opex-${crypto.randomUUID()}`;
      this.ctx.settings.setValue(CLIENT_ID_KEY, id);
    }
    return id;
  }

  private headers(token?: string): Record<string, string> {
    return {
      Accept: 'application/json',
      'X-Plex-Product': 'opex',
      'X-Plex-Client-Identifier': this.clientId(),
      ...(token ? { 'X-Plex-Token': token } : {}),
    };
  }

  token(): string | null {
    return this.ctx.settings.getValue<{ token?: string }>(SECRETS_KEY)?.token ?? null;
  }

  setToken(token: string | null): void {
    this.ctx.settings.setValue(SECRETS_KEY, token ? { token } : {});
  }

  private async get<T>(url: string, token?: string, timeoutMs = 30_000): Promise<T> {
    let res: Response;
    try {
      res = await this.http(url, { headers: this.headers(token), signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      const e = err as { name?: string; cause?: { code?: string } };
      throw new HttpError(
        502,
        'plex_unreachable',
        e.name === 'TimeoutError' ? 'Plex didn’t answer in time' : e.cause?.code === 'ECONNREFUSED' ? 'Plex isn’t running at that address' : `Couldn’t reach Plex: ${(err as Error).message}`,
      );
    }
    if (res.status === 401) throw new HttpError(401, 'plex_signed_out', 'Plex refused the sign-in. Sign in with Plex again.');
    if (!res.ok) throw new HttpError(502, 'plex_error', `Plex answered ${res.status}`);
    return (await res.json()) as T;
  }

  /** Start Plex's PIN sign-in: the person opens `authUrl` and approves opex. */
  async createPin(): Promise<{ id: number; code: string; authUrl: string }> {
    let res: Response;
    try {
      res = await this.http(`${this.plexTv}/api/v2/pins?strong=true`, { method: 'POST', headers: this.headers(), signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      throw new HttpError(502, 'plex_unreachable', `Couldn’t reach plex.tv: ${(err as Error).message}`);
    }
    if (!res.ok) throw new HttpError(502, 'plex_error', `plex.tv answered ${res.status}`);
    const pin = (await res.json()) as { id: number; code: string };
    const qs = new URLSearchParams({ clientID: this.clientId(), code: pin.code, 'context[device][product]': 'opex' });
    return { id: pin.id, code: pin.code, authUrl: `https://app.plex.tv/auth#?${qs}` };
  }

  /** Has the person approved the PIN yet? Saves the token when they have. */
  async checkPin(id: number): Promise<{ done: boolean }> {
    const pin = await this.get<{ authToken?: string | null }>(`${this.plexTv}/api/v2/pins/${id}`);
    if (!pin.authToken) return { done: false };
    this.setToken(pin.authToken);
    return { done: true };
  }

  /** The person's Plex servers (from plex.tv), with local addresses first. */
  async servers(): Promise<PlexServerInfo[]> {
    const token = this.token();
    if (!token) throw new HttpError(409, 'plex_signed_out', 'Sign in with Plex first');
    const list = await this.get<{ name: string; provides: string; owned?: boolean; connections?: { uri: string; local: boolean; relay?: boolean }[] }[]>(
      `${this.plexTv}/api/v2/resources?includeHttps=1&includeRelay=0`,
      token,
    );
    return list
      .filter((r) => r.provides.split(',').includes('server'))
      .map((r) => ({
        name: r.name,
        owned: r.owned !== false,
        urls: [...(r.connections ?? [])].filter((c) => !c.relay).sort((a, b) => Number(b.local) - Number(a.local)).map((c) => c.uri),
      }));
  }

  // ── Reading Plex ─────────────────────────────────────────────────────

  private async all(serverUrl: string, path: string, token: string): Promise<PlexMeta[]> {
    const out: PlexMeta[] = [];
    const size = 500;
    for (let start = 0; ; start += size) {
      const sep = path.includes('?') ? '&' : '?';
      const page = await this.get<{ MediaContainer: { Metadata?: PlexMeta[]; totalSize?: number; size?: number } }>(
        `${serverUrl}${path}${sep}X-Plex-Container-Start=${start}&X-Plex-Container-Size=${size}`,
        token,
        60_000,
      );
      const got = page.MediaContainer.Metadata ?? [];
      out.push(...got);
      const total = page.MediaContainer.totalSize ?? out.length;
      if (got.length < size || out.length >= total) return out;
    }
  }

  /** Watched and part-watched films and episodes on a Plex server, and the plex.tv watchlist. */
  async read(serverUrl: string): Promise<{ history: PlexHistoryEntry[]; watchlist: PlexWatchlistEntry[]; watchlistError: string | null }> {
    const token = this.token();
    if (!token) throw new HttpError(409, 'plex_signed_out', 'Sign in with Plex first');
    const base = serverUrl.replace(/\/+$/, '');
    const sections = await this.get<{ MediaContainer: { Directory?: { key: string; type: string }[] } }>(`${base}/library/sections`, token);
    const history: PlexHistoryEntry[] = [];
    const entry = (m: PlexMeta, kind: 'movie' | 'episode', tmdbId: number, extra: Partial<PlexHistoryEntry> = {}): PlexHistoryEntry => ({
      kind,
      tmdbId,
      title: m.title ?? '',
      watched: (m.viewCount ?? 0) > 0,
      positionS: (m.viewOffset ?? 0) / 1000,
      durationS: (m.duration ?? 0) / 1000,
      playCount: m.viewCount ?? 0,
      lastViewedAt: m.lastViewedAt ? new Date(m.lastViewedAt * 1000).toISOString() : null,
      ...extra,
    });
    const seen = (m: PlexMeta) => (m.viewCount ?? 0) > 0 || (m.viewOffset ?? 0) > 0;
    for (const s of sections.MediaContainer.Directory ?? []) {
      if (s.type === 'movie') {
        for (const m of await this.all(base, `/library/sections/${s.key}/all?type=1&includeGuids=1`, token)) {
          const id = tmdbIdOf(m);
          if (id && seen(m)) history.push(entry(m, 'movie', id));
        }
      } else if (s.type === 'show') {
        const shows = new Map<string, number>();
        for (const m of await this.all(base, `/library/sections/${s.key}/all?type=2&includeGuids=1`, token)) {
          const id = tmdbIdOf(m);
          if (id && m.ratingKey) shows.set(m.ratingKey, id);
        }
        for (const m of await this.all(base, `/library/sections/${s.key}/all?type=4`, token)) {
          const showId = m.grandparentRatingKey ? shows.get(m.grandparentRatingKey) : undefined;
          if (showId && seen(m) && m.parentIndex != null && m.index != null) history.push(entry(m, 'episode', showId, { season: m.parentIndex, episode: m.index }));
        }
      }
    }
    // The watchlist lives on plex.tv; a failure there doesn't spoil the history.
    let list: PlexWatchlistEntry[] = [];
    let watchlistError: string | null = null;
    try {
      // plex.tv serves the watchlist in pages of at most 100 (a bigger page is a 400).
      const entries: PlexMeta[] = [];
      for (let start = 0; ; start += 100) {
        const wl = await this.get<{ MediaContainer: { Metadata?: PlexMeta[]; totalSize?: number } }>(
          `${this.discover}/library/sections/watchlist/all?includeGuids=1&X-Plex-Container-Start=${start}&X-Plex-Container-Size=100`,
          token,
        );
        const got = wl.MediaContainer.Metadata ?? [];
        entries.push(...got);
        if (got.length < 100 || entries.length >= (wl.MediaContainer.totalSize ?? entries.length)) break;
      }
      list = entries.flatMap((m) => {
        const id = tmdbIdOf(m);
        return id && (m.type === 'movie' || m.type === 'show') ? [{ kind: m.type, tmdbId: id, title: m.title ?? '', year: m.year ?? null }] : [];
      });
    } catch (err) {
      watchlistError = (err as Error).message;
      this.ctx.log.warn({ err: watchlistError }, 'plex watchlist not read');
    }
    return { history, watchlist: list, watchlistError };
  }

  // ── Applying it ──────────────────────────────────────────────────────

  status(): PlexImportStatus {
    return (
      this.ctx.settings.getValue<PlexImportStatus>(STATUS_KEY) ?? {
        state: 'idle',
        startedAt: null,
        finishedAt: null,
        error: null,
        found: { watched: 0, inProgress: 0, watchlist: 0 },
        applied: { history: 0, watchlist: 0 },
        waiting: 0,
      }
    );
  }

  private setStatus(patch: Partial<PlexImportStatus>): void {
    this.ctx.settings.setValue(STATUS_KEY, { ...this.status(), ...patch });
  }

  /** Read Plex in the background and apply what can be applied now. */
  start(userId: number, serverUrl: string): PlexImportStatus {
    if (!this.token()) throw new HttpError(409, 'plex_signed_out', 'Sign in with Plex first');
    if (this.status().state === 'running') return this.status();
    this.setStatus({ state: 'running', startedAt: new Date().toISOString(), finishedAt: null, error: null });
    void this.run(userId, serverUrl);
    return this.status();
  }

  private async run(userId: number, serverUrl: string): Promise<void> {
    try {
      const { history, watchlist: list, watchlistError } = await this.read(serverUrl);
      this.ctx.settings.setValue(pendingKey(userId), { history, watchlist: list });
      this.setStatus({
        found: { watched: history.filter((h) => h.watched).length, inProgress: history.filter((h) => !h.watched).length, watchlist: list.length },
        applied: { history: 0, watchlist: 0 },
        watchlistError,
      });
      this.applyPending(userId);
      this.setStatus({ state: 'done', finishedAt: new Date().toISOString() });
      this.ctx.log.info({ history: history.length, watchlist: list.length }, 'plex import read');
    } catch (err) {
      this.setStatus({ state: 'error', finishedAt: new Date().toISOString(), error: (err as Error).message });
      this.ctx.log.warn({ err: (err as Error).message }, 'plex import failed');
    }
  }

  /** After matching: apply waiting Plex history (soon, coalescing a burst of matches). */
  schedulePending(): void {
    if (this.pendingTimer) return;
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      for (const key of this.pendingUsers()) this.applyPending(key);
    }, 3000);
    this.pendingTimer.unref?.();
  }

  private pendingUsers(): number[] {
    const rows = this.ctx.db.$client.prepare("SELECT key FROM settings WHERE key LIKE 'plex_pending_%'").all() as { key: string }[];
    return rows.map((r) => Number(r.key.slice('plex_pending_'.length))).filter((n) => Number.isInteger(n));
  }

  /** Apply what matches now; keep the rest for later. Returns how much was applied. */
  applyPending(userId: number): { history: number; watchlist: number } {
    const pending = this.ctx.settings.getValue<{ history: PlexHistoryEntry[]; watchlist: PlexWatchlistEntry[] }>(pendingKey(userId));
    if (!pending) return { history: 0, watchlist: 0 };
    const db = this.ctx.db;
    const now = new Date().toISOString();
    let appliedHistory = 0;
    let appliedList = 0;
    const left: PlexHistoryEntry[] = [];
    db.$client.transaction(() => {
      for (const h of pending.history) {
        const targets =
          h.kind === 'movie'
            ? db.select({ id: items.id }).from(items).where(and(eq(items.kind, 'movie'), eq(items.tmdbId, h.tmdbId))).all()
            : db
                .select({ id: items.id })
                .from(items)
                .where(
                  and(
                    eq(items.kind, 'episode'),
                    eq(items.seasonNumber, h.season ?? -1),
                    sql`(${items.episodeNumber} = ${h.episode ?? -1} OR (${items.episodeEnd} IS NOT NULL AND ${items.episodeNumber} <= ${h.episode ?? -1} AND ${items.episodeEnd} >= ${h.episode ?? -1}))`,
                    inArray(
                      items.showId,
                      db.select({ id: items.id }).from(items).where(and(eq(items.kind, 'show'), eq(items.tmdbId, h.tmdbId))),
                    ),
                  ),
                )
                .all();
        if (!targets.length) {
          left.push(h);
          continue;
        }
        for (const t of targets) {
          const cur = db.select().from(userItemState).where(and(eq(userItemState.userId, userId), eq(userItemState.itemId, t.id))).get();
          // Opex's own progress wins.
          if (cur && (cur.watched || cur.positionS > 0)) continue;
          const values = {
            watched: h.watched,
            watchedAt: h.watched ? (h.lastViewedAt ?? now) : null,
            positionS: h.watched ? 0 : h.positionS,
            durationS: h.durationS,
            playCount: h.playCount,
            lastPlayedAt: h.lastViewedAt,
            updatedAt: now,
          };
          if (cur) db.update(userItemState).set(values).where(and(eq(userItemState.userId, userId), eq(userItemState.itemId, t.id))).run();
          else db.insert(userItemState).values({ userId, itemId: t.id, ...values }).run();
        }
        appliedHistory++;
      }
      // Watchlist: in the library → the watchlist; not (yet) → "wanted", which opex adopts on arrival.
      for (const w of pending.watchlist) {
        const item = db.select({ id: items.id }).from(items).where(and(eq(items.kind, w.kind), eq(items.tmdbId, w.tmdbId))).orderBy(items.id).get();
        if (item) db.insert(watchlist).values({ userId, itemId: item.id }).onConflictDoNothing().run();
        else db.insert(wanted).values({ userId, kind: w.kind, tmdbId: w.tmdbId, title: w.title || 'Untitled', year: w.year }).onConflictDoNothing().run();
        appliedList++;
      }
    })();
    // The watchlist is done in one go; history not matched yet waits.
    if (left.length) this.ctx.settings.setValue(pendingKey(userId), { history: left, watchlist: [] });
    else this.ctx.db.$client.prepare('DELETE FROM settings WHERE key = ?').run(pendingKey(userId));
    const st = this.status();
    this.setStatus({ applied: { history: st.applied.history + appliedHistory, watchlist: st.applied.watchlist + appliedList }, waiting: left.length });
    if (appliedHistory || appliedList) this.ctx.events.broadcast({ type: 'continue-changed' });
    return { history: appliedHistory, watchlist: appliedList };
  }
}
