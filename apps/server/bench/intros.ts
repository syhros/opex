/**
 * Intro and credits detection on a real library, read-only: prints are read into memory, nothing is written.
 *
 *   pnpm --filter @opex/server bench:intros --db E:/opex/data/opex.db --show "Good Doctor" [--show Loki] [--episodes 5] [--ffmpeg path]
 *
 * For each show: the first `--episodes` episodes of its first two seasons. Prints how long each read took,
 * what the library has stored now (from the old detection), and what the new detection finds.
 */
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { Ctx } from '../src/context';
import * as schema from '../src/db/schema';
import { creditsFromPrints, episodeFiles, introFromPrints, type EpisodeFile } from '../src/library/intro';
import { partSpan, readPrints, type PrintPart, type Prints } from '../src/library/prints';

const args = process.argv.slice(2);
const arg = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const all = (name: string) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]!] : []));
const dbPath = arg('db');
const shows = all('show');
if (!dbPath || !shows.length) {
  console.error('usage: bench:intros --db <opex.db> --show <title> [--show <title>…] [--episodes 5] [--ffmpeg path]');
  process.exit(1);
}
const perSeason = Number(arg('episodes', '5'));
const ffmpeg = arg('ffmpeg', process.env.OPEX_FFMPEG ?? path.resolve('../desktop/vendor/ffmpeg/ffmpeg' + (process.platform === 'win32' ? '.exe' : '')))!;

const sqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
const ctx = { db: drizzle(sqlite, { schema }) } as unknown as Ctx;

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const range = (m: { start: number; end?: number; source?: string } | null) =>
  !m ? '—' : `${clock(m.start)}${m.end !== undefined ? `–${clock(m.end)}` : ''}${m.source ? ` ${m.source}` : ''}`;

let readS = 0;
let readCount = 0;
let mediaS = 0;
for (const title of shows) {
  const show = sqlite.prepare(`SELECT id, title FROM items WHERE kind = 'show' AND title LIKE ? ORDER BY length(title) LIMIT 1`).get(`%${title}%`) as { id: number; title: string } | undefined;
  if (!show) {
    console.log(`\n${title}: no such show`);
    continue;
  }
  const every = episodeFiles(ctx, { showId: show.id });
  const seasons = [...new Set(every.map((e) => e.season))].filter((s) => s > 0).slice(0, 2);
  const eps: EpisodeFile[] = seasons.flatMap((s) => every.filter((e) => e.season === s).slice(0, perSeason));
  const stored = new Map(
    (sqlite.prepare(`SELECT f.id, f.intro, f.credits FROM media_files f JOIN items e ON e.id = f.item_id WHERE e.show_id = ?`).all(show.id) as { id: number; intro: string | null; credits: string | null }[]).map((r) => [
      r.id,
      { intro: r.intro ? JSON.parse(r.intro) : null, credits: r.credits ? JSON.parse(r.credits) : null },
    ]),
  );
  console.log(`\n${show.title} (${eps.length} of ${every.length} episodes)`);
  const cache = new Map<string, Prints | null>();
  for (const e of eps) {
    for (const part of ['head', 'tail'] as PrintPart[]) {
      const span = partSpan(part, e.duration);
      const t = performance.now();
      const p = await readPrints(ffmpeg, e.path, span, { audio: e.hasAudio, video: e.hasVideo }, new AbortController().signal).catch((err: Error) => {
        console.log(`  ${path.basename(e.path)} ${part}: ${err.message.split('\n')[0]}`);
        return null;
      });
      const took = (performance.now() - t) / 1000;
      readS += took;
      mediaS += span.durS;
      readCount++;
      cache.set(`${e.id}:${part}`, p && (p.audio || p.video) ? p : null);
      if (part === 'head') process.stdout.write(`  read ${path.basename(e.path).slice(0, 40)} head ${took.toFixed(1)} s`);
      else process.stdout.write(`, tail ${took.toFixed(1)} s\n`);
    }
  }
  const prints = (id: number, part: PrintPart) => cache.get(`${id}:${part}`) ?? null;
  console.log(`  ${'episode'.padEnd(10)} ${'intro before'.padEnd(22)} ${'intro now'.padEnd(26)} ${'credits now'.padEnd(20)} length`);
  eps.forEach((e, i) => {
    const before = stored.get(e.id)?.intro ?? null;
    const intro = introFromPrints(eps, i, prints);
    const credits = creditsFromPrints(eps, i, prints);
    const n = every.indexOf(e);
    const label = `S${e.season}E${String(n + 1 - every.findIndex((x) => x.season === e.season)).padStart(2, '0')}`;
    console.log(`  ${label.padEnd(10)} ${range(before).padEnd(22)} ${range(intro).padEnd(26)} ${range(credits).padEnd(20)} ${clock(e.duration)}`);
  });
}
console.log(`\n${readCount} reads, ${(readS / Math.max(1, readCount)).toFixed(1)} s each on average, ${(mediaS / Math.max(1, readS)).toFixed(0)}× real time`);
sqlite.close();
