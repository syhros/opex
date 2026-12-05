import {
  channelLabel,
  friendlyCodec,
  languageName,
  ratingAllowed,
  resolutionLabel,
  type HdrFormat,
  type ImageRef,
  type ItemDetail,
  type ItemSummary,
  type MediaFileInfo,
  type PersonCredit,
  type SeasonSummary,
  type StreamInfo,
  type TechBadges,
  type UserItemState,
} from '@opex/shared';
import type { Ctx } from '../context';
import type { Item } from '../db/schema';
import {
  userAccess,
  compareEpisodes,
  filterVisible,
  isInProgress,
  loadBestFiles,
  loadImages,
  loadItemRows,
  loadShowCounts,
  loadShowEpisodes,
  loadStates,
  loadWatchlistIds,
  row,
  rows,
  showIdOf,
  type DbCtx,
  type EpisodeRef,
  type StateRow,
} from './queries';

const NEW_WINDOW_MS = 14 * 86400_000;

type SummaryCtx = Pick<Ctx, 'db' | 'settings'>;

export function hdrShort(hdr: HdrFormat | null | undefined): string | null {
  switch (hdr) {
    case 'hdr10':
      return 'HDR10';
    case 'hdr10plus':
      return 'HDR10+';
    case 'hlg':
      return 'HLG';
    case 'dv':
      return 'DV';
    default:
      return null;
  }
}

function stateDto(s: StateRow, fallbackDuration: number | null): UserItemState {
  const durationS = s.durationS > 0 ? s.durationS : (fallbackDuration ?? 0);
  return {
    positionS: s.positionS,
    durationS,
    progress: durationS > 0 ? Math.min(1, Math.max(0, s.positionS / durationS)) : 0,
    watched: s.watched,
    lastPlayedAt: s.lastPlayedAt,
  };
}

/**
 * Batch-load card DTOs with the user's state (progress, watchlist, unwatched counts).
 * A fixed number of queries regardless of how many ids. Returns a Map keyed by item
 * id (unknown ids are omitted). Iterate `ids` to keep your own order.
 */
export function loadItemSummaries(ctx: SummaryCtx, userId: number, itemIds: Iterable<number>): Map<number, ItemSummary> {
  const ids = [...new Set(itemIds)];
  const out = new Map<number, ItemSummary>();
  if (!ids.length) return out;
  const itemRows = loadItemRows(ctx, ids);
  // Only items from the user's libraries reach any list.
  const access = userAccess(ctx, userId);
  const allowed = access.libraries;
  if (allowed !== null) for (const [id, it] of itemRows) if (!allowed.includes(it.libraryId)) itemRows.delete(id);
  if (!itemRows.size) return out;

  // Parents: the show of every season/episode (and the season of an episode without show_id).
  const need = new Set<number>();
  for (const it of itemRows.values()) {
    if (it.kind === 'episode' && it.showId === null && it.parentId !== null) need.add(it.parentId);
  }
  const seasonsWithoutShow = loadItemRows(ctx, [...need].filter((id) => !itemRows.has(id)));
  const showOf = (it: Item): number | null => {
    const sid = showIdOf(it);
    if (sid !== null) return sid;
    if (it.kind === 'episode' && it.parentId !== null) {
      const season = itemRows.get(it.parentId) ?? seasonsWithoutShow.get(it.parentId);
      return season ? showIdOf(season) : null;
    }
    return null;
  };
  const showIds = new Set<number>();
  for (const it of itemRows.values()) {
    const s = showOf(it);
    if (s !== null) showIds.add(s);
  }
  const showRows = loadItemRows(ctx, [...showIds].filter((id) => !itemRows.has(id)));
  const getShow = (id: number | null): Item | undefined =>
    id === null ? undefined : (itemRows.get(id) ?? showRows.get(id));
  // And only titles within the user's age limit (a season's or episode's rating is its show's).
  if (access.maxAge !== null) {
    const over = [...itemRows.values()].filter((it) => {
      const cert = it.certification ?? (it.kind === 'movie' || it.kind === 'show' ? null : (getShow(showOf(it))?.certification ?? null));
      return !ratingAllowed(cert, access.maxAge, access.hideUnrated);
    });
    for (const it of over) itemRows.delete(it.id);
    if (!itemRows.size) return out;
  }

  const imageIds: (number | null)[] = [];
  for (const it of [...itemRows.values(), ...showRows.values()]) {
    imageIds.push(it.posterId, it.backdropId, it.stillId, it.logoId);
  }
  const imgs = loadImages(ctx, imageIds);
  const img = (id: number | null | undefined): ImageRef | null => (id ? (imgs.get(id) ?? null) : null);

  const states = loadStates(ctx, userId, ids);
  const inWatchlist = loadWatchlistIds(ctx, userId, ids);
  const counts = loadShowCounts(
    ctx,
    userId,
    [...itemRows.values()]
      .filter((it) => it.kind === 'show' || it.kind === 'season')
      .map((it) => showOf(it))
      .filter((x): x is number => x !== null),
  );
  const files = loadBestFiles(
    ctx,
    [...itemRows.values()].filter((it) => it.kind === 'movie' || it.kind === 'episode').map((it) => it.id),
  );
  const now = Date.now();

  for (const id of ids) {
    const it = itemRows.get(id);
    if (!it) continue;
    const show = it.kind === 'show' ? undefined : getShow(showOf(it));
    const file = files.get(it.id);

    let unwatchedCount: number | null = null;
    let episodeCount: number | null = null;
    let seasonCount: number | null = null;
    let state: UserItemState | null = null;
    if (it.kind === 'show' || it.kind === 'season') {
      const sc = counts.get(showOf(it) ?? -1);
      const c = it.kind === 'show' ? sc : sc?.seasons.get(it.seasonNumber ?? -1);
      episodeCount = c?.total ?? 0;
      unwatchedCount = c ? c.total - c.watched : 0;
      if (it.kind === 'show') seasonCount = sc ? [...sc.seasons].filter(([n, x]) => n > 0 && x.total > 0).length : 0;
      if (c && c.total > 0 && (c.watched > 0 || c.inProgress > 0)) {
        state = {
          positionS: 0,
          durationS: 0,
          progress: c.watched / c.total,
          watched: c.watched >= c.total,
          lastPlayedAt: null,
        };
      }
    } else {
      const s = states.get(it.id);
      if (s) state = stateDto(s, file?.durationS ?? (it.runtimeMin ? it.runtimeMin * 60 : null));
    }

    const still = img(it.stillId);
    let poster = img(it.posterId);
    if (!poster && it.kind === 'episode') poster = still ?? img(show?.posterId);
    if (!poster && it.kind === 'season') poster = img(show?.posterId);

    out.set(it.id, {
      id: it.id,
      kind: it.kind,
      libraryId: it.libraryId,
      title: it.title,
      year: it.year,
      sortTitle: it.sortTitle,
      poster,
      backdrop: img(it.backdropId) ?? img(show?.backdropId),
      still,
      logo: img(it.logoId) ?? img(show?.logoId),
      runtimeMin: it.runtimeMin ?? (file?.durationS ? Math.round(file.durationS / 60) : null),
      rating: it.rating,
      certification: it.certification ?? show?.certification ?? null,
      genres: it.genres?.length ? it.genres : (show?.genres ?? []),
      overview: it.overview,
      addedAt: it.addedAt,
      isNew: now - Date.parse(it.addedAt) <= NEW_WINDOW_MS,
      inWatchlist: inWatchlist.has(it.id),
      state,
      unwatchedCount,
      episodeCount,
      seasonCount,
      tmdbId: it.tmdbId,
      showId: it.kind === 'show' ? null : (show?.id ?? null),
      showTitle: it.kind === 'show' ? null : (show?.title ?? null),
      seasonNumber: it.seasonNumber,
      episodeNumber: it.episodeNumber,
      episodeEnd: it.episodeEnd,
      airDate: it.releaseDate,
      resolution: file && (file.width || file.height) ? resolutionLabel(file.width, file.height) : null,
      hdr: hdrShort(file?.hdr),
    });
  }
  return out;
}

export function loadItemSummary(ctx: SummaryCtx, userId: number, id: number): ItemSummary | null {
  return loadItemSummaries(ctx, userId, [id]).get(id) ?? null;
}

/** Summaries in the order of `ids` (unknown ids dropped). */
export function summariesInOrder(ctx: SummaryCtx, userId: number, ids: number[]): ItemSummary[] {
  const m = loadItemSummaries(ctx, userId, ids);
  return ids.map((id) => m.get(id)).filter((x): x is ItemSummary => !!x);
}

// ── Episode navigation ───────────────────────────────────────────────────

function episodeContext(ctx: DbCtx, episodeId: number): { ep: EpisodeRef; list: EpisodeRef[] } | null {
  const it = row<{ id: number; kind: string; showId: number | null; parentId: number | null }>(
    ctx,
    `SELECT id, kind, show_id AS showId, parent_id AS parentId FROM items WHERE id = ?`,
    episodeId,
  );
  if (!it || it.kind !== 'episode') return null;
  let showId = it.showId;
  if (showId === null && it.parentId !== null) {
    const season = row<{ showId: number | null }>(
      ctx,
      `SELECT COALESCE(show_id, parent_id) AS showId FROM items WHERE id = ?`,
      it.parentId,
    );
    showId = season?.showId ?? null;
  }
  if (showId === null) return null;
  const list = loadShowEpisodes(ctx, [showId]).get(showId) ?? [];
  const ep = list.find((e) => e.id === episodeId);
  return ep ? { ep, list } : null;
}

/**
 * Next episode after `episodeId` in show order: regular seasons in order, then
 * specials. From a regular season the specials are skipped (null at the end of the
 * show); from season 0 the next special is returned. Episodes without an available
 * file are skipped.
 */
export function nextEpisodeId(ctx: DbCtx, episodeId: number): number | null {
  const c = episodeContext(ctx, episodeId);
  if (!c) return null;
  const idx = c.list.indexOf(c.ep);
  const inSpecials = c.ep.seasonNumber === 0;
  for (let i = idx + 1; i < c.list.length; i++) {
    const e = c.list[i]!;
    if (!inSpecials && e.seasonNumber === 0) return null;
    if (e.available) return e.id;
  }
  return null;
}

/**
 * The film after this one in its TMDB collection, by release date: one in the same library
 * (so whoever can play this one can play that) with a file that's there. Null when the film
 * isn't in a collection or it's the last one here.
 */
export function nextFilmId(ctx: DbCtx, movieId: number): number | null {
  type Row = { id: number; libraryId: number; collectionId: number | null; releaseDate: string | null; year: number | null };
  const me = ctx.db.$client
    .prepare(`SELECT id, library_id AS libraryId, collection_id AS collectionId, release_date AS releaseDate, year FROM items WHERE id = ? AND kind = 'movie'`)
    .get(movieId) as Row | undefined;
  if (!me?.collectionId) return null;
  const rows = ctx.db.$client
    .prepare(
      `SELECT i.id, i.release_date AS releaseDate, i.year FROM items i
        WHERE i.kind = 'movie' AND i.library_id = ? AND i.collection_id = ? AND i.id != ?
          AND EXISTS (SELECT 1 FROM media_files f WHERE f.item_id = i.id AND f.missing_since IS NULL)`,
    )
    .all(me.libraryId, me.collectionId, me.id) as Row[];
  const when = (r: Pick<Row, 'releaseDate' | 'year'>) => r.releaseDate ?? (r.year ? `${r.year}-12-31` : '9999');
  const mine = when(me);
  const later = rows.filter((r) => when(r) > mine || (when(r) === mine && r.id > me.id));
  later.sort((a, b) => when(a).localeCompare(when(b)) || a.id - b.id);
  return later[0]?.id ?? null;
}

/** The inverse of nextEpisodeId. */
export function previousEpisodeId(ctx: DbCtx, episodeId: number): number | null {
  const c = episodeContext(ctx, episodeId);
  if (!c) return null;
  const idx = c.list.indexOf(c.ep);
  const inSpecials = c.ep.seasonNumber === 0;
  for (let i = idx - 1; i >= 0; i--) {
    const e = c.list[i]!;
    if (inSpecials && e.seasonNumber !== 0) return null;
    if (e.available) return e.id;
  }
  return null;
}

/**
 * The episode Play should start for a show (or season): the most recently played
 * in-progress episode, else the next unwatched one after the last watched, else the
 * first unwatched, else the first episode.
 */
export function playTargetId(ctx: SummaryCtx, userId: number, item: Pick<Item, 'id' | 'kind' | 'showId' | 'parentId' | 'seasonNumber'>): number | null {
  if (item.kind === 'movie' || item.kind === 'episode') return item.id;
  const showId = showIdOf(item);
  if (showId === null) return null;
  let list = (loadShowEpisodes(ctx, [showId]).get(showId) ?? []).filter((e) => e.available);
  if (item.kind === 'season') list = list.filter((e) => e.seasonNumber === item.seasonNumber);
  else {
    const regular = list.filter((e) => e.seasonNumber !== 0);
    if (regular.length) list = regular;
  }
  if (!list.length) return null;
  const threshold = ctx.settings.get().markWatchedPercent;
  const states = loadStates(ctx, userId, list.map((e) => e.id));
  const inProg = list
    .map((e) => ({ e, s: states.get(e.id) }))
    .filter((x) => x.s && isInProgress(x.s, threshold))
    .sort((a, b) => (b.s!.lastPlayedAt ?? '').localeCompare(a.s!.lastPlayedAt ?? ''));
  if (inProg[0]) return inProg[0].e.id;
  let lastWatched = -1;
  list.forEach((e, i) => {
    if (states.get(e.id)?.watched) lastWatched = i;
  });
  const after = list.slice(lastWatched + 1).find((e) => !states.get(e.id)?.watched);
  if (after) return after.id;
  const anyUnwatched = list.find((e) => !states.get(e.id)?.watched);
  return (anyUnwatched ?? list[0]!).id;
}

// ── Detail ───────────────────────────────────────────────────────────────

const AUDIO_SHORT: Record<string, string> = {
  truehd: 'TrueHD',
  eac3: 'E-AC-3',
  ac3: 'AC-3',
  aac: 'AAC',
  flac: 'FLAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
  alac: 'ALAC',
};

function audioCodecShort(codec: string, profile: string | null): string {
  const c = codec.toLowerCase();
  if (c === 'dts') return profile && /ma/i.test(profile) ? 'DTS-HD MA' : profile && /hd/i.test(profile) ? 'DTS-HD' : 'DTS';
  if (c.startsWith('pcm_')) return 'PCM';
  return AUDIO_SHORT[c] ?? friendlyCodec(codec, profile);
}

const mentionsAtmos = (s: { title: string | null; profile: string | null }) => /atmos/i.test(`${s.title ?? ''} ${s.profile ?? ''}`);

interface RawStream {
  id: number;
  fileId: number;
  idx: number;
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  profile: string | null;
  bitDepth: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hdr: HdrFormat | null;
  channels: number | null;
  channelLayout: string | null;
  language: string | null;
  title: string | null;
  isDefault: number;
  isForced: number;
  isSdh: number;
  externalPath: string | null;
  bitrate: number | null;
}

export function streamLabel(s: Omit<StreamInfo, 'label' | 'codecName' | 'languageName'>): string {
  const lang = languageName(s.language);
  if (s.type === 'video') {
    return [resolutionLabel(s.width, s.height), friendlyCodec(s.codec, s.profile), hdrShort(s.hdr)].filter(Boolean).join(' ');
  }
  if (s.type === 'audio') {
    const parts = [audioCodecShort(s.codec, s.profile), channelLabel(s.channels)].filter(Boolean);
    if (mentionsAtmos(s)) parts.push('Atmos');
    return `${lang} · ${parts.join(' ')}`;
  }
  const flags = [s.isForced ? 'Forced' : null, s.isSdh ? 'SDH' : null].filter(Boolean);
  return `${lang}${flags.length ? ` (${flags.join(', ')})` : ''} · ${friendlyCodec(s.codec, s.profile)}`;
}

const TYPE_ORDER = { video: 0, audio: 1, subtitle: 2 } as const;

/** Files of the given items as MediaFileInfo (missing files flagged), best first. */
export function loadFileInfos(ctx: DbCtx, itemId: number): MediaFileInfo[] {
  const files = rows<{
    id: number;
    path: string;
    size: number;
    container: string | null;
    duration: number | null;
    bitrate: number | null;
    chapters: string | null;
    missingSince: string | null;
  }>(
    ctx,
    `SELECT id, path, size, container, duration, bitrate, chapters, missing_since AS missingSince
       FROM media_files WHERE item_id = ? ORDER BY (missing_since IS NULL) DESC, size DESC, id`,
    itemId,
  );
  if (!files.length) return [];
  const streams = rows<RawStream>(
    ctx,
    `SELECT id, file_id AS fileId, idx, type, codec, profile, bit_depth AS bitDepth, width, height, fps, hdr, channels,
            channel_layout AS channelLayout, language, title, is_default AS isDefault, is_forced AS isForced,
            is_sdh AS isSdh, external_path AS externalPath, bitrate
       FROM media_streams WHERE file_id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(files.map((f) => f.id)),
  );
  const byFile = new Map<number, StreamInfo[]>();
  for (const s of streams) {
    const base = {
      id: s.id,
      index: s.idx,
      type: s.type,
      codec: s.codec,
      profile: s.profile,
      bitDepth: s.bitDepth,
      width: s.width,
      height: s.height,
      fps: s.fps,
      hdr: s.hdr,
      channels: s.channels,
      channelLayout: s.channelLayout,
      language: s.language,
      title: s.title,
      isDefault: s.isDefault === 1,
      isForced: s.isForced === 1,
      isSdh: s.isSdh === 1,
      external: s.externalPath !== null,
      bitrate: s.bitrate,
    };
    const info: StreamInfo = {
      ...base,
      codecName: s.type === 'audio' ? audioCodecShort(s.codec, s.profile) : friendlyCodec(s.codec, s.profile),
      languageName: languageName(s.language),
      label: streamLabel(base),
    };
    const arr = byFile.get(s.fileId);
    if (arr) arr.push(info);
    else byFile.set(s.fileId, [info]);
  }
  for (const arr of byFile.values()) {
    arr.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || Number(a.external) - Number(b.external) || a.index - b.index || a.id - b.id);
  }
  // Best first: available, then highest video resolution.
  const height = (fid: number) => byFile.get(fid)?.find((s) => s.type === 'video')?.height ?? 0;
  return files
    .map((f) => ({
      id: f.id,
      path: f.path,
      size: f.size,
      container: f.container ?? '',
      durationS: f.duration ?? 0,
      bitrate: f.bitrate,
      streams: byFile.get(f.id) ?? [],
      chapters: parseChapters(f.chapters),
      missing: f.missingSince !== null,
    }))
    .sort((a, b) => Number(a.missing) - Number(b.missing) || height(b.id) - height(a.id) || b.size - a.size);
}

function parseChapters(raw: string | null): MediaFileInfo['chapters'] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as MediaFileInfo['chapters']) : [];
  } catch {
    return [];
  }
}

export function techBadges(file: MediaFileInfo | undefined): TechBadges {
  if (!file) return { resolution: null, hdr: null, audio: null, atmos: false, cc: false, sdh: false };
  const video = file.streams.find((s) => s.type === 'video');
  const audio = file.streams.filter((s) => s.type === 'audio');
  const subs = file.streams.filter((s) => s.type === 'subtitle');
  const maxCh = Math.max(0, ...audio.map((a) => a.channels ?? 0));
  const res = video && (video.width || video.height) ? resolutionLabel(video.width, video.height) : null;
  return {
    resolution: res === '576p' || res === '480p' ? 'SD' : res,
    hdr: hdrShort(video?.hdr),
    audio: maxCh >= 8 ? '7.1' : maxCh >= 6 ? '5.1' : maxCh >= 2 ? 'Stereo' : maxCh === 1 ? 'Mono' : null,
    atmos: audio.some(mentionsAtmos),
    cc: subs.length > 0,
    sdh: subs.some((s) => s.isSdh || /\bsdh\b/i.test(s.title ?? '')),
  };
}

interface CreditRow {
  kind: 'cast' | 'crew';
  character: string | null;
  job: string | null;
  personId: number;
  name: string;
  profileId: number | null;
}

function loadCredits(ctx: DbCtx, itemId: number): { cast: PersonCredit[]; crew: PersonCredit[] } {
  const list = rows<CreditRow>(
    ctx,
    `SELECT ip.kind, ip.character, ip.job, p.id AS personId, p.name, p.profile_image_id AS profileId
       FROM item_people ip JOIN people p ON p.id = ip.person_id
      WHERE ip.item_id = ? ORDER BY ip.kind, ip.ord, p.name`,
    itemId,
  );
  const imgs = loadImages(ctx, list.map((r) => r.profileId));
  const toCredit = (r: CreditRow): PersonCredit => ({
    personId: r.personId,
    name: r.name,
    character: r.character,
    job: r.job,
    profile: r.profileId ? (imgs.get(r.profileId) ?? null) : null,
  });
  const seen = new Set<string>();
  const cast: PersonCredit[] = [];
  const crew: PersonCredit[] = [];
  for (const r of list) {
    const key = `${r.kind}:${r.personId}:${r.kind === 'crew' ? r.job : ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    (r.kind === 'cast' ? cast : crew).push(toCredit(r));
  }
  return { cast: cast.slice(0, 60), crew: crew.slice(0, 40) };
}

/** Seasons of a show, regular seasons first and specials last. */
export function loadSeasons(ctx: SummaryCtx, userId: number, showId: number): SeasonSummary[] {
  const seasons = rows<{
    id: number;
    seasonNumber: number | null;
    title: string;
    posterId: number | null;
    year: number | null;
    releaseDate: string | null;
  }>(
    ctx,
    `SELECT id, season_number AS seasonNumber, title, poster_id AS posterId, year, release_date AS releaseDate
       FROM items WHERE kind = 'season' AND COALESCE(show_id, parent_id) = ?`,
    showId,
  );
  const show = row<{ posterId: number | null }>(ctx, `SELECT poster_id AS posterId FROM items WHERE id = ?`, showId);
  const counts = loadShowCounts(ctx, userId, [showId]).get(showId);
  const firstAir = rows<{ seasonNumber: number | null; first: string | null }>(
    ctx,
    `SELECT season_number AS seasonNumber, MIN(release_date) AS first FROM items
      WHERE kind = 'episode' AND show_id = ? GROUP BY season_number`,
    showId,
  );
  const imgs = loadImages(ctx, [...seasons.map((s) => s.posterId), show?.posterId]);
  const out: SeasonSummary[] = [];
  for (const s of seasons) {
    const c = counts?.seasons.get(s.seasonNumber ?? -1);
    if (!c || c.total === 0) continue;
    const air = s.year ?? yearOf(s.releaseDate) ?? yearOf(firstAir.find((f) => f.seasonNumber === s.seasonNumber)?.first ?? null);
    const posterId = s.posterId ?? show?.posterId ?? null;
    out.push({
      id: s.id,
      seasonNumber: s.seasonNumber ?? 0,
      title: s.title || (s.seasonNumber === 0 ? 'Specials' : `Season ${s.seasonNumber}`),
      poster: posterId ? (imgs.get(posterId) ?? null) : null,
      episodeCount: c.total,
      unwatchedCount: c.total - c.watched,
      airYear: air,
    });
  }
  return out.sort((a, b) => compareEpisodes({ id: a.id, seasonNumber: a.seasonNumber, episodeNumber: 0 }, { id: b.id, seasonNumber: b.seasonNumber, episodeNumber: 0 }));
}

const yearOf = (d: string | null): number | null => {
  const m = d ? /^(\d{4})/.exec(d) : null;
  return m ? Number(m[1]) : null;
};

/**
 * Full detail for an item, or null when it doesn't exist or isn't visible to the
 * user (all files missing and no user state).
 */
export function loadItemDetail(ctx: SummaryCtx, userId: number, id: number): ItemDetail | null {
  const it = loadItemRows(ctx, [id]).get(id);
  if (!it) return null;
  if (!filterVisible(ctx, userId, [id]).has(id)) return null;
  const summary = loadItemSummary(ctx, userId, id);
  if (!summary) return null;

  let credits = loadCredits(ctx, id);
  const showId = showIdOf(it);
  if (!credits.cast.length && !credits.crew.length && showId !== null && showId !== id) credits = loadCredits(ctx, showId);

  const files = it.kind === 'movie' || it.kind === 'episode' ? loadFileInfos(ctx, id) : [];
  const targetId = playTargetId(ctx, userId, it);
  const isLeaf = it.kind === 'movie' || it.kind === 'episode';
  const prevId = it.kind === 'episode' ? previousEpisodeId(ctx, id) : null;
  const nextId = it.kind === 'episode' ? nextEpisodeId(ctx, id) : null;
  const related = loadItemSummaries(ctx, userId, [targetId, prevId, nextId].filter((x): x is number => x !== null));

  // Badges: the item's best file, or the play target's for shows/seasons.
  const badgeFiles = isLeaf ? files : targetId !== null ? loadFileInfos(ctx, targetId) : [];

  return {
    ...summary,
    originalTitle: it.originalTitle,
    tagline: it.tagline,
    releaseDate: it.releaseDate,
    studios: it.studios ?? [],
    cast: credits.cast,
    crew: credits.crew,
    tmdbId: it.tmdbId,
    imdbId: it.imdbId,
    matchState: it.matchState,
    files,
    badges: techBadges(badgeFiles[0]),
    seasons: it.kind === 'show' ? loadSeasons(ctx, userId, id) : [],
    playTarget: isLeaf ? summary : targetId !== null ? (related.get(targetId) ?? null) : null,
    previousEpisode: prevId !== null ? (related.get(prevId) ?? null) : null,
    nextEpisode: nextId !== null ? (related.get(nextId) ?? null) : null,
    ...(it.kind === 'show' ? { anime: { auto: it.animeAuto, set: it.anime } } : {}),
  };
}
