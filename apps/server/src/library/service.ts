import fs from 'node:fs';
import path from 'node:path';
import { subtitlePickSchema, type ScanStatus } from '@opex/shared';
import { watch, type FSWatcher } from 'chokidar';
import { and, eq, inArray, isNotNull, isNull, lt, ne, or } from 'drizzle-orm';
import type { Ctx } from '../context';
import { items, libraries, mediaFiles, mediaStreams } from '../db/schema';
import { artworkJob } from '../metadata/artwork';
import { fetchPeopleDetails, LOW_CONFIDENCE, matchItem, type MatchMode } from '../metadata/matcher';
import { fetchSubtitle, filesMissing, hasSubtitle, languagesSetting, osCredentials } from '../metadata/opensubtitles';
import { extractKeyframes } from '../playback/keyframes';
import { getTmdb, TmdbError } from '../metadata/tmdb';
import type { JobContext } from '../services/jobs';
import { isSubtitleFile, isVideoFile } from './parser';
import { isInsideRoots, isWithin } from './paths';
import { probeFile } from './probe';
import { scanLibrary } from './scanner';
import { detectSeasonIntros, seasonsNeedingIntro } from './intro';
import { queueSubtitleCheck } from '../services/subtitleCheck';
import { queueFileCheck } from '../services/fileCheck';
import { generateTrickplay } from './trickplay';
import { detectCredits, filesNeedingCredits } from './credits';

interface Tracker {
  probe: Set<number>;
  match: Set<number>;
  probeTotal: number;
  matchTotal: number;
}

const iso = () => new Date().toISOString();

/**
 * Library orchestration: job registration (scan/probe/match/artwork/trickplay),
 * filesystem watcher, nightly scheduler, scan status (+ SSE `scan` events).
 */
export class LibraryService {
  private status = new Map<number, ScanStatus>();
  private trackers = new Map<number, Tracker>();
  private watcher: FSWatcher | null = null;
  private debounceTimers = new Map<number, NodeJS.Timeout>();
  private nightlyTimer: NodeJS.Timeout | null = null;
  private running = new Set<number>();
  private rescan = new Map<number, 'full' | 'incremental'>();
  /** Libraries whose next scan removes missing files now (see scanLibrary's forgetMissing). */
  private forgetMissing = new Set<number>();
  private lastBroadcast = new Map<number, number>();
  private started = false;
  /** Watcher debounce (ms) before an incremental scan of the affected library. */
  debounceMs = 4000;

  constructor(private readonly ctx: Ctx) {}

  registerJobs(): void {
    const { jobs } = this.ctx;
    // Thumbnails, intros and credits read whole files: how many at once is a setting.
    const heavy = () => this.ctx.settings.get().backgroundJobs;
    jobs.register('scan', (p, jc) => this.runScan(p, jc), { concurrency: 1, maxAttempts: 1 });
    jobs.register('probe', (p, jc) => this.runProbe(p, jc), { concurrency: 2, maxAttempts: 2 });
    jobs.register('match', (p, jc) => this.runMatch(p, jc), { concurrency: 2, maxAttempts: 3 });
    jobs.register('artwork', (p, jc) => artworkJob(this.ctx, p, jc.signal, jc.progress), { concurrency: 4, maxAttempts: 3 });
    jobs.register('trickplay', (p, jc) => this.runTrickplay(p, jc), { concurrency: heavy, maxAttempts: 1 });
    jobs.register('intro', (p, jc) => this.runIntro(p, jc), { concurrency: heavy, maxAttempts: 1 });
    jobs.register('credits', (p, jc) => this.runCredits(p, jc), { concurrency: heavy, maxAttempts: 1 });
    jobs.register('subtitles', (p, jc) => this.runSubtitles(p, jc), { concurrency: 1, maxAttempts: 3 });
    jobs.register('collections', (_p, jc) => this.runCollections(jc), { concurrency: 1, maxAttempts: 1 });
  }

  start(): void {
    this.started = true;
    this.refreshWatchers();
    this.scheduleNightly();
    this.queuePendingProbes();
    if (this.ctx.settings.get().introDetection) this.queueIntroBacklog();
    this.queueCreditsBacklog();
    queueSubtitleCheck(this.ctx, 120_000);
    queueFileCheck(this.ctx, 10 * 60_000);
    this.ctx.jobs.enqueue('collections', {}, { dedupeKey: 'collections', priority: -7, delayMs: 60_000 });
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.nightlyTimer) clearTimeout(this.nightlyTimer);
    this.nightlyTimer = null;
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
    await this.closeWatcher();
  }

  // ── Scans ──────────────────────────────────────────────────────────────

  /** Queue a scan. Returns the library's status. `forgetMissing`: remove files that are gone now. */
  scan(libraryId: number, mode: 'full' | 'incremental', opts: { forgetMissing?: boolean } = {}): ScanStatus {
    const lib = this.ctx.db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, libraryId)).get();
    if (!lib) throw new Error(`library ${libraryId} not found`);
    if (opts.forgetMissing) this.forgetMissing.add(libraryId);
    if (this.running.has(libraryId)) {
      // A scan is in flight: run another one when it finishes (full wins).
      if (this.rescan.get(libraryId) !== 'full') this.rescan.set(libraryId, mode);
      return this.statusFor(libraryId);
    }
    this.ctx.jobs.enqueue('scan', { libraryId, mode }, { dedupeKey: `scan:${libraryId}:${mode}`, priority: 10 });
    const cur = this.status.get(libraryId);
    if (!cur || cur.state === 'idle' || cur.state === 'error') {
      this.setStatus(libraryId, { state: 'queued', mode, progress: null, filesSeen: 0, filesTotal: null, message: null, startedAt: null });
    }
    return this.statusFor(libraryId);
  }

  scanAll(mode: 'full' | 'incremental', opts: { forgetMissing?: boolean } = {}): void {
    for (const l of this.ctx.db.select({ id: libraries.id }).from(libraries).all()) this.scan(l.id, mode, opts);
  }

  statusFor(libraryId: number): ScanStatus {
    return (
      this.status.get(libraryId) ?? {
        libraryId,
        state: 'idle',
        mode: 'incremental',
        progress: null,
        filesSeen: 0,
        filesTotal: null,
        message: null,
        startedAt: null,
      }
    );
  }

  scanStatus(): ScanStatus[] {
    return this.ctx.db
      .select({ id: libraries.id })
      .from(libraries)
      .all()
      .map((l) => this.statusFor(l.id));
  }

  /** Called when a library is deleted. */
  forget(libraryId: number): void {
    this.status.delete(libraryId);
    this.trackers.delete(libraryId);
    this.refreshWatchers();
  }

  private setStatus(libraryId: number, patch: Partial<ScanStatus>, force = true): void {
    const next: ScanStatus = { ...this.statusFor(libraryId), ...patch, libraryId };
    const prev = this.status.get(libraryId);
    this.status.set(libraryId, next);
    const now = Date.now();
    const stateChanged = !prev || prev.state !== next.state;
    if (force || stateChanged || now - (this.lastBroadcast.get(libraryId) ?? 0) > 500) {
      this.lastBroadcast.set(libraryId, now);
      this.ctx.events.broadcast({ type: 'scan', status: next });
    }
  }

  private tracker(libraryId: number): Tracker {
    let t = this.trackers.get(libraryId);
    if (!t) {
      t = { probe: new Set(), match: new Set(), probeTotal: 0, matchTotal: 0 };
      this.trackers.set(libraryId, t);
    }
    return t;
  }

  /** After the walk: report probing → matching → idle as queued work drains. */
  private refreshPhase(libraryId: number): void {
    const st = this.status.get(libraryId);
    if (!st || st.state === 'scanning' || st.state === 'queued' || st.state === 'error') return;
    const t = this.tracker(libraryId);
    if (t.probe.size > 0) {
      const done = t.probeTotal - t.probe.size;
      this.setStatus(
        libraryId,
        { state: 'probing', progress: t.probeTotal ? done / t.probeTotal : null, filesSeen: done, filesTotal: t.probeTotal, message: `Analysing ${done}/${t.probeTotal} files` },
        false,
      );
    } else if (t.match.size > 0) {
      const done = t.matchTotal - t.match.size;
      this.setStatus(
        libraryId,
        { state: 'matching', progress: t.matchTotal ? done / t.matchTotal : null, filesSeen: done, filesTotal: t.matchTotal, message: `Matching ${done}/${t.matchTotal} titles` },
        false,
      );
    } else if (st.state !== 'idle') {
      t.probeTotal = 0;
      t.matchTotal = 0;
      this.setStatus(libraryId, { state: 'idle', progress: 1, message: 'Up to date' });
      this.ctx.events.broadcast({ type: 'library-changed', libraryId });
    }
  }

  private async runScan(payload: Record<string, unknown>, jc: JobContext): Promise<void> {
    const libraryId = Number(payload.libraryId);
    const mode = payload.mode === 'full' ? 'full' : 'incremental';
    const lib = this.ctx.db.select().from(libraries).where(eq(libraries.id, libraryId)).get();
    if (!lib) return;
    this.running.add(libraryId);
    const startedAt = iso();
    this.setStatus(libraryId, { state: 'scanning', mode, progress: null, filesSeen: 0, filesTotal: null, message: 'Listing files', startedAt });
    try {
      const report = await scanLibrary(this.ctx, libraryId, mode, {
        signal: jc.signal,
        forgetMissing: this.forgetMissing.delete(libraryId),
        onProgress: (p) => {
          jc.progress(p.total ? p.seen / p.total : 0);
          this.setStatus(libraryId, { state: 'scanning', filesSeen: p.seen, filesTotal: p.total, progress: p.total ? p.seen / p.total : null, message: p.message }, false);
        },
      });
      jc.log.info(
        { libraryId, mode, total: report.filesTotal, added: report.added, changed: report.changed, missing: report.missing, pruned: report.pruned, skipped: report.skipped },
        'scan finished',
      );
      // Names that couldn't be read: listed in Needs attention until the next scan.
      this.ctx.settings.setValue(`scan_unparsed_${libraryId}`, report.unparsed);
      const t = this.tracker(libraryId);
      for (const fileId of report.probeFileIds) {
        if (!t.probe.has(fileId)) t.probeTotal++;
        t.probe.add(fileId);
        this.ctx.jobs.enqueue('probe', { fileId, libraryId }, { dedupeKey: `probe:${fileId}`, priority: 5 });
      }
      for (const itemId of report.matchItemIds) {
        if (!t.match.has(itemId)) t.matchTotal++;
        t.match.add(itemId);
        this.ctx.jobs.enqueue('match', { itemId, libraryId, mode: 'auto' }, { dedupeKey: `match:${itemId}`, priority: 2 });
      }
      this.setStatus(libraryId, { state: 'probing', progress: null, message: null });
      this.refreshPhase(libraryId);
      this.ctx.events.broadcast({ type: 'library-changed', libraryId });
    } catch (err) {
      this.setStatus(libraryId, { state: 'error', message: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      this.running.delete(libraryId);
      const again = this.rescan.get(libraryId);
      if (again) {
        this.rescan.delete(libraryId);
        setImmediate(() => this.scan(libraryId, again));
      }
    }
  }

  /**
   * Files waiting to be read that no scan will hand over: marked to be read again by an upgrade
   * (a new thing to read from every file), or left half-way by a crash. Until they are read they
   * can't be played, so they don't wait for the nightly scan.
   */
  queuePendingProbes(): number {
    const pending = this.ctx.db
      .select({ id: mediaFiles.id, libraryId: mediaFiles.libraryId })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.probeState, 'pending'), isNull(mediaFiles.missingSince)))
      .all();
    for (const f of pending) this.ctx.jobs.enqueue('probe', { fileId: f.id, libraryId: f.libraryId }, { dedupeKey: `probe:${f.id}`, priority: 5 });
    return pending.length;
  }

  /** Read a file again (Needs attention's Try again). False if there's no such file. */
  /** Every present file whose probe failed goes back in the probe queue. */
  reprobeFailed(): number {
    const failed = this.ctx.db
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.probeState, 'failed'), isNull(mediaFiles.missingSince)))
      .all();
    for (const f of failed) this.reprobe(f.id, true);
    return failed.length;
  }

  /** Read a file again. `track`: count it in its library's progress, so the library shows busy until it's done. */
  reprobe(fileId: number, track = false): boolean {
    const file = this.ctx.db.select({ id: mediaFiles.id, libraryId: mediaFiles.libraryId }).from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
    if (!file) return false;
    if (track) {
      const t = this.tracker(file.libraryId);
      if (!t.probe.has(fileId)) t.probeTotal++;
      t.probe.add(fileId);
    }
    this.ctx.db.update(mediaFiles).set({ probeState: 'pending', probeError: null }).where(eq(mediaFiles.id, fileId)).run();
    this.ctx.jobs.enqueue('probe', { fileId, libraryId: file.libraryId }, { dedupeKey: `probe:${fileId}`, priority: 8 });
    return true;
  }

  private async runProbe(payload: Record<string, unknown>, jc: JobContext): Promise<void> {
    const fileId = Number(payload.fileId);
    const file = this.ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
    try {
      if (!file) return;
      const lib = this.ctx.db.select().from(libraries).where(eq(libraries.id, file.libraryId)).get();
      if (!lib || !isInsideRoots(lib.paths, file.path)) {
        this.ctx.db.update(mediaFiles).set({ probeState: 'failed', probeError: 'file is outside the library folders' }).where(eq(mediaFiles.id, fileId)).run();
        return;
      }
      if (!fs.existsSync(file.path)) return;
      // Still downloading and its end (where an index can sit) isn't in yet: read it later.
      if (this.ctx.downloads?.probeShouldWait(file.path)) {
        jc.deferUntil(new Date(Date.now() + 30_000), 'waiting for the end of the file to download');
        return;
      }
      try {
        const res = await probeFile(this.ctx.config.ffprobePath, file.path, { timeoutMs: 120_000, signal: jc.signal });
        let keyframes: number[] | null = null;
        if (res.streams.some((s) => s.type === 'video')) {
          keyframes = await extractKeyframes(file.path, res.durationS, this.ctx.config.ffprobePath, jc.signal).catch((err: unknown) => {
            jc.log.debug({ err: (err as Error).message, fileId }, 'keyframe extraction failed');
            return null;
          });
        }
        this.ctx.db.$client.transaction(() => {
          this.ctx.db
            .update(mediaFiles)
            .set({
              container: res.container,
              duration: res.durationS,
              bitrate: res.bitrate,
              chapters: res.chapters,
              keyframes,
              probeState: 'done',
              probeError: null,
            })
            .where(eq(mediaFiles.id, fileId))
            .run();
          this.ctx.db.delete(mediaStreams).where(and(eq(mediaStreams.fileId, fileId), ne(mediaStreams.idx, -1))).run();
          for (const s of res.streams) this.ctx.db.insert(mediaStreams).values({ ...s, fileId }).run();
        })();
        // A file read again unchanged (same length, an upgrade's re-read) keeps its thumbnails.
        const sameFile = !!file.trickplay && file.duration != null && Math.abs(file.duration - res.durationS) < 0.5;
        if (this.ctx.settings.get().trickplay && !sameFile && res.streams.some((s) => s.type === 'video') && res.durationS > 0) {
          this.ctx.jobs.enqueue('trickplay', { fileId }, { dedupeKey: `trickplay:${fileId}`, priority: -10 });
        }
        this.queueIntroFor(file.itemId);
        if (this.ctx.settings.get().subtitleAutoDownload && osCredentials(this.ctx).apiKey) this.queueSubtitlesFor(fileId);
      } catch (err) {
        if (jc.signal.aborted) throw err;
        const message = err instanceof Error ? err.message : String(err);
        jc.log.warn({ fileId, path: file.path, err: message }, 'probe failed');
        this.ctx.db.update(mediaFiles).set({ probeState: 'failed', probeError: message.slice(0, 1000) }).where(eq(mediaFiles.id, fileId)).run();
      }
      if (file.itemId) this.ctx.events.broadcast({ type: 'item-changed', itemId: file.itemId });
    } finally {
      const libraryId = file?.libraryId ?? Number(payload.libraryId);
      if (libraryId) {
        this.tracker(libraryId).probe.delete(fileId);
        this.refreshPhase(libraryId);
      }
    }
  }

  private async runMatch(payload: Record<string, unknown>, jc: JobContext): Promise<void> {
    if (Array.isArray(payload.personIds)) {
      await fetchPeopleDetails(this.ctx, payload.personIds.filter((x): x is number => typeof x === 'number'), jc.signal);
      return;
    }
    const itemId = Number(payload.itemId);
    const libraryId = Number(payload.libraryId) || undefined;
    try {
      const mode = (['auto', 'refresh', 'manual', 'reidentify'].includes(String(payload.mode)) ? payload.mode : 'auto') as MatchMode;
      await matchItem(this.ctx, itemId, { mode, signal: jc.signal });
      // Imported history waiting for this title can land now.
      this.ctx.plex?.schedulePending();
      this.ctx.imports?.schedulePending();
    } finally {
      if (libraryId) {
        this.tracker(libraryId).match.delete(itemId);
        this.refreshPhase(libraryId);
      }
    }
  }

  /** Files still downloading: thumbnails, intros and credits wait until they're whole. */
  private deferWhileDownloading(jc: JobContext, fileIds: number[]): boolean {
    if (!this.ctx.downloads || !fileIds.length) return false;
    const files = this.ctx.db.select({ path: mediaFiles.path }).from(mediaFiles).where(inArray(mediaFiles.id, fileIds)).all();
    if (!files.some((f) => this.ctx.downloads.isPartial(f.path))) return false;
    jc.deferUntil(new Date(Date.now() + 10 * 60_000), 'still downloading');
    return true;
  }

  private async runTrickplay(payload: Record<string, unknown>, jc: JobContext): Promise<void> {
    if (!this.ctx.settings.get().trickplay) return;
    const fileId = Number(payload.fileId);
    if (this.deferWhileDownloading(jc, [fileId])) return;
    const info = await generateTrickplay(this.ctx, fileId, jc.signal);
    // Credits (films) and black bars are found from the new thumbnails.
    if (info && filesNeedingCredits(this.ctx, fileId).length) this.ctx.jobs.enqueue('credits', { fileId }, { dedupeKey: `credits:${fileId}`, priority: -9 });
  }

  /** Queue every film file with thumbnails that was never checked for credits. */
  queueCreditsBacklog(): number {
    const ids = filesNeedingCredits(this.ctx);
    for (const id of ids) this.ctx.jobs.enqueue('credits', { fileId: id }, { dedupeKey: `credits:${id}`, priority: -9 });
    return ids.length;
  }

  private async runCredits(payload: Record<string, unknown>, jc: JobContext): Promise<void> {
    if (this.deferWhileDownloading(jc, [Number(payload.fileId)])) return;
    const found = await detectCredits(this.ctx, Number(payload.fileId));
    if (found) jc.log.info({ fileId: payload.fileId, start: found.start, scenes: found.scenes.length }, 'credits detected');
  }

  /** Queue a metadata refresh for an item (or match when unmatched). */
  refreshItem(itemId: number, mode: MatchMode = 'refresh'): number | null {
    const item = this.ctx.db.select({ libraryId: items.libraryId }).from(items).where(eq(items.id, itemId)).get();
    return this.ctx.jobs.enqueue('match', { itemId, libraryId: item?.libraryId, mode }, { dedupeKey: `match:${itemId}`, priority: 3 });
  }

  /** Queue metadata refreshes for every top-level item in a library. */
  refreshLibrary(libraryId: number): number {
    const rows = this.ctx.db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.libraryId, libraryId), inArray(items.kind, ['movie', 'show'])))
      .all();
    for (const r of rows) this.refreshItem(r.id, 'refresh');
    return rows.length;
  }

  /** Match everything still pending/unmatched (e.g. after a TMDB key was added). */
  matchPending(): number {
    const rows = this.ctx.db
      .select({ id: items.id, libraryId: items.libraryId })
      .from(items)
      .where(and(inArray(items.kind, ['movie', 'show']), inArray(items.matchState, ['pending', 'unmatched'])))
      .all();
    for (const r of rows) {
      this.ctx.jobs.enqueue('match', { itemId: r.id, libraryId: r.libraryId, mode: 'auto' }, { dedupeKey: `match:${r.id}`, priority: 2 });
    }
    return rows.length;
  }

  /**
   * Search TMDB again for unmatched and low-confidence items (not locked ones). A matched
   * item only switches when the new search finds a clearly better match.
   */
  retryMatching(): number {
    const rows = this.ctx.db
      .select({ id: items.id, libraryId: items.libraryId })
      .from(items)
      .where(
        and(
          inArray(items.kind, ['movie', 'show']),
          or(inArray(items.matchState, ['pending', 'unmatched']), and(eq(items.matchState, 'matched'), lt(items.matchConfidence, LOW_CONFIDENCE))),
        ),
      )
      .all();
    // Matched shows with episodes still unmatched (TMDB lacked them then, or an older version placed
    // them wrong): refreshed in full, which fetches every season again and re-places renumbered episodes.
    const shows = this.ctx.db.$client
      .prepare(
        `SELECT DISTINCT s.id, s.library_id AS libraryId FROM items s JOIN items e ON e.show_id = s.id
          WHERE s.kind = 'show' AND s.match_state IN ('matched', 'locked') AND s.tmdb_id IS NOT NULL
            AND e.kind = 'episode' AND e.match_state = 'unmatched'`,
      )
      .all() as { id: number; libraryId: number }[];
    const queue = [...rows.map((r) => ({ ...r, mode: 'reidentify' as const })), ...shows.filter((s) => !rows.some((r) => r.id === s.id)).map((s) => ({ ...s, mode: 'refresh' as const }))];
    for (const r of queue) {
      // Counted in the library's progress, so Needs attention's Retry waits for these too.
      const t = this.tracker(r.libraryId);
      if (!t.match.has(r.id)) t.matchTotal++;
      t.match.add(r.id);
      this.ctx.jobs.enqueue('match', { itemId: r.id, libraryId: r.libraryId, mode: r.mode }, { dedupeKey: `match:${r.id}`, priority: 2 });
    }
    return queue.length;
  }

  /** Re-read settings: watcher on/off, nightly time, trickplay backlog. */
  onSettingsChanged(): void {
    if (!this.started) return;
    this.refreshWatchers();
    this.scheduleNightly();
    if (this.ctx.settings.get().trickplay) this.queueMissingTrickplay();
    if (this.ctx.settings.get().introDetection) this.queueIntroBacklog();
    queueSubtitleCheck(this.ctx);
    queueFileCheck(this.ctx);
  }

  // ── Subtitles (OpenSubtitles) ──────────────────────────────────────────

  private queueSubtitlesFor(fileId: number): void {
    for (const lang of languagesSetting(this.ctx)) {
      if (!hasSubtitle(this.ctx, fileId, lang)) this.ctx.jobs.enqueue('subtitles', { fileId, language: lang }, { dedupeKey: `subs:${fileId}:${lang}`, priority: -6 });
    }
  }

  /** Queue downloads for every file without a subtitle in the configured languages. */
  queueMissingSubtitles(opts: { libraryId?: number; retryNone?: boolean } = {}): number {
    let n = 0;
    for (const lang of languagesSetting(this.ctx)) {
      for (const fileId of filesMissing(this.ctx, lang, opts)) {
        if (this.ctx.jobs.enqueue('subtitles', { fileId, language: lang }, { dedupeKey: `subs:${fileId}:${lang}`, priority: -6 }) !== null) n++;
      }
    }
    return n;
  }

  private async runSubtitles(payload: Record<string, unknown>, jc: JobContext): Promise<void> {
    const fileId = Number(payload.fileId);
    const language = String(payload.language ?? 'en');
    // A result the admin picked (Find missing subtitles), else the best match.
    const pick = subtitlePickSchema.safeParse(payload.pick);
    const r = await fetchSubtitle(this.ctx, fileId, language, pick.success ? { pick: pick.data } : {});
    if (r.state === 'deferred') jc.deferUntil(r.until, `OpenSubtitles download limit reached; continuing at ${r.until.toISOString()}`);
    else if (r.state === 'found') queueSubtitleCheck(this.ctx, 60_000);
  }

  // ── Collections ────────────────────────────────────────────────────────

  /** Films matched before collections were kept: look theirs up (a batch at a time). */
  private async runCollections(jc: JobContext): Promise<void> {
    const tmdb = getTmdb(this.ctx);
    if (!tmdb.hasKey()) return;
    const BATCH = 100;
    const rows = this.ctx.db
      .select({ id: items.id, tmdbId: items.tmdbId })
      .from(items)
      .where(and(eq(items.kind, 'movie'), isNotNull(items.tmdbId), isNull(items.collectionId)))
      .limit(BATCH)
      .all();
    for (let i = 0; i < rows.length; i++) {
      if (jc.signal.aborted) return;
      const r = rows[i]!;
      try {
        const m = await tmdb.get<{ belongs_to_collection?: { id: number; name: string } | null }>(`/movie/${r.tmdbId}`, {}, { signal: jc.signal });
        this.ctx.db
          .update(items)
          .set({ collectionId: m.belongs_to_collection?.id ?? 0, collectionName: m.belongs_to_collection?.name ?? null })
          .where(eq(items.id, r.id))
          .run();
      } catch (err) {
        if (err instanceof TmdbError && err.status === 404) this.ctx.db.update(items).set({ collectionId: 0 }).where(eq(items.id, r.id)).run();
        else throw err;
      }
      jc.progress((i + 1) / rows.length);
    }
    if (rows.length === BATCH) jc.deferUntil(new Date(Date.now() + 1000), 'More films to look up');
  }

  // ── Intros ─────────────────────────────────────────────────────────────

  /** After an episode file is probed: check the season for intros once its other files caught up. */
  private queueIntroFor(itemId: number | null): void {
    if (!itemId || !this.ctx.settings.get().introDetection) return;
    const ep = this.ctx.db.select({ kind: items.kind, parentId: items.parentId }).from(items).where(eq(items.id, itemId)).get();
    if (ep?.kind !== 'episode' || !ep.parentId) return;
    this.ctx.jobs.enqueue('intro', { seasonId: ep.parentId }, { dedupeKey: `intro:${ep.parentId}`, priority: -8, delayMs: 60_000 });
  }

  /** Queue every season with episode files still to be read for intros (new, or not settled before 1.0.7). */
  queueIntroBacklog(): number {
    const seasons = seasonsNeedingIntro(this.ctx);
    for (const id of seasons) this.ctx.jobs.enqueue('intro', { seasonId: id }, { dedupeKey: `intro:${id}`, priority: -8 });
    return seasons.length;
  }

  private async runIntro(payload: Record<string, unknown>, jc: JobContext): Promise<void> {
    if (!this.ctx.settings.get().introDetection) return;
    const seasonFiles = this.ctx.db
      .select({ id: mediaFiles.id })
      .from(mediaFiles)
      .innerJoin(items, eq(items.id, mediaFiles.itemId))
      .where(eq(items.parentId, Number(payload.seasonId)))
      .all();
    if (this.deferWhileDownloading(jc, seasonFiles.map((f) => f.id))) return;
    const found = await detectSeasonIntros(this.ctx, Number(payload.seasonId), jc.signal, (p) => jc.progress(p), { all: payload.all === true });
    if (found) jc.log.info({ seasonId: payload.seasonId, found }, 'intros detected');
  }

  private queueMissingTrickplay(): void {
    const rows = this.ctx.db
      .select({ id: mediaFiles.id, trickplay: mediaFiles.trickplay })
      .from(mediaFiles)
      .where(and(eq(mediaFiles.probeState, 'done'), isNotNull(mediaFiles.duration)))
      .all();
    for (const r of rows) {
      if (!r.trickplay) this.ctx.jobs.enqueue('trickplay', { fileId: r.id }, { dedupeKey: `trickplay:${r.id}`, priority: -10 });
    }
  }

  // ── Watcher ────────────────────────────────────────────────────────────

  private async closeWatcher(): Promise<void> {
    const w = this.watcher;
    this.watcher = null;
    if (w) await w.close().catch(() => undefined);
  }

  /** (Re)create the chokidar watcher over every library path. */
  refreshWatchers(): void {
    if (!this.started) return;
    void this.closeWatcher().then(() => {
      if (!this.started || !this.ctx.settings.get().watchFilesystem) return;
      const libs = this.ctx.db.select().from(libraries).all();
      const paths = [...new Set(libs.flatMap((l) => l.paths))].filter((p) => fs.existsSync(p));
      if (!paths.length) return;
      const polling = this.ctx.config.watcherPolling;
      const w = watch(paths, {
        ignoreInitial: true,
        persistent: true,
        usePolling: polling,
        interval: polling ? 5000 : 100,
        binaryInterval: polling ? 10_000 : 300,
        depth: 12,
        awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 500 },
        ignored: (p: string) => /(^|[\\/])(\.|@eaDir|\$RECYCLE\.BIN|System Volume Information)/i.test(path.basename(p)),
      });
      w.on('all', (event: string, p: string) => {
        if ((event === 'add' || event === 'change' || event === 'unlink') && !isVideoFile(p) && !isSubtitleFile(p)) return;
        const lib = libs.find((l) => l.paths.some((root) => isWithin(root, p)));
        if (lib) this.debounceScan(lib.id);
      });
      w.on('error', (err: unknown) => this.ctx.log.warn({ err: (err as Error).message }, 'library watcher error'));
      this.watcher = w;
      this.ctx.log.info({ paths: paths.length, polling }, 'library watcher started');
    });
  }

  private debounceScan(libraryId: number): void {
    const prev = this.debounceTimers.get(libraryId);
    if (prev) clearTimeout(prev);
    this.debounceTimers.set(
      libraryId,
      setTimeout(() => {
        this.debounceTimers.delete(libraryId);
        try {
          this.scan(libraryId, 'incremental');
        } catch (err) {
          this.ctx.log.warn({ err: (err as Error).message, libraryId }, 'watcher scan failed');
        }
      }, this.debounceMs),
    );
  }

  // ── Nightly scan ───────────────────────────────────────────────────────

  /** Milliseconds until the next HH:MM (local time). */
  static msUntil(hhmm: string, now = new Date()): number {
    const [h, m] = hhmm.split(':').map(Number);
    const next = new Date(now);
    next.setHours(h ?? 3, m ?? 0, 0, 0);
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
    return next.getTime() - now.getTime();
  }

  private scheduleNightly(): void {
    if (this.nightlyTimer) clearTimeout(this.nightlyTimer);
    if (!this.started) return;
    const ms = LibraryService.msUntil(this.ctx.settings.get().scanTime);
    this.nightlyTimer = setTimeout(() => {
      this.nightlyTimer = null;
      this.ctx.log.info('nightly library scan');
      try {
        this.scanAll('incremental');
        this.ctx.jobs.prune();
        // New subtitle files from the scan get checked once it has settled.
        queueSubtitleCheck(this.ctx, 30 * 60_000);
        queueFileCheck(this.ctx, 60 * 60_000);
      } catch (err) {
        this.ctx.log.warn({ err: (err as Error).message }, 'nightly scan failed');
      }
      this.scheduleNightly();
    }, ms);
    this.nightlyTimer.unref?.();
  }
}
