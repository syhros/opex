/**
 * Search over the `search_fts` FTS5 table (trigram tokenizer, diacritics removed).
 *
 * Rows: one per movie, show, episode and person. rowid = item id for items and
 * -person id for people, so a row can be replaced without scanning.
 *   title  = title (person: name)
 *   alt    = original title; for episodes also the show title
 *   people = top-billed cast + directors/creators
 *   genres = genres
 *
 * Matching (see `searchLibrary`), and what is guaranteed:
 *  1. Queries whose words are all 1–2 characters: a prefix match on the start of any
 *     word of the title (LIKE). "up" finds "Up" and "Look Up".
 *  2. Otherwise every word of 3+ characters must occur as a substring of some column
 *     (FTS5 trigram MATCH, words ANDed in any order); 1–2 character words must prefix
 *     a word of the title/alt. Exact substrings are always found ("bad" → Breaking Bad).
 *  3. When that yields fewer than 5 results, a typo-tolerant pass runs: candidates
 *     come from an OR of the query's trigrams ranked by bm25 (plus, when that finds
 *     nothing usable and the index has ≤ 50k rows, a scan of every title), and are
 *     re-scored word by word against title + alt. A query word matches a title word
 *     when it is a prefix/substring of it, within Damerau–Levenshtein distance 1
 *     (words of 3–7 letters) or 2 (8+ letters), or — vowel-dropped abbreviations —
 *     a subsequence of it with the same first letter and at least half its length.
 *     Every query word must match (one miss is allowed for queries of 3+ words).
 *     So "braking bad", "breakng bad", "braeking bad" and "brkng bad" all find
 *     "Breaking Bad"; people names get the same treatment ("brian cranston").
 */
import type { ItemSummary, PersonSummary, SearchResponse } from '@opex/shared';
import type { Ctx } from '../context';
import { loadItemSummaries } from '../dto/items';
import { IN_IDS, idsJson, loadImages, row, rows, run } from '../dto/queries';
import { viewerOf } from '../access/viewer';

type SearchCtx = Pick<Ctx, 'db' | 'settings'>;

const FEW_RESULTS = 5;
const FULL_SCAN_MAX_ROWS = 50_000;
const FUZZY_THRESHOLD = 0.6;

// ── Indexing ─────────────────────────────────────────────────────────────

interface IndexItemRow {
  id: number;
  kind: 'movie' | 'show' | 'season' | 'episode';
  title: string;
  originalTitle: string | null;
  genres: string | null;
  showId: number | null;
  showTitle: string | null;
}

function insertItems(ctx: Pick<Ctx, 'db'>, list: IndexItemRow[]): void {
  if (!list.length) return;
  const people = new Map<number, string[]>();
  for (const r of rows<{ itemId: number; name: string }>(
    ctx,
    `SELECT ip.item_id AS itemId, p.name FROM item_people ip JOIN people p ON p.id = ip.person_id
      WHERE ip.item_id IN ${IN_IDS}
        AND ((ip.kind = 'cast' AND ip.ord < 10) OR (ip.kind = 'crew' AND ip.job IN ('Director', 'Creator', 'Writer')))
      ORDER BY ip.item_id, ip.kind, ip.ord`,
    idsJson(list.map((r) => r.id)),
  )) {
    const arr = people.get(r.itemId);
    if (arr) {
      if (!arr.includes(r.name)) arr.push(r.name);
    } else people.set(r.itemId, [r.name]);
  }
  for (const r of list) {
    if (r.kind === 'season') continue;
    let genres: string[] = [];
    try {
      genres = r.genres ? (JSON.parse(r.genres) as string[]) : [];
    } catch {
      genres = [];
    }
    const alt = [r.originalTitle && r.originalTitle !== r.title ? r.originalTitle : null, r.kind === 'episode' ? r.showTitle : null]
      .filter(Boolean)
      .join(' · ');
    run(
      ctx,
      `INSERT INTO search_fts (rowid, kind, ref_id, title, alt, people, genres) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      r.id,
      r.kind,
      r.id,
      r.title,
      alt,
      (people.get(r.id) ?? []).join(' · '),
      genres.join(' · '),
    );
  }
}

const ITEM_INDEX_SQL = `SELECT i.id, i.kind, i.title, i.original_title AS originalTitle, i.genres, i.show_id AS showId,
                               s.title AS showTitle
                          FROM items i LEFT JOIN items s ON s.id = i.show_id`;

/**
 * Rebuild FTS rows for the given items. Seasons are ignored; reindexing a show also
 * refreshes its episodes (their alt column carries the show title). Deleted ids
 * simply lose their rows.
 */
export function reindexItems(ctx: Pick<Ctx, 'db'>, itemIds: number[]): void {
  if (!itemIds.length) return;
  ctx.db.$client.transaction(() => {
    const shows = rows<{ id: number }>(ctx, `SELECT id FROM items WHERE kind = 'show' AND id IN ${IN_IDS}`, idsJson(itemIds));
    const episodeIds = shows.length
      ? rows<{ id: number }>(ctx, `SELECT id FROM items WHERE kind = 'episode' AND show_id IN ${IN_IDS}`, idsJson(shows.map((s) => s.id))).map(
          (r) => r.id,
        )
      : [];
    const all = [...new Set([...itemIds, ...episodeIds])].filter((id) => id > 0);
    run(ctx, `DELETE FROM search_fts WHERE rowid IN ${IN_IDS}`, idsJson(all));
    insertItems(ctx, rows<IndexItemRow>(ctx, `${ITEM_INDEX_SQL} WHERE i.id IN ${IN_IDS}`, idsJson(all)));
  })();
}

function insertPeople(ctx: Pick<Ctx, 'db'>, list: { id: number; name: string; knownFor: string | null }[]): void {
  for (const p of list) {
    run(
      ctx,
      `INSERT INTO search_fts (rowid, kind, ref_id, title, alt, people, genres) VALUES (?, 'person', ?, ?, '', '', '')`,
      -p.id,
      p.id,
      p.name,
    );
  }
}

/** Rebuild FTS rows for the given people. */
export function reindexPeople(ctx: Pick<Ctx, 'db'>, personIds: number[]): void {
  if (!personIds.length) return;
  ctx.db.$client.transaction(() => {
    run(ctx, `DELETE FROM search_fts WHERE rowid IN ${IN_IDS}`, idsJson(personIds.map((id) => -id)));
    insertPeople(
      ctx,
      rows<{ id: number; name: string; knownFor: string | null }>(
        ctx,
        `SELECT id, name, known_for AS knownFor FROM people WHERE id IN ${IN_IDS}`,
        idsJson(personIds),
      ),
    );
  })();
}

/** Full rebuild of the search index. */
export function rebuildSearchIndex(ctx: Pick<Ctx, 'db'>): { items: number; people: number } {
  let itemsCount = 0;
  let peopleCount = 0;
  ctx.db.$client.transaction(() => {
    run(ctx, `DELETE FROM search_fts`);
    const list = rows<IndexItemRow>(ctx, `${ITEM_INDEX_SQL} WHERE i.kind IN ('movie', 'show', 'episode')`);
    for (let i = 0; i < list.length; i += 2000) insertItems(ctx, list.slice(i, i + 2000));
    itemsCount = list.length;
    const ppl = rows<{ id: number; name: string; knownFor: string | null }>(ctx, `SELECT id, name, known_for AS knownFor FROM people`);
    insertPeople(ctx, ppl);
    peopleCount = ppl.length;
  })();
  return { items: itemsCount, people: peopleCount };
}

/** Rebuild when the index is empty but the library isn't (first boot, restored backup). */
export function ensureSearchIndex(ctx: Pick<Ctx, 'db' | 'log'>): void {
  const has = row<{ n: number }>(ctx, `SELECT count(*) AS n FROM search_fts`)?.n ?? 0;
  if (has > 0) return;
  const content = row<{ n: number }>(ctx, `SELECT (SELECT count(*) FROM items) + (SELECT count(*) FROM people) AS n`)?.n ?? 0;
  if (content === 0) return;
  const r = rebuildSearchIndex(ctx);
  ctx.log.info(r, 'search index rebuilt');
}

// ── Text helpers ─────────────────────────────────────────────────────────

/** Lowercase, strip diacritics, punctuation → spaces. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const words = (s: string): string[] => normalizeText(s).split(' ').filter(Boolean);

function trigrams(word: string): string[] {
  if (word.length <= 3) return [word];
  const out: string[] = [];
  for (let i = 0; i + 3 <= word.length; i++) out.push(word.slice(i, i + 3));
  return out;
}

/** Optimal string alignment distance (Damerau–Levenshtein with adjacent transpositions). */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

function isSubsequence(needle: string, hay: string): boolean {
  let j = 0;
  for (let i = 0; i < hay.length && j < needle.length; i++) if (hay[i] === needle[j]) j++;
  return j === needle.length;
}

function tokenScore(tok: string, word: string): number {
  if (tok === word) return 1;
  if (word.startsWith(tok)) return 0.95;
  if (tok.length >= 3 && word.includes(tok)) return 0.85;
  const len = Math.max(tok.length, word.length);
  const maxD = len >= 8 ? 2 : len >= 3 ? 1 : 0;
  if (maxD > 0) {
    const d = editDistance(tok, word, maxD);
    if (d <= maxD) return d === 1 ? 0.8 : 0.7;
    // A typo inside a prefix ("breakin" → "breaking bad" typed partially).
    if (tok.length >= 4 && word.length > tok.length && editDistance(tok, word.slice(0, tok.length), 1) <= 1) return 0.65;
  }
  if (tok.length >= 3 && tok[0] === word[0] && tok.length * 2 >= word.length && isSubsequence(tok, word)) return 0.65;
  return 0;
}

/** Word-by-word fuzzy similarity (0..1) of a query against a text. */
export function fuzzyScore(queryWords: string[], text: string): number {
  const ws = words(text);
  if (!ws.length || !queryWords.length) return 0;
  let sum = 0;
  let misses = 0;
  for (const tok of queryWords) {
    let best = 0;
    for (const w of ws) {
      const s = tokenScore(tok, w);
      if (s > best) best = s;
      if (best === 1) break;
    }
    if (best === 0) misses++;
    sum += best;
  }
  if (misses > (queryWords.length >= 3 ? 1 : 0)) return 0;
  return sum / queryWords.length;
}

// ── Querying ─────────────────────────────────────────────────────────────

interface FtsRow {
  rowid: number;
  kind: 'movie' | 'show' | 'episode' | 'person';
  refId: number;
  title: string;
  alt: string;
  rank?: number;
}

interface Hit extends FtsRow {
  score: number;
}

const ftsQuote = (s: string) => `"${s.replace(/"/g, '""')}"`;
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

function prefixOfAWord(tok: string, text: string): boolean {
  return words(text).some((w) => w.startsWith(tok));
}

function collectHits(ctx: Pick<Ctx, 'db'>, q: string): Hit[] {
  const qWords = words(q);
  if (!qWords.length) return [];
  const qNorm = qWords.join(' ');
  const hits = new Map<number, Hit>();
  const add = (r: FtsRow, score: number) => {
    const cur = hits.get(r.rowid);
    if (!cur || cur.score < score) hits.set(r.rowid, { ...r, score });
  };
  const titleBoost = (r: FtsRow) => {
    const t = normalizeText(r.title);
    return t === qNorm ? 1 : t.startsWith(qNorm) ? 0.5 : 0;
  };

  const long = qWords.filter((w) => w.length >= 3);
  const short = qWords.filter((w) => w.length < 3);

  if (!long.length) {
    // 1–2 char words only: prefix of a title word.
    const first = short[0]!;
    const cands = rows<FtsRow>(
      ctx,
      `SELECT rowid, kind, ref_id AS refId, title, alt FROM search_fts
        WHERE title LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' LIMIT 2000`,
      `${likeEscape(first)}%`,
      `% ${likeEscape(first)}%`,
    );
    for (const r of cands) {
      if (short.every((t) => prefixOfAWord(t, r.title))) add(r, 2 + titleBoost(r) + (normalizeText(r.title).startsWith(first) ? 0.25 : 0));
    }
    return [...hits.values()];
  }

  // Phase 1: every 3+ char word is a substring of some column.
  const exact = rows<FtsRow>(
    ctx,
    `SELECT rowid, kind, ref_id AS refId, title, alt, bm25(search_fts, 0, 0, 10, 5, 2, 1) AS rank
       FROM search_fts WHERE search_fts MATCH ? ORDER BY rank LIMIT 2000`,
    `{title alt people genres} : (${long.map(ftsQuote).join(' AND ')})`,
  );
  exact.forEach((r, i) => {
    if (short.length && !short.every((t) => prefixOfAWord(t, `${r.title} ${r.alt}`))) return;
    // Exact hits outrank fuzzy ones (score ≥ 2); bm25 order breaks ties.
    add(r, 2 + titleBoost(r) + 0.5 * (1 - i / Math.max(1, exact.length)));
  });
  if (hits.size >= FEW_RESULTS) return [...hits.values()];

  // Phase 2: OR of trigrams, ranked by bm25, re-scored by word similarity.
  const grams = [...new Set(long.flatMap(trigrams))];
  const fuzzyRows = rows<FtsRow>(
    ctx,
    `SELECT rowid, kind, ref_id AS refId, title, alt, bm25(search_fts, 0, 0, 10, 5, 0, 0) AS rank
       FROM search_fts WHERE search_fts MATCH ? ORDER BY rank LIMIT 500`,
    `{title alt} : (${grams.map(ftsQuote).join(' OR ')})`,
  );
  let fuzzyFound = 0;
  const scoreRow = (r: FtsRow) => {
    const s = Math.max(fuzzyScore(qWords, r.title), fuzzyScore(qWords, `${r.title} ${r.alt}`) * 0.95);
    if (s >= FUZZY_THRESHOLD) {
      add(r, s);
      fuzzyFound++;
    }
  };
  fuzzyRows.forEach(scoreRow);

  // Phase 3: nothing shares enough trigrams — scan titles when the index is small. People are
  // left out: they are most of the index, and a query that matches nothing (the common case
  // while typing) would otherwise fuzzy-compare every one of them on each keystroke.
  if (hits.size === 0 && fuzzyFound === 0) {
    const n = row<{ n: number }>(ctx, `SELECT count(*) AS n FROM search_fts WHERE kind != 'person'`)?.n ?? 0;
    if (n <= FULL_SCAN_MAX_ROWS) {
      for (const r of rows<FtsRow>(ctx, `SELECT rowid, kind, ref_id AS refId, title, alt FROM search_fts WHERE kind != 'person'`)) scoreRow(r);
    }
  }
  return [...hits.values()];
}

export type SearchType = 'all' | 'films' | 'tv' | 'episodes' | 'people';

/** Grouped, typo-tolerant search. Counts cover every group; items only the requested type. */
export function searchLibrary(ctx: SearchCtx, userId: number, query: string, type: SearchType, limit: number): SearchResponse {
  const empty: SearchResponse = {
    query,
    films: [],
    shows: [],
    episodes: [],
    people: [],
    counts: { films: 0, shows: 0, episodes: 0, people: 0 },
  };
  if (!normalizeText(query)) return empty;
  const hits = collectHits(ctx, query).sort((a, b) => b.score - a.score || (a.rank ?? 0) - (b.rank ?? 0) || a.title.localeCompare(b.title));

  const itemHits = hits.filter((h) => h.kind !== 'person');
  const visible = viewerOf(ctx, userId).visible(itemHits.map((h) => h.refId));
  const group = (kind: FtsRow['kind']) => itemHits.filter((h) => h.kind === kind && visible.has(h.refId)).map((h) => h.refId);
  const films = group('movie');
  const shows = group('show');
  const episodes = group('episode');

  const personHits = hits.filter((h) => h.kind === 'person').map((h) => h.refId);
  const credited = new Set(
    rows<{ id: number }>(
      ctx,
      `SELECT DISTINCT person_id AS id FROM item_people WHERE person_id IN ${IN_IDS}`,
      idsJson(personHits),
    ).map((r) => r.id),
  );
  const people = personHits.filter((id) => credited.has(id));

  const want = (t: SearchType) => type === 'all' || type === t;
  const pick = (ids: number[], t: SearchType) => (want(t) ? ids.slice(0, limit) : []);
  const filmIds = pick(films, 'films');
  const showIds = pick(shows, 'tv');
  const episodeIds = pick(episodes, 'episodes');
  const personIds = pick(people, 'people');

  const summaries = loadItemSummaries(ctx, userId, [...filmIds, ...showIds, ...episodeIds]);
  const inOrder = (ids: number[]) => ids.map((id) => summaries.get(id)).filter((x): x is ItemSummary => !!x);

  return {
    query,
    films: inOrder(filmIds),
    shows: inOrder(showIds),
    episodes: inOrder(episodeIds),
    people: loadPersonSummaries(ctx, personIds),
    counts: { films: films.length, shows: shows.length, episodes: episodes.length, people: people.length },
  };
}

export function loadPersonSummaries(ctx: Pick<Ctx, 'db'>, ids: number[]): PersonSummary[] {
  if (!ids.length) return [];
  const list = rows<{ id: number; name: string; profileId: number | null; knownFor: string | null }>(
    ctx,
    `SELECT id, name, profile_image_id AS profileId, known_for AS knownFor FROM people WHERE id IN ${IN_IDS}`,
    idsJson(ids),
  );
  const imgs = loadImages(ctx, list.map((p) => p.profileId));
  const byId = new Map(list.map((p) => [p.id, p]));
  return ids
    .map((id) => byId.get(id))
    .filter((p): p is NonNullable<typeof p> => !!p)
    .map((p) => ({ id: p.id, name: p.name, profile: p.profileId ? (imgs.get(p.profileId) ?? null) : null, knownFor: p.knownFor }));
}
