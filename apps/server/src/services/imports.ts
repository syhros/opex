/**
 * "Import watch history" from Jellyfin, Emby, Kodi or a file (Plex has its own sign-in in
 * services/plex.ts). Reading happens in the background; what matches is applied by
 * importWatchHistory (newer plays in opex win, nothing is ever un-watched), and what doesn't
 * match yet is kept per user and tried again as scans match more titles.
 */
import type { HistoryEntry, HistoryImportResult } from '@opex/shared';
import type { Ctx } from '../context';
import { HttpError } from '../auth/auth';
import { importWatchHistory } from './importHistory';
import { parseHistoryFile, readJellyfin, readKodi } from './importSources';

export type ImportSource = 'jellyfin' | 'emby' | 'kodi' | 'file';

export interface ImportStatus {
  source: ImportSource | null;
  state: 'idle' | 'running' | 'done' | 'error';
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  found: { watched: number; inProgress: number };
  applied: number;
  /** opex already had a newer play of these. */
  keptNewer: number;
  /** Not in opex yet: applied when a scan matches them. */
  waiting: number;
}

export type ServerImport =
  | { source: 'jellyfin' | 'emby'; url: string; username: string; password: string }
  | { source: 'kodi'; url: string; username?: string; password?: string };

const STATUS_KEY = 'import_status';
const PENDING_PREFIX = 'import_pending_';
const pendingKey = (userId: number) => `${PENDING_PREFIX}${userId}`;

type Fetch = typeof fetch;

export class ImportService {
  private pendingTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly ctx: Ctx,
    private readonly http: Fetch = fetch,
  ) {}

  status(): ImportStatus {
    return (
      this.ctx.settings.getValue<ImportStatus>(STATUS_KEY) ?? {
        source: null,
        state: 'idle',
        startedAt: null,
        finishedAt: null,
        error: null,
        found: { watched: 0, inProgress: 0 },
        applied: 0,
        keptNewer: 0,
        waiting: 0,
      }
    );
  }

  private setStatus(patch: Partial<ImportStatus>): void {
    this.ctx.settings.setValue(STATUS_KEY, { ...this.status(), ...patch });
  }

  /** Read another app's history in the background, then apply it. */
  start(userId: number, req: ServerImport): ImportStatus {
    if (this.status().state === 'running') throw new HttpError(409, 'import_running', 'An import is already running');
    this.setStatus({
      source: req.source,
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      found: { watched: 0, inProgress: 0 },
      applied: 0,
      keptNewer: 0,
      waiting: 0,
    });
    void this.run(userId, req);
    return this.status();
  }

  private async run(userId: number, req: ServerImport): Promise<void> {
    try {
      const entries =
        req.source === 'kodi'
          ? await readKodi(this.http, req)
          : await readJellyfin(this.http, { url: req.url, username: req.username, password: req.password, app: req.source === 'emby' ? 'Emby' : 'Jellyfin' });
      this.apply(userId, req.source, entries);
      this.ctx.log.info({ source: req.source, entries: entries.length }, 'watch history import read');
    } catch (err) {
      this.setStatus({ state: 'error', finishedAt: new Date().toISOString(), error: (err as Error).message });
      this.ctx.log.warn({ source: req.source, err: (err as Error).message }, 'watch history import failed');
    }
  }

  /**
   * A history file: with `dryRun`, what would happen (nothing is written); otherwise apply
   * it now. Returns the matcher's result plus how many rows couldn't be read.
   */
  file(userId: number, name: string, text: string, dryRun: boolean): HistoryImportResult & { entries: number; skipped: number } {
    const { entries, skipped } = parseHistoryFile(name, text);
    if (dryRun) return { ...importWatchHistory(this.ctx, userId, entries, true), entries: entries.length, skipped };
    if (this.status().state === 'running') throw new HttpError(409, 'import_running', 'An import is already running');
    this.setStatus({ source: 'file', startedAt: new Date().toISOString() });
    const res = this.apply(userId, 'file', entries);
    return { ...res, entries: entries.length, skipped };
  }

  private apply(userId: number, source: ImportSource, entries: HistoryEntry[]): HistoryImportResult {
    const left: HistoryEntry[] = [];
    const res = importWatchHistory(this.ctx, userId, entries, false, left);
    this.savePending(userId, left);
    this.setStatus({
      source,
      state: 'done',
      finishedAt: new Date().toISOString(),
      error: null,
      found: { watched: entries.filter((e) => e.watched).length, inProgress: entries.filter((e) => !e.watched).length },
      applied: res.applied,
      keptNewer: res.keptNewer,
      waiting: left.length,
    });
    if (res.applied) this.ctx.events.broadcast({ type: 'continue-changed' });
    return res;
  }

  private savePending(userId: number, left: HistoryEntry[]): void {
    if (left.length) this.ctx.settings.setValue(pendingKey(userId), left.slice(0, 50_000));
    else this.ctx.db.$client.prepare('DELETE FROM settings WHERE key = ?').run(pendingKey(userId));
  }

  /** After matching: apply waiting history (soon, coalescing a burst of matches). */
  schedulePending(): void {
    if (this.pendingTimer) return;
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      if (!this.ctx.db.$client.open) return; // shut down meanwhile
      const rows = this.ctx.db.$client.prepare(`SELECT key FROM settings WHERE key LIKE '${PENDING_PREFIX}%'`).all() as { key: string }[];
      for (const r of rows) {
        const userId = Number(r.key.slice(PENDING_PREFIX.length));
        if (Number.isInteger(userId)) this.applyPending(userId);
      }
    }, 3000);
    this.pendingTimer.unref?.();
  }

  /** Apply the waiting entries that match now; keep the rest. Returns how many were applied. */
  applyPending(userId: number): number {
    const pending = this.ctx.settings.getValue<HistoryEntry[]>(pendingKey(userId));
    if (!pending?.length) return 0;
    const left: HistoryEntry[] = [];
    const res = importWatchHistory(this.ctx, userId, pending, false, left);
    this.savePending(userId, left);
    const st = this.status();
    this.setStatus({ applied: st.applied + res.applied, keptNewer: st.keptNewer + res.keptNewer, waiting: left.length });
    if (res.applied) this.ctx.events.broadcast({ type: 'continue-changed' });
    return res.applied;
  }
}
