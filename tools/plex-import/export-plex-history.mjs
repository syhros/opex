#!/usr/bin/env node
/**
 * Export watch state (watched / resume position) from a Plex Media Server database as JSON
 * for opex's POST /api/admin/import/history.
 *
 *   node tools/plex-import/export-plex-history.mjs <path to com.plexapp.plugins.library.db> [accountId=1] > history.json
 *
 * Work on a COPY of the database (with its -wal/-shm files): Plex keeps the live one open.
 * Windows: %LOCALAPPDATA%\Plex Media Server\Plug-in Support\Databases\
 * Read-only; nothing is written to the Plex database.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const dbPath = process.argv[2];
const accountId = Number(process.argv[3] ?? 1);
if (!dbPath) {
  console.error('usage: export-plex-history.mjs <plex library .db> [accountId]');
  process.exit(2);
}
// better-sqlite3 comes from the opex server package.
const req = createRequire(path.join(__dirname, '../../apps/server/package.json'));
const Database = req('better-sqlite3');
const db = new Database(dbPath, { readonly: true, fileMustExist: true });

/** External ids (tmdb/imdb/tvdb) per metadata item, from Plex's guid tags (tag_type 314). */
const ids = new Map();
for (const r of db
  .prepare(`SELECT tg.metadata_item_id AS id, t.tag AS tag FROM taggings tg JOIN tags t ON t.id = tg.tag_id WHERE t.tag_type = 314`)
  .all()) {
  const m = /^(tmdb|imdb|tvdb):\/\/(.+)$/.exec(r.tag);
  if (!m) continue;
  const o = ids.get(r.id) ?? {};
  o[m[1]] = m[2];
  ids.set(r.id, o);
}

const items = db.prepare(`SELECT id, guid, metadata_type AS type, title, year, "index" AS idx, parent_id AS parentId, duration FROM metadata_items`).all();
const byGuid = new Map();
const byId = new Map();
for (const it of items) {
  byId.set(it.id, it);
  if (it.guid && !byGuid.has(it.guid)) byGuid.set(it.guid, it);
}

const settings = db
  .prepare(`SELECT guid, view_offset AS offset, view_count AS count, last_viewed_at AS at FROM metadata_item_settings WHERE account_id = ? AND (view_count > 0 OR view_offset > 0)`)
  .all(accountId);

const out = [];
for (const s of settings) {
  const it = byGuid.get(s.guid);
  if (!it || (it.type !== 1 && it.type !== 4)) continue; // films and episodes only
  const base = {
    watched: (s.count ?? 0) > 0 && !(s.offset > 0),
    positionS: s.offset > 0 ? Math.round(s.offset / 1000) : 0,
    durationS: it.duration ? Math.round(it.duration / 1000) : null,
    lastViewedAt: s.at ? new Date(s.at * 1000).toISOString() : null,
  };
  if (it.type === 1) {
    const x = ids.get(it.id) ?? {};
    out.push({ kind: 'movie', title: it.title, year: it.year ?? null, tmdbId: x.tmdb ? Number(x.tmdb) : null, imdbId: x.imdb ?? null, ...base });
  } else {
    const season = byId.get(it.parentId);
    const show = season ? byId.get(season.parentId) : undefined;
    if (!season || !show) continue;
    const x = ids.get(show.id) ?? {};
    out.push({
      kind: 'episode',
      title: it.title,
      showTitle: show.title,
      showYear: show.year ?? null,
      showTmdbId: x.tmdb ? Number(x.tmdb) : null,
      showImdbId: x.imdb ?? null,
      showTvdbId: x.tvdb ? Number(x.tvdb) : null,
      season: season.idx,
      episode: it.idx,
      ...base,
    });
  }
}
process.stdout.write(JSON.stringify({ source: 'plex', entries: out }, null, 1));
console.error(`exported ${out.length} entries (${out.filter((e) => e.kind === 'movie').length} films, ${out.filter((e) => e.kind === 'episode').length} episodes)`);
