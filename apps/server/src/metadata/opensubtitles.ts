/**
 * OpenSubtitles.com REST API (v1): search by TMDB id (films) or show TMDB id + season +
 * episode, pick the most downloaded match (then the best rated), download it in the chosen
 * format, and register it as an external subtitle stream of the file.
 *
 * Needs an API key (opensubtitles.com/consumers). Signing in with an account raises the
 * daily download quota (anonymous: ~5/day per IP, free account: 20/day). When the quota
 * runs out, download jobs wait for the reset time instead of failing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeLang, toBcp47, type SubtitleMatch, type SubtitlePick } from '@opex/shared';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Ctx } from '../context';
import { isWithin } from '../library/paths';
import { items, mediaFiles, mediaStreams, subtitleSearches, type Item } from '../db/schema';
import { setTiming, speedForFps, videoFps } from '../services/subtitleTiming';

const KEY_API = 'os_api_key';
const KEY_USER = 'os_username';
const KEY_PASS = 'os_password';

export class OpenSubtitlesError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** When the download quota resets (406 / remaining 0). */
    readonly resetAt: Date | null = null,
  ) {
    super(message);
  }
}

export interface OsCredentials {
  apiKey: string | null;
  username: string | null;
  password: string | null;
}

export function osCredentials(ctx: Ctx): OsCredentials {
  return {
    apiKey: ctx.settings.getValue<string>(KEY_API) || null,
    username: ctx.settings.getValue<string>(KEY_USER) || null,
    password: ctx.settings.getValue<string>(KEY_PASS) || null,
  };
}

export function setOsCredentials(ctx: Ctx, patch: Partial<Record<'apiKey' | 'username' | 'password', string>>): void {
  if (patch.apiKey !== undefined) ctx.settings.setValue(KEY_API, patch.apiKey.trim());
  if (patch.username !== undefined) ctx.settings.setValue(KEY_USER, patch.username.trim());
  if (patch.password !== undefined) ctx.settings.setValue(KEY_PASS, patch.password);
  client = null;
}

export interface OsSubtitle {
  id: string;
  fileId: number;
  language: string;
  downloads: number;
  rating: number;
  hearingImpaired: boolean;
  machineTranslated: boolean;
  hashMatch: boolean;
  release: string;
  /** The frame rate it was timed for (0 or missing: unknown). */
  fps?: number | null;
}

interface OsSearchResponse {
  data?: {
    id: string;
    attributes: {
      language?: string;
      download_count?: number;
      ratings?: number;
      hearing_impaired?: boolean;
      ai_translated?: boolean;
      machine_translated?: boolean;
      moviehash_match?: boolean;
      release?: string;
      fps?: number;
      files?: { file_id: number; file_name?: string }[];
    };
  }[];
}

/**
 * Best first: human translations before machine/AI ones, then most downloaded, then best
 * rated, then an exact file-hash match.
 */
export function rankSubtitles(list: OsSubtitle[]): OsSubtitle[] {
  return [...list].sort(
    (a, b) =>
      Number(a.machineTranslated) - Number(b.machineTranslated) ||
      b.downloads - a.downloads ||
      b.rating - a.rating ||
      Number(b.hashMatch) - Number(a.hashMatch),
  );
}

/** OpenSubtitles wants lower-case parameters in alphabetical order (else it redirects). */
export function searchQuery(params: Record<string, string | number | undefined>): string {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${encodeURIComponent(k.toLowerCase())}=${encodeURIComponent(String(params[k]).toLowerCase())}`)
    .join('&');
}

class Client {
  private token: string | null = null;
  private base: string;

  constructor(
    private readonly ctx: Ctx,
    private readonly creds: OsCredentials,
  ) {
    this.base = ctx.config.openSubtitlesApiBase;
  }

  private headers(auth: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'Api-Key': this.creds.apiKey ?? '',
      'User-Agent': `opex v${this.ctx.config.version}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (auth && this.token) h.Authorization = `Bearer ${this.token}`;
    return h;
  }

  private async request<T>(method: string, url: string, body?: unknown, auth = false): Promise<T> {
    const res = await fetch(url, { method, headers: this.headers(auth), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const msg = String(json.message ?? json.errors ?? (text.slice(0, 200) || res.statusText));
      const reset = typeof json.reset_time_utc === 'string' ? new Date(json.reset_time_utc) : null;
      throw new OpenSubtitlesError(`OpenSubtitles ${res.status}: ${msg}`, res.status, reset && !Number.isNaN(reset.getTime()) ? reset : null);
    }
    return json as T;
  }

  async login(): Promise<{ remaining: number | null }> {
    if (!this.creds.username || !this.creds.password) return { remaining: null };
    const r = await this.request<{ token?: string; base_url?: string; user?: { remaining_downloads?: number } }>('POST', `${this.base}/login`, {
      username: this.creds.username,
      password: this.creds.password,
    });
    this.token = r.token ?? null;
    // VIP accounts get their own host.
    if (r.base_url && /(^|\.)opensubtitles\.com$/.test(r.base_url) && /(^|\.)opensubtitles\.com$/.test(new URL(this.base).hostname)) {
      this.base = `https://${r.base_url}/api/v1`;
    }
    return { remaining: r.user?.remaining_downloads ?? null };
  }

  private async ensureLogin(): Promise<void> {
    if (!this.token && this.creds.username && this.creds.password) await this.login();
  }

  async search(params: Record<string, string | number | undefined>): Promise<OsSubtitle[]> {
    let r: OsSearchResponse | null = null;
    for (let attempt = 1; !r; attempt++) {
      await paceSearch();
      try {
        r = await this.request<OsSearchResponse>('GET', `${this.base}/subtitles?${searchQuery(params)}`);
      } catch (err) {
        // Too many requests: back off and try again (searching many files in a row).
        if (!(err instanceof OpenSubtitlesError && err.status === 429) || attempt >= 4) throw err;
        await new Promise((res) => setTimeout(res, 1500 * attempt));
      }
    }
    return (r.data ?? []).flatMap((d) => {
      const a = d.attributes;
      const file = a.files?.[0];
      // The id ends up in a file name: keep only ids that are safe there.
      const id = String(d.id ?? '');
      if (!file || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) return [];
      return [
        {
          id,
          fileId: file.file_id,
          language: a.language ?? '',
          downloads: a.download_count ?? 0,
          rating: a.ratings ?? 0,
          hearingImpaired: !!a.hearing_impaired,
          machineTranslated: !!(a.ai_translated || a.machine_translated),
          hashMatch: !!a.moviehash_match,
          release: a.release ?? '',
          fps: a.fps && a.fps > 0 ? a.fps : null,
        },
      ];
    });
  }

  /** Download a subtitle file's text. Throws OpenSubtitlesError(406, resetAt) when the quota is used up. */
  async download(fileId: number, format: string): Promise<{ text: string; remaining: number | null; resetAt: Date | null }> {
    await this.ensureLogin();
    const r = await this.request<{ link?: string; remaining?: number; reset_time_utc?: string }>('POST', `${this.base}/download`, { file_id: fileId, sub_format: format }, true);
    if (!r.link) throw new OpenSubtitlesError('OpenSubtitles returned no download link', 502);
    const res = await fetch(r.link, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new OpenSubtitlesError(`subtitle download failed: ${res.status}`, res.status);
    const reset = r.reset_time_utc ? new Date(r.reset_time_utc) : null;
    return { text: await res.text(), remaining: r.remaining ?? null, resetAt: reset && !Number.isNaN(reset.getTime()) ? reset : null };
  }
}

/**
 * Searches are free but rate limited (about 40 per 10 seconds per key): space them out so a
 * "find missing" run over hundreds of files never trips the limit.
 */
const SEARCH_GAP_MS = 260;
let nextSearchAt = 0;
async function paceSearch(): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSearchAt);
  nextSearchAt = at + SEARCH_GAP_MS;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

let client: Client | null = null;
/** Quota exhausted until this time (shared by all download jobs). */
let quotaResetAt: Date | null = null;

export function getOpenSubtitles(ctx: Ctx): Client | null {
  const creds = osCredentials(ctx);
  if (!creds.apiKey) return null;
  client ??= new Client(ctx, creds);
  return client;
}

export function quotaBlockedUntil(): Date | null {
  if (quotaResetAt && quotaResetAt.getTime() <= Date.now()) quotaResetAt = null;
  return quotaResetAt;
}

/** Check the key (and account) by signing in / running a tiny search. */
export async function testOpenSubtitles(ctx: Ctx): Promise<{ ok: true; remaining: number | null }> {
  const c = getOpenSubtitles(ctx);
  if (!c) throw new OpenSubtitlesError('No OpenSubtitles API key set', 400);
  const { remaining } = await c.login();
  await c.search({ query: 'big buck bunny', languages: 'en' });
  return { ok: true, remaining };
}

// ── Library side ─────────────────────────────────────────────────────────

export function languagesSetting(ctx: Ctx): string[] {
  return [
    ...new Set(
      ctx.settings
        .get()
        .subtitleLanguages.split(/[,\s]+/)
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function downloadsDir(ctx: Ctx, fileId: number): string {
  return path.join(ctx.config.dataDir, 'subtitles', 'downloads', String(fileId));
}

/** True when the file already has a subtitle (embedded, sidecar or downloaded) in `lang`. */
export function hasSubtitle(ctx: Ctx, fileId: number, lang: string): boolean {
  const want = normalizeLang(lang);
  return ctx.db
    .select({ language: mediaStreams.language })
    .from(mediaStreams)
    .where(and(eq(mediaStreams.fileId, fileId), eq(mediaStreams.type, 'subtitle')))
    .all()
    .some((s) => normalizeLang(s.language) === want);
}

/** Video files that lack a subtitle in `lang` and weren't searched already (unless `retryNone`). */
export function filesMissing(ctx: Ctx, lang: string, opts: { libraryId?: number; retryNone?: boolean } = {}): number[] {
  const want = normalizeLang(lang);
  const sqlite = ctx.db.$client;
  const rows = sqlite
    .prepare(
      `SELECT f.id FROM media_files f JOIN items i ON i.id = f.item_id
       WHERE f.probe_state = 'done' AND f.missing_since IS NULL AND i.kind IN ('movie', 'episode')
         ${opts.libraryId ? 'AND f.library_id = ?' : ''}
         AND NOT EXISTS (SELECT 1 FROM media_streams s WHERE s.file_id = f.id AND s.type = 'subtitle' AND s.language IN (?, ?))
         AND NOT EXISTS (SELECT 1 FROM subtitle_searches q WHERE q.file_id = f.id AND q.language = ? AND (q.state = 'found' ${opts.retryNone ? '' : "OR q.state = 'none'"}))
       ORDER BY f.id`,
    )
    .all(...(opts.libraryId ? [opts.libraryId] : []), want, toBcp47(want), toBcp47(want)) as { id: number }[];
  return rows.map((r) => r.id);
}

function record(ctx: Ctx, fileId: number, language: string, state: 'found' | 'none' | 'error', detail: string | null): void {
  ctx.db
    .insert(subtitleSearches)
    .values({ fileId, language, state, detail, checkedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [subtitleSearches.fileId, subtitleSearches.language], set: { state, detail, checkedAt: new Date().toISOString() } })
    .run();
}

function searchParamsFor(ctx: Ctx, item: Item, lang: string): Record<string, string | number | undefined> | null {
  const s = ctx.settings.get();
  const base = { languages: lang, order_by: 'download_count', order_direction: 'desc', hearing_impaired: s.subtitleHearingImpaired };
  if (item.kind === 'movie') {
    if (item.tmdbId) return { ...base, tmdb_id: item.tmdbId, type: 'movie' };
    if (item.imdbId) return { ...base, imdb_id: item.imdbId.replace(/^tt/, ''), type: 'movie' };
    return { ...base, query: item.title, year: item.year ?? undefined, type: 'movie' };
  }
  if (item.kind === 'episode' && item.showId) {
    const show = ctx.db.select().from(items).where(eq(items.id, item.showId)).get();
    if (!show) return null;
    const ep = { season_number: item.seasonNumber ?? undefined, episode_number: item.episodeNumber ?? undefined, type: 'episode' };
    if (show.tmdbId) return { ...base, ...ep, parent_tmdb_id: show.tmdbId };
    if (show.imdbId) return { ...base, ...ep, parent_imdb_id: show.imdbId.replace(/^tt/, '') };
    return { ...base, ...ep, query: show.title };
  }
  return null;
}

export function toMatch(s: OsSubtitle): SubtitleMatch {
  return {
    subtitleId: s.id,
    osFileId: s.fileId,
    language: s.language,
    release: s.release,
    downloads: s.downloads,
    rating: s.rating,
    hearingImpaired: s.hearingImpaired,
    machineTranslated: s.machineTranslated,
    hashMatch: s.hashMatch,
    fps: s.fps ?? null,
  };
}

/** What OpenSubtitles has for one file in one language, best first. Searching is free. */
export async function searchMatches(ctx: Ctx, fileId: number, lang: string): Promise<SubtitleMatch[]> {
  const os = getOpenSubtitles(ctx);
  if (!os) throw new OpenSubtitlesError('No OpenSubtitles API key set', 400);
  const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  const item = file?.itemId ? ctx.db.select().from(items).where(eq(items.id, file.itemId)).get() : undefined;
  if (!item) return [];
  const params = searchParamsFor(ctx, item, lang);
  if (!params) return [];
  return rankSubtitles(await os.search(params)).map(toMatch);
}

/** A downloaded subtitle's file name carries its OpenSubtitles id: "en.os123456.srt". */
const DOWNLOADED_NAME = /(?:^|[\\/])([a-z]{2,3}(?:-[a-z]{2})?)\.os([^./\\]+)\.(?:srt|vtt)$/i;

/** Per file: the OpenSubtitles ids and languages opex downloaded for it. */
export function downloadedSubtitles(ctx: Ctx, fileIds: number[]): Map<number, { ids: Set<string>; languages: Set<string> }> {
  const out = new Map<number, { ids: Set<string>; languages: Set<string> }>();
  for (let i = 0; i < fileIds.length; i += 500) {
    const chunk = fileIds.slice(i, i + 500);
    if (!chunk.length) continue;
    const rows = ctx.db.$client
      .prepare(`SELECT file_id AS fileId, external_path AS p FROM media_streams WHERE type = 'subtitle' AND external_path IS NOT NULL AND file_id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk) as { fileId: number; p: string }[];
    for (const r of rows) {
      const m = DOWNLOADED_NAME.exec(r.p);
      if (!m) continue;
      const entry = out.get(r.fileId) ?? { ids: new Set<string>(), languages: new Set<string>() };
      entry.ids.add(m[2]!);
      entry.languages.add(normalizeLang(m[1]!));
      out.set(r.fileId, entry);
    }
  }
  return out;
}

/** Remember that a search found nothing, so "download missing" skips the file next time. */
export function recordNoMatch(ctx: Ctx, fileId: number, lang: string): void {
  record(ctx, fileId, lang, 'none', null);
}

export type FetchResult = { state: 'found'; path: string } | { state: 'none' } | { state: 'exists' } | { state: 'deferred'; until: Date };

/** Find and download the best subtitle for one file in one language (or the result `pick`ed). */
export async function fetchSubtitle(ctx: Ctx, fileId: number, lang: string, opts: { force?: boolean; pick?: SubtitlePick } = {}): Promise<FetchResult> {
  const os = getOpenSubtitles(ctx);
  if (!os) throw new OpenSubtitlesError('No OpenSubtitles API key set', 400);
  const blocked = quotaBlockedUntil();
  if (blocked) return { state: 'deferred', until: blocked };
  const file = ctx.db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId)).get();
  if (!file?.itemId) return { state: 'none' };
  // A picked result is a deliberate choice: it may add a second subtitle in a language.
  if (!opts.force && !opts.pick && hasSubtitle(ctx, fileId, lang)) return { state: 'exists' };
  const item = ctx.db.select().from(items).where(eq(items.id, file.itemId)).get();
  if (!item) return { state: 'none' };
  let best: OsSubtitle | undefined;
  if (opts.pick) {
    best = {
      id: opts.pick.subtitleId,
      fileId: opts.pick.osFileId,
      language: lang,
      downloads: 0,
      rating: 0,
      hearingImpaired: !!opts.pick.hearingImpaired,
      machineTranslated: false,
      hashMatch: false,
      release: opts.pick.release ?? '',
      fps: opts.pick.fps ?? null,
    };
  } else {
    const params = searchParamsFor(ctx, item, lang);
    if (!params) return { state: 'none' };
    best = rankSubtitles(await os.search(params))[0];
  }
  if (!best) {
    record(ctx, fileId, lang, 'none', null);
    return { state: 'none' };
  }
  const format = ctx.settings.get().subtitleFormat;
  let dl: Awaited<ReturnType<Client['download']>>;
  try {
    dl = await os.download(best.fileId, format);
  } catch (err) {
    if (err instanceof OpenSubtitlesError && (err.status === 406 || err.status === 429)) {
      quotaResetAt = err.resetAt ?? new Date(Date.now() + (err.status === 429 ? 60_000 : 6 * 3600_000));
      return { state: 'deferred', until: quotaResetAt };
    }
    throw err;
  }
  if (dl.remaining !== null && dl.remaining <= 0) quotaResetAt = dl.resetAt ?? new Date(Date.now() + 6 * 3600_000);

  const ext = format === 'webvtt' ? 'vtt' : 'srt';
  const dir = downloadsDir(ctx, fileId);
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${lang}.os${best.id}.${ext}`);
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(best.id) || !isWithin(dir, out) || path.dirname(out) !== dir) {
    throw new OpenSubtitlesError(`unsafe subtitle id ${JSON.stringify(best.id)}`, 400);
  }
  fs.writeFileSync(out, dl.text);
  const language = normalizeLang(lang);
  ctx.db.$client.transaction(() => {
    // Replace an earlier download for this language.
    for (const old of ctx.db
      .select()
      .from(mediaStreams)
      .where(and(eq(mediaStreams.fileId, fileId), isNotNull(mediaStreams.externalPath)))
      .all()) {
      if (old.externalPath?.startsWith(dir) && old.language === language && old.externalPath !== out) {
        ctx.db.delete(mediaStreams).where(eq(mediaStreams.id, old.id)).run();
        fs.rmSync(old.externalPath, { force: true });
      }
    }
    ctx.db.delete(mediaStreams).where(and(eq(mediaStreams.fileId, fileId), eq(mediaStreams.externalPath, out))).run();
    ctx.db
      .insert(mediaStreams)
      .values({
        fileId,
        idx: -1,
        type: 'subtitle',
        codec: format === 'webvtt' ? 'webvtt' : 'subrip',
        language,
        title: 'OpenSubtitles',
        isSdh: best.hearingImpaired,
        externalPath: out,
      })
      .run();
    // Timed for another frame rate (25 fps on a 23.976 copy, say): store the speed that fixes it.
    if (best.fps) {
      const speed = speedForFps(best.fps, videoFps(ctx, fileId));
      setTiming(ctx, fileId, { idx: -1, externalPath: out }, { offsetS: 0, speed, source: 'download', subFps: best.fps });
    }
  })();
  record(ctx, fileId, lang, 'found', best.release || null);
  ctx.events.broadcast({ type: 'item-changed', itemId: file.itemId });
  return { state: 'found', path: out };
}

/** Test seam: forget the cached client and quota state. */
export function resetOpenSubtitles(): void {
  client = null;
  quotaResetAt = null;
  nextSearchAt = 0;
}
