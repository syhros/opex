/**
 * Subtitle overview for a title, and "find missing subtitles": search OpenSubtitles (free)
 * for every file without a subtitle in a configured language, keep the best match of each,
 * and let the admin pick which to download (downloads count against the daily limit).
 */
import path from 'node:path';
import {
  friendlyCodec,
  normalizeLang,
  type ItemSubtitlesFile,
  type ItemSubtitlesResponse,
  type MissingScanEntry,
  type MissingScanGroup,
  type MissingScanInput,
  type MissingScanStatus,
  type SubtitleDownloadInput,
  type SubtitleTrackSummary,
} from '@opex/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { Ctx } from '../context';
import { jobs } from '../db/schema';
import { loadImages } from '../dto/queries';
import { downloadedSubtitles, filesMissing, languagesSetting, osCredentials, OpenSubtitlesError, quotaBlockedUntil, recordNoMatch, searchMatches } from './opensubtitles';

interface FileRow {
  fileId: number;
  probeState?: string;
  itemId: number;
  kind: string;
  title: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  showId: number | null;
}

/** Video files of an item: a film's or episode's own, or every episode's of a show or season. */
function filesOf(ctx: Ctx, itemId: number): FileRow[] {
  const item = ctx.db.$client.prepare('SELECT id, kind FROM items WHERE id = ?').get(itemId) as { id: number; kind: string } | undefined;
  if (!item) return [];
  const where = item.kind === 'show' ? 'i.show_id = ?' : item.kind === 'season' ? 'i.parent_id = ?' : 'i.id = ?';
  return ctx.db.$client
    .prepare(
      `SELECT f.id AS fileId, f.probe_state AS probeState, i.id AS itemId, i.kind, i.title, i.season_number AS seasonNumber, i.episode_number AS episodeNumber, i.show_id AS showId
       FROM media_files f JOIN items i ON i.id = f.item_id
       WHERE ${where} AND i.kind IN ('movie', 'episode') AND f.missing_since IS NULL
       ORDER BY i.season_number, i.episode_number, f.id`,
    )
    .all(itemId) as FileRow[];
}

function labelOf(r: Pick<FileRow, 'kind' | 'title' | 'seasonNumber' | 'episodeNumber'>): string {
  if (r.kind !== 'episode') return r.title;
  const code = r.seasonNumber === 0 ? `Special ${r.episodeNumber ?? ''}`.trim() : `S${r.seasonNumber ?? '?'} E${r.episodeNumber ?? '?'}`;
  return `${code} · ${r.title}`;
}

export function itemSubtitles(ctx: Ctx, itemId: number, kind: string): ItemSubtitlesResponse {
  const languages = languagesSetting(ctx);
  const rows = filesOf(ctx, itemId);
  const ids = rows.map((r) => r.fileId);
  const downloadsRoot = path.join(ctx.config.dataDir, 'subtitles', 'downloads');
  const streams = ids.length
    ? (ctx.db.$client
        .prepare(
          `SELECT file_id AS fileId, codec, language, title, is_forced AS forced, is_sdh AS sdh, external_path AS externalPath
           FROM media_streams WHERE type = 'subtitle' AND file_id IN (${ids.map(() => '?').join(',')}) ORDER BY file_id, idx`,
        )
        .all(...ids) as { fileId: number; codec: string; language: string | null; title: string | null; forced: number; sdh: number; externalPath: string | null }[])
    : [];
  const none = ids.length
    ? (ctx.db.$client.prepare(`SELECT file_id AS fileId, language FROM subtitle_searches WHERE state = 'none' AND file_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { fileId: number; language: string }[])
    : [];
  const timing = ids.length
    ? (ctx.db.$client.prepare(`SELECT file_id AS fileId, speed FROM subtitle_timing WHERE file_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { fileId: number; speed: number }[])
    : [];
  const byFile = new Map<number, SubtitleTrackSummary[]>();
  for (const s of streams) {
    const list = byFile.get(s.fileId) ?? [];
    list.push({
      language: s.language ? normalizeLang(s.language) : null,
      format: friendlyCodec(s.codec),
      forced: !!s.forced,
      sdh: !!s.sdh,
      source: !s.externalPath ? 'embedded' : path.resolve(s.externalPath).startsWith(path.resolve(downloadsRoot)) ? 'downloaded' : 'sidecar',
      title: s.title,
    });
    byFile.set(s.fileId, list);
  }
  const files: ItemSubtitlesFile[] = rows.map((r) => {
    const tracks = byFile.get(r.fileId) ?? [];
    const have = new Set(tracks.map((t) => t.language));
    // A file opex couldn't read has no track list to trust; subtitles won't make it play.
    const unreadable = r.probeState !== 'done';
    return {
      fileId: r.fileId,
      itemId: r.itemId,
      label: labelOf(r),
      seasonNumber: r.seasonNumber,
      episodeNumber: r.episodeNumber,
      tracks,
      missing: unreadable ? [] : languages.filter((l) => !have.has(normalizeLang(l))),
      noneFound: none.filter((n) => n.fileId === r.fileId).map((n) => n.language),
      unreadable,
      timed: timing.filter((t) => t.fileId === r.fileId).length,
      drifting: timing.filter((t) => t.fileId === r.fileId && t.speed !== 1).length,
    };
  });
  const cov = new Map<string, { language: string | null; format: string; files: Set<number> }>();
  for (const f of files) {
    for (const t of f.tracks) {
      const key = `${t.language ?? ''}|${t.format}`;
      const c = cov.get(key) ?? { language: t.language, format: t.format, files: new Set<number>() };
      c.files.add(f.fileId);
      cov.set(key, c);
    }
  }
  const blocked = quotaBlockedUntil();
  return {
    itemId,
    kind,
    languages,
    files,
    coverage: [...cov.values()].map((c) => ({ language: c.language, format: c.format, files: c.files.size })).sort((a, b) => b.files - a.files || (a.language ?? '').localeCompare(b.language ?? '')),
    openSubtitles: !!osCredentials(ctx).apiKey,
    quotaBlockedUntil: blocked ? blocked.toISOString() : null,
  };
}

// ── Find missing ─────────────────────────────────────────────────────────

interface Scan {
  status: MissingScanStatus;
  ac: AbortController;
}

const scans = new Map<string, Scan>();
const keyOf = (scope: 'all' | number) => (scope === 'all' ? 'all' : `item:${scope}`);

const idle = (scope: 'all' | number): MissingScanStatus => ({ scope, state: 'idle', total: 0, checked: 0, found: 0, startedAt: null, finishedAt: null, error: null, groups: [] });

/** The run's status, with each entry marked once opex has downloaded a subtitle for it. */
export function missingScanStatus(ctx: Ctx, scope: 'all' | number): MissingScanStatus {
  const status = scans.get(keyOf(scope))?.status;
  if (!status) return idle(scope);
  const entries = status.groups.flatMap((g) => g.entries);
  const have = downloadedSubtitles(ctx, [...new Set(entries.map((e) => e.fileId))]);
  for (const e of entries) {
    const h = have.get(e.fileId);
    e.downloaded = !!h && (h.languages.has(normalizeLang(e.language)) || (!!e.match && h.ids.has(e.match.subtitleId)));
  }
  return status;
}

export function cancelMissingScan(ctx: Ctx, scope: 'all' | number): MissingScanStatus {
  const s = scans.get(keyOf(scope));
  if (s && s.status.state === 'running') {
    s.ac.abort();
    s.status.state = 'cancelled';
    s.status.finishedAt = new Date().toISOString();
  }
  return missingScanStatus(ctx, scope);
}

/** Files to search and how to group them (films alone, episodes under their show). */
function buildGroups(ctx: Ctx, input: MissingScanInput): MissingScanGroup[] {
  const scoped = input.itemId ? new Set(filesOf(ctx, input.itemId).map((r) => r.fileId)) : null;
  // A run for one title searches again files that found nothing before: it's what was asked for.
  const retryNone = input.retryNone ?? !!input.itemId;
  const wanted: { fileId: number; language: string }[] = [];
  for (const language of languagesSetting(ctx)) {
    for (const fileId of filesMissing(ctx, language, { retryNone })) if (!scoped || scoped.has(fileId)) wanted.push({ fileId, language });
  }
  if (!wanted.length) return [];
  const fileIds = [...new Set(wanted.map((w) => w.fileId))];
  const info = new Map<number, FileRow>();
  for (let i = 0; i < fileIds.length; i += 500) {
    const chunk = fileIds.slice(i, i + 500);
    for (const r of ctx.db.$client
      .prepare(
        `SELECT f.id AS fileId, i.id AS itemId, i.kind, i.title, i.season_number AS seasonNumber, i.episode_number AS episodeNumber, i.show_id AS showId
         FROM media_files f JOIN items i ON i.id = f.item_id WHERE f.id IN (${chunk.map(() => '?').join(',')})`,
      )
      .all(...chunk) as FileRow[])
      info.set(r.fileId, r);
  }
  const ownerIds = [...new Set([...info.values()].map((r) => (r.kind === 'episode' ? r.showId : r.itemId)).filter((x): x is number => x != null))];
  const owners = new Map<number, { id: number; kind: string; title: string; year: number | null; posterId: number | null; sortTitle: string }>();
  for (let i = 0; i < ownerIds.length; i += 500) {
    const chunk = ownerIds.slice(i, i + 500);
    for (const o of ctx.db.$client
      .prepare(`SELECT id, kind, title, year, poster_id AS posterId, sort_title AS sortTitle FROM items WHERE id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk) as { id: number; kind: string; title: string; year: number | null; posterId: number | null; sortTitle: string }[])
      owners.set(o.id, o);
  }
  const posters = loadImages(ctx, [...owners.values()].map((o) => o.posterId));
  const groups = new Map<number, MissingScanGroup & { sortTitle: string }>();
  for (const w of wanted) {
    const r = info.get(w.fileId);
    if (!r) continue;
    const ownerId = r.kind === 'episode' ? r.showId : r.itemId;
    const owner = ownerId != null ? owners.get(ownerId) : undefined;
    if (!owner) continue;
    let g = groups.get(owner.id);
    if (!g) {
      g = { key: `${owner.kind}:${owner.id}`, kind: owner.kind === 'show' ? 'show' : 'movie', itemId: owner.id, title: owner.title, year: owner.year, poster: owner.posterId ? (posters.get(owner.posterId) ?? null) : null, entries: [], sortTitle: owner.sortTitle };
      groups.set(owner.id, g);
    }
    g.entries.push({ fileId: r.fileId, itemId: r.itemId, label: labelOf(r), seasonNumber: r.seasonNumber, episodeNumber: r.episodeNumber, language: w.language, state: 'pending', match: null, matches: 0 });
  }
  return [...groups.values()]
    .sort((a, b) => a.sortTitle.localeCompare(b.sortTitle))
    .map(({ sortTitle: _s, ...g }) => {
      g.entries.sort((a, b) => (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) || (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0) || a.language.localeCompare(b.language));
      return g;
    });
}

/** Start searching (or return the run already going for this scope). */
export function startMissingScan(ctx: Ctx, input: MissingScanInput): MissingScanStatus {
  const scope: 'all' | number = input.itemId ?? 'all';
  const key = keyOf(scope);
  const current = scans.get(key);
  if (current?.status.state === 'running') return current.status;
  if (!osCredentials(ctx).apiKey) throw new OpenSubtitlesError('Set an OpenSubtitles API key first', 409);
  const groups = buildGroups(ctx, input);
  const entries = groups.flatMap((g) => g.entries);
  const status: MissingScanStatus = { scope, state: 'running', total: entries.length, checked: 0, found: 0, startedAt: new Date().toISOString(), finishedAt: null, error: null, groups };
  const scan: Scan = { status, ac: new AbortController() };
  scans.set(key, scan);
  void runScan(ctx, scan, entries);
  return status;
}

async function runScan(ctx: Ctx, scan: Scan, entries: MissingScanEntry[]): Promise<void> {
  const { status, ac } = scan;
  const log = ctx.log.child({ mod: 'subtitle-finder' });
  try {
    for (const e of entries) {
      if (ac.signal.aborted) return;
      try {
        const results = await searchMatches(ctx, e.fileId, e.language);
        e.matches = results.length;
        e.match = results[0] ?? null;
        e.state = e.match ? 'found' : 'none';
        if (e.match) status.found++;
        else recordNoMatch(ctx, e.fileId, e.language);
      } catch (err) {
        // A bad key or account stops the run; anything else just marks this file.
        if (err instanceof OpenSubtitlesError && (err.status === 401 || err.status === 403)) throw err;
        e.state = 'error';
        e.error = err instanceof Error ? err.message : String(err);
      }
      status.checked++;
    }
    if (!ac.signal.aborted) status.state = 'done';
  } catch (err) {
    status.state = 'error';
    status.error = err instanceof Error ? err.message : String(err);
    log.warn({ err: status.error }, 'subtitle search stopped');
  } finally {
    if (!status.finishedAt) status.finishedAt = new Date().toISOString();
  }
}

/** Queue downloads of the picked matches (they wait for the daily limit when it runs out). */
export function queuePicks(ctx: Ctx, input: SubtitleDownloadInput): number {
  let n = 0;
  for (const p of input.picks) {
    const language = p.language.toLowerCase();
    const dedupeKey = `subs:${p.fileId}:${language}`;
    // A pick replaces a plain "best match" job waiting for the same file and language.
    ctx.db.delete(jobs).where(and(eq(jobs.dedupeKey, dedupeKey), inArray(jobs.status, ['queued']))).run();
    const pick = { subtitleId: p.subtitleId, osFileId: p.osFileId, release: p.release, hearingImpaired: p.hearingImpaired };
    if (ctx.jobs.enqueue('subtitles', { fileId: p.fileId, language, pick }, { dedupeKey, priority: 1 }) !== null) n++;
  }
  return n;
}

/** Test seam. */
export function resetSubtitleScans(): void {
  for (const s of scans.values()) s.ac.abort();
  scans.clear();
}
