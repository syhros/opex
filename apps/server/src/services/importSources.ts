/**
 * Watch history from other media apps, read into opex's own `HistoryEntry` shape so one
 * matcher (services/importHistory.ts) applies them all.
 *
 * - Jellyfin and Emby share a REST API: sign in with a user name and password, then read the
 *   films and episodes that user watched or started, with their TMDB/IMDb ids.
 * - Kodi answers JSON-RPC on its web server (Settings → Services → Control → Allow remote
 *   control via HTTP).
 * - A file: JSON in the `POST /api/admin/import/history` shape, or CSV with the same columns.
 *
 * Plex has its own sign-in and lives in services/plex.ts.
 */
import crypto from 'node:crypto';
import { historyEntrySchema, type HistoryEntry } from '@opex/shared';
import { HttpError } from '../auth/auth';

type Fetch = typeof fetch;

/** A fetch that turns the usual failures into one plain sentence naming the app. */
async function call(http: Fetch, app: string, url: string, init: RequestInit, timeoutMs = 30_000): Promise<Response> {
  let res: Response;
  try {
    res = await http(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const e = err as { name?: string; cause?: { code?: string } };
    throw new HttpError(
      502,
      'import_unreachable',
      e.name === 'TimeoutError'
        ? `${app} didn’t answer in time`
        : e.cause?.code === 'ECONNREFUSED'
          ? `${app} isn’t running at that address`
          : e.cause?.code === 'ENOTFOUND'
            ? `There’s no computer called that: check the address`
            : `Couldn’t reach ${app}: ${(err as Error).message}`,
    );
  }
  if (res.status === 401 || res.status === 403) throw new HttpError(401, 'import_refused', `${app} refused the user name or password`);
  if (!res.ok) throw new HttpError(502, 'import_error', `${app} answered ${res.status}`);
  return res;
}

/** "192.168.1.5:8096" → "http://192.168.1.5:8096", without a trailing slash. */
export function normalizeAddress(raw: string): string {
  const t = raw.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(t) ? t : `http://${t}`;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
};
const imdb = (v: unknown): string | null => (typeof v === 'string' && /^tt\d+$/.test(v) ? v : null);

// ── Jellyfin / Emby ──────────────────────────────────────────────────────

interface JfItem {
  Id: string;
  Type: string;
  Name?: string;
  ProductionYear?: number;
  ProviderIds?: Record<string, string>;
  RunTimeTicks?: number;
  SeriesId?: string;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  UserData?: { Played?: boolean; PlaybackPositionTicks?: number; LastPlayedDate?: string; PlayCount?: number };
}

const TICKS = 10_000_000;

export async function readJellyfin(
  http: Fetch,
  opts: { url: string; username: string; password: string; app: 'Jellyfin' | 'Emby' },
): Promise<HistoryEntry[]> {
  const base = normalizeAddress(opts.url);
  const device = `opex-${crypto.createHash('sha1').update(base).digest('hex').slice(0, 12)}`;
  const authHeader = `MediaBrowser Client="opex", Device="opex", DeviceId="${device}", Version="1.0"`;
  const auth = (await (
    await call(http, opts.app, `${base}/Users/AuthenticateByName`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Emby-Authorization': authHeader, Authorization: authHeader },
      body: JSON.stringify({ Username: opts.username, Pw: opts.password }),
    })
  ).json()) as { AccessToken?: string; User?: { Id?: string } };
  if (!auth.AccessToken || !auth.User?.Id) throw new HttpError(401, 'import_refused', `${opts.app} didn’t accept the sign-in`);
  const headers = { Accept: 'application/json', 'X-Emby-Token': auth.AccessToken, 'X-MediaBrowser-Token': auth.AccessToken };
  const userId = auth.User.Id;

  const page = async (query: string): Promise<JfItem[]> => {
    const out: JfItem[] = [];
    for (let start = 0; ; start += 1000) {
      const res = (await (
        await call(http, opts.app, `${base}/Users/${userId}/Items?Recursive=true&${query}&StartIndex=${start}&Limit=1000`, { headers }, 60_000)
      ).json()) as { Items?: JfItem[]; TotalRecordCount?: number };
      const got = res.Items ?? [];
      out.push(...got);
      if (got.length < 1000 || out.length >= (res.TotalRecordCount ?? out.length)) return out;
    }
  };
  const fields = 'Fields=ProviderIds,UserData,ProductionYear,RunTimeTicks';
  const seenIds = new Set<string>();
  const watched: JfItem[] = [];
  for (const filter of ['IsPlayed', 'IsResumable']) {
    for (const it of await page(`IncludeItemTypes=Movie,Episode&Filters=${filter}&${fields}`)) {
      if (!seenIds.has(it.Id)) {
        seenIds.add(it.Id);
        watched.push(it);
      }
    }
  }
  const series = new Map<string, JfItem>();
  if (watched.some((w) => w.Type === 'Episode')) for (const s of await page(`IncludeItemTypes=Series&${fields}`)) series.set(s.Id, s);

  const out: HistoryEntry[] = [];
  for (const it of watched) {
    const ud = it.UserData ?? {};
    const common = {
      watched: !!ud.Played,
      positionS: ud.Played ? 0 : (ud.PlaybackPositionTicks ?? 0) / TICKS,
      durationS: it.RunTimeTicks ? it.RunTimeTicks / TICKS : null,
      lastViewedAt: ud.LastPlayedDate ?? null,
    };
    if (!common.watched && common.positionS <= 0) continue;
    const ids = it.ProviderIds ?? {};
    if (it.Type === 'Movie') {
      out.push({ kind: 'movie', title: it.Name ?? '', year: it.ProductionYear ?? null, tmdbId: num(ids.Tmdb), imdbId: imdb(ids.Imdb), ...common });
    } else if (it.Type === 'Episode' && it.ParentIndexNumber != null && it.IndexNumber != null) {
      const s = it.SeriesId ? series.get(it.SeriesId) : undefined;
      const sids = s?.ProviderIds ?? {};
      out.push({
        kind: 'episode',
        title: it.Name ?? '',
        showTitle: s?.Name ?? it.SeriesName ?? '',
        showYear: s?.ProductionYear ?? null,
        showTmdbId: num(sids.Tmdb),
        showImdbId: imdb(sids.Imdb),
        showTvdbId: num(sids.Tvdb),
        season: it.ParentIndexNumber,
        episode: it.IndexNumber,
        ...common,
      });
    }
  }
  return out;
}

// ── Kodi ─────────────────────────────────────────────────────────────────

interface KodiResume {
  position?: number;
  total?: number;
}

/** Kodi's "2024-03-01 21:15:00" (local time) → ISO, or null. */
function kodiDate(s: unknown): string | null {
  if (typeof s !== 'string' || !s.trim()) return null;
  const d = new Date(s.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function readKodi(http: Fetch, opts: { url: string; username?: string; password?: string }): Promise<HistoryEntry[]> {
  const base = normalizeAddress(opts.url);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.username) headers.Authorization = `Basic ${Buffer.from(`${opts.username}:${opts.password ?? ''}`).toString('base64')}`;
  let id = 0;
  const rpc = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const body = (await (
      await call(http, 'Kodi', `${base}/jsonrpc`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }, 60_000)
    ).json()) as { result?: T; error?: { message?: string } };
    if (body.error) throw new HttpError(502, 'import_error', `Kodi: ${body.error.message ?? 'error'}`);
    return body.result as T;
  };

  const out: HistoryEntry[] = [];
  const state = (playcount: number | undefined, resume: KodiResume | undefined, lastplayed: unknown) => ({
    watched: (playcount ?? 0) > 0,
    positionS: (playcount ?? 0) > 0 ? 0 : (resume?.position ?? 0),
    durationS: resume?.total || null,
    lastViewedAt: kodiDate(lastplayed),
  });

  const movies = await rpc<{ movies?: { title: string; year?: number; playcount?: number; resume?: KodiResume; lastplayed?: string; uniqueid?: Record<string, string>; imdbnumber?: string }[] }>(
    'VideoLibrary.GetMovies',
    { properties: ['title', 'year', 'playcount', 'resume', 'lastplayed', 'uniqueid', 'imdbnumber'] },
  );
  for (const m of movies.movies ?? []) {
    const s = state(m.playcount, m.resume, m.lastplayed);
    if (!s.watched && s.positionS <= 0) continue;
    out.push({ kind: 'movie', title: m.title, year: m.year || null, tmdbId: num(m.uniqueid?.tmdb), imdbId: imdb(m.uniqueid?.imdb) ?? imdb(m.imdbnumber), ...s });
  }

  const shows = await rpc<{ tvshows?: { tvshowid: number; title: string; year?: number; uniqueid?: Record<string, string>; imdbnumber?: string }[] }>(
    'VideoLibrary.GetTVShows',
    { properties: ['title', 'year', 'uniqueid', 'imdbnumber'] },
  );
  const byId = new Map((shows.tvshows ?? []).map((s) => [s.tvshowid, s]));
  if (byId.size) {
    const eps = await rpc<{ episodes?: { tvshowid: number; title: string; showtitle?: string; season: number; episode: number; playcount?: number; resume?: KodiResume; lastplayed?: string }[] }>(
      'VideoLibrary.GetEpisodes',
      { properties: ['tvshowid', 'title', 'showtitle', 'season', 'episode', 'playcount', 'resume', 'lastplayed'] },
    );
    for (const e of eps.episodes ?? []) {
      const s = state(e.playcount, e.resume, e.lastplayed);
      if (!s.watched && s.positionS <= 0) continue;
      const show = byId.get(e.tvshowid);
      out.push({
        kind: 'episode',
        title: e.title,
        showTitle: show?.title ?? e.showtitle ?? '',
        showYear: show?.year || null,
        showTmdbId: num(show?.uniqueid?.tmdb),
        showImdbId: imdb(show?.uniqueid?.imdb),
        showTvdbId: num(show?.uniqueid?.tvdb) ?? num(show?.imdbnumber),
        season: e.season,
        episode: e.episode,
        ...s,
      });
    }
  }
  return out;
}

// ── A file ───────────────────────────────────────────────────────────────

/** RFC 4180-ish: commas, double-quoted fields with "" for a quote, CRLF or LF rows. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

const truthy = (v: string | undefined) => /^(1|true|yes|y|watched)$/i.test((v ?? '').trim());

/** CSV rows (with a header) → loose objects in the JSON entry shape. */
function csvToObjects(text: string): Record<string, unknown>[] {
  const [head, ...rows] = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!head) return [];
  const cols = head.map((h) => h.trim().replace(/[\s_-]+/g, '').toLowerCase());
  const at = (r: string[], name: string) => {
    const i = cols.indexOf(name.toLowerCase());
    return i >= 0 ? r[i]?.trim() : undefined;
  };
  return rows.map((r) => {
    const season = at(r, 'season');
    const kind = at(r, 'kind') || at(r, 'type') || (season ? 'episode' : 'movie');
    const n = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) : null);
    const base = {
      title: at(r, 'title') ?? at(r, 'episodetitle') ?? '',
      watched: truthy(at(r, 'watched')),
      positionS: n(at(r, 'positions')) ?? n(at(r, 'position')) ?? 0,
      durationS: n(at(r, 'durations')) ?? n(at(r, 'duration')),
      lastViewedAt: at(r, 'lastviewedat') || at(r, 'lastplayed') || at(r, 'watchedat') || null,
    };
    return /^(episode|show|tv)/i.test(kind)
      ? {
          kind: 'episode',
          ...base,
          showTitle: at(r, 'showtitle') ?? at(r, 'show') ?? at(r, 'series') ?? '',
          showYear: n(at(r, 'showyear')) ?? n(at(r, 'year')),
          showTmdbId: n(at(r, 'showtmdbid')) ?? n(at(r, 'tmdbid')),
          showImdbId: at(r, 'showimdbid') || at(r, 'imdbid') || null,
          showTvdbId: n(at(r, 'showtvdbid')) ?? n(at(r, 'tvdbid')),
          season: n(season) ?? 0,
          episode: n(at(r, 'episode')) ?? 0,
        }
      : { kind: 'movie', ...base, year: n(at(r, 'year')), tmdbId: n(at(r, 'tmdbid')), imdbId: at(r, 'imdbid') || null };
  });
}

/** A history file → entries opex understands, and how many rows it had to skip. */
export function parseHistoryFile(name: string, text: string): { entries: HistoryEntry[]; skipped: number } {
  let raw: unknown[];
  const t = text.trim();
  if (/\.json$/i.test(name) || t.startsWith('[') || t.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(t);
    } catch {
      throw new HttpError(400, 'bad_file', 'That file isn’t valid JSON');
    }
    raw = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { entries?: unknown })?.entries) ? (parsed as { entries: unknown[] }).entries : [];
  } else {
    raw = csvToObjects(text);
  }
  const entries: HistoryEntry[] = [];
  let skipped = 0;
  for (const r of raw) {
    const ok = historyEntrySchema.safeParse(r);
    if (ok.success && (ok.data.watched || ok.data.positionS > 0)) entries.push(ok.data);
    else skipped++;
  }
  if (!entries.length && !skipped) throw new HttpError(400, 'bad_file', 'Nothing to import in that file');
  return { entries, skipped };
}
