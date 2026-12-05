/**
 * Subtitle auto-sync benchmark, on real files. Read-only: the database is opened read-only and
 * media files are only read.
 *
 *   pnpm --filter @opex/server bench:subsync --db E:/opex/data/opex.db [--limit 24] [--ffmpeg path] [--variants ABCDEHI]
 *
 * One file per show or film is picked, with an embedded English text subtitle track (assumed
 * to be timed right: a track that isn't shows up as every variant agreeing on the same shift). At two points in each file the cues are put out
 * of step by known amounts (a delay either way, a delay with the 25 ↔ 23.976 fps drift, and no
 * change at all) and every method variant has to find the right timing back. A result counts
 * as right within 0.25 s at the right speed. "Gave up" is a result under MIN_CONFIDENCE, which
 * the player doesn't apply.
 *
 * Variants (each adds one step to the one before):
 *   A  all channels mixed down, one loudness threshold, one stretch, cue boxes only
 *   B  centre channel only (where 5.1/7.1 mixes put dialogue)
 *   C  speech levels from the surrounding 30 s
 *   D  three stretches spread through the file
 *   E  also score speech starts against cue starts, then settle the exact shift on the speech
 *      alone within a second of that (what ships: DEFAULT_METHOD)
 *   F, G  E with the WebRTC speech detector (libfvad) instead of loudness, in its "aggressive"
 *         and "very aggressive" modes. Only with --fvad <path to @echogarden/fvad-wasm's fvad.js>:
 *         it isn't a dependency unless it earns its place here (on 24 films it didn't).
 *   H  C plus speech starts, one stretch (no settling step)
 *   I  E without the settling step
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import {
  DEFAULT_METHOD,
  MIN_CONFIDENCE,
  decodeSpeechBand,
  embeddedCues,
  hasCentre,
  planWindows,
  RATE,
  setShortRuns,
  runSync,
  type SyncMethod,
} from '../src/playback/subsync';

const args = process.argv.slice(2);
const arg = (name: string, fallback?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const dbPath = arg('db');
if (!dbPath) {
  console.error('usage: bench:subsync --db <opex.db> [--limit N] [--ffmpeg path] [--variants ABCDEH]');
  process.exit(2);
}
const limit = Number(arg('limit', '24'));
const ffmpeg = arg('ffmpeg', process.env.OPEX_FFMPEG ?? path.resolve('../desktop/vendor/ffmpeg/ffmpeg' + (process.platform === 'win32' ? '.exe' : '')))!;
const fvadPath = arg('fvad');
const only = arg('variants', fvadPath ? 'ABCDEFG' : 'ABCDE')!;

/** libfvad's verdict for every 10 ms frame, with the same gap closing as the loudness detector. */
async function webrtcDetector(mode: number): Promise<(pcm: Int16Array) => Uint8Array> {
  const load = (await import(pathToFileURL(fvadPath!).href)).default as () => Promise<{
    _fvad_new(): number;
    _fvad_set_mode(h: number, m: number): number;
    _fvad_set_sample_rate(h: number, r: number): number;
    _fvad_process(h: number, p: number, n: number): number;
    _fvad_reset(h: number): void;
    _malloc(n: number): number;
    HEAP16: Int16Array;
  }>;
  const m = await load();
  const h = m._fvad_new();
  m._fvad_set_mode(h, mode);
  m._fvad_set_sample_rate(h, RATE);
  const FRAME = RATE / 100;
  const buf = m._malloc(FRAME * 2);
  return (pcm) => {
    m._fvad_reset(h);
    m._fvad_set_mode(h, mode);
    m._fvad_set_sample_rate(h, RATE);
    const n = Math.floor(pcm.length / FRAME);
    const out = new Uint8Array(n);
    for (let f = 0; f < n; f++) {
      m.HEAP16.set(pcm.subarray(f * FRAME, f * FRAME + FRAME), buf >> 1);
      out[f] = m._fvad_process(h, buf, FRAME) === 1 ? 1 : 0;
    }
    setShortRuns(out, 0, 30, 1);
    setShortRuns(out, 1, 10, 0);
    return out;
  };
}

const VARIANTS: Record<string, SyncMethod> = {
  A: { centre: false, localLevels: false, windows: 1, onsets: false },
  B: { centre: true, localLevels: false, windows: 1, onsets: false },
  C: { centre: true, localLevels: true, windows: 1, onsets: false },
  D: { centre: true, localLevels: true, windows: 3, onsets: false },
  E: DEFAULT_METHOD,
  H: { centre: true, localLevels: true, windows: 1, onsets: true },
  I: { ...DEFAULT_METHOD, refine: false },
};
if (fvadPath) {
  VARIANTS.F = { ...DEFAULT_METHOD, detect: await webrtcDetector(2) };
  VARIANTS.G = { ...DEFAULT_METHOD, detect: await webrtcDetector(3) };
}

/** Cues as stored = (true − offset) / speed, so the player's fix is shown = cue × speed + offset. */
const CASES = [
  { offset: 0, speed: 1 },
  { offset: 3.4, speed: 1 },
  { offset: -7.8, speed: 1 },
  { offset: 1.2, speed: 25 / (24000 / 1001) },
];

interface Pick {
  id: number;
  path: string;
  duration: number;
  sidx: number;
  codec: string;
  aidx: number;
  channels: number | null;
  layout: string | null;
  name: string;
}

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const picks = db
  .prepare(
    `SELECT f.id, f.path, f.duration, s.idx AS sidx, s.codec, MIN(a.idx) AS aidx, a.channels, a.channel_layout AS layout,
            COALESCE(show.title, i.title) AS name
       FROM media_files f
       JOIN items i ON i.id = f.item_id
       LEFT JOIN items show ON show.id = i.show_id
       JOIN media_streams s ON s.file_id = f.id AND s.type = 'subtitle' AND s.external_path IS NULL
            AND s.codec IN ('subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text')
            AND s.language IN ('en', 'eng') AND s.is_forced = 0
       JOIN media_streams a ON a.file_id = f.id AND a.type = 'audio'
      WHERE f.missing_since IS NULL AND f.duration > 900
      GROUP BY COALESCE(i.show_id, i.id)
      ORDER BY f.id
      LIMIT ?`,
  )
  .all(limit) as Pick[];
db.close();

type Tally = { right: number; near: number; wrong: number; gaveUp: number };
const tally: Record<string, Tally> = {};
const startedAt = Date.now();

for (const f of picks) {
  if (!fs.existsSync(f.path)) {
    console.log(`${f.id} ${f.name}: missing, skipped`);
    continue;
  }
  // Decoded audio and read cues are shared by every variant and case.
  const audio = new Map<string, Promise<Int16Array>>();
  const decode = (fromS: number, durS: number, centre: boolean) => {
    const k = `${fromS}:${durS}:${centre}`;
    if (!audio.has(k)) audio.set(k, decodeSpeechBand(ffmpeg, f.path, f.aidx, fromS, durS, centre));
    return audio.get(k)!;
  };
  // The real cues around every stretch any variant listens to (with room for the shifts).
  const around = [0.3, 0.65].flatMap((frac) => [1, 3].flatMap((n) => planWindows(f.duration * frac, f.duration, n)));
  let realCues: Promise<[number, number][]> | null = null;
  const trueCues = () =>
    (realCues ??= Promise.all(around.map((w) => embeddedCues(ffmpeg, f.path, f.sidx, w.fromS - 200, w.fromS + w.durS + 200))).then((parts) => {
      const seen = new Map<string, [number, number]>();
      for (const c of parts.flat()) seen.set(`${c[0]}:${c[1]}`, c);
      return [...seen.values()].sort((x, y) => x[0] - y[0]);
    }));

  for (const frac of [0.3, 0.65]) {
    const line: string[] = [];
    try {
      for (const c of CASES) {
        const cues = async (ranges: [number, number][]) =>
          (await trueCues())
            .map(([a, b]): [number, number] => [(a - c.offset) / c.speed, (b - c.offset) / c.speed])
            .filter(([a, b]) => ranges.some(([from, to]) => b > from && a < to));
        const marks: string[] = [];
        for (const v of only) {
          const method = VARIANTS[v];
          if (!method) continue;
          const r = await runSync({ decode, cues, centre: hasCentre(f.layout, f.channels), codec: f.codec }, f.duration * frac, f.duration, method);
          const t = (tally[v] ??= { right: 0, near: 0, wrong: 0, gaveUp: 0 });
          const speedOk = Math.abs((r.speed ?? 1) - c.speed) < 0.001;
          const err = Math.abs(r.offsetS - c.offset);
          let mark: string;
          if (r.confidence < MIN_CONFIDENCE) {
            t.gaveUp++;
            mark = '·';
          } else if (speedOk && err <= 0.25) {
            t.right++;
            mark = '✓';
          } else if (speedOk && err <= 1) {
            t.near++;
            mark = '~';
          } else {
            t.wrong++;
            mark = '✗';
          }
          marks.push(`${v}${mark}`);
        }
        line.push(`${c.offset >= 0 ? '+' : ''}${c.offset}${c.speed !== 1 ? '@drift' : ''} ${marks.join('')}`);
      }
      console.log(`${f.id} ${f.name.slice(0, 28).padEnd(28)} ${Math.round(frac * 100)}%  ${line.join('   ')}`);
    } catch (e) {
      console.log(`${f.id} ${f.name}: error ${(e as Error).message.slice(0, 120)}`);
    }
  }
}

console.log(`\n${picks.length} files, ${Math.round((Date.now() - startedAt) / 1000)} s`);
console.log('variant  right (±0.25 s)  0.25–1 s  wrong  gave up');
for (const v of only) {
  const t = tally[v];
  if (!t) continue;
  const n = t.right + t.near + t.wrong + t.gaveUp;
  const pct = (x: number) => `${x} (${Math.round((100 * x) / n)}%)`;
  console.log(`${v}        ${pct(t.right).padEnd(17)}${String(t.near).padEnd(10)}${String(t.wrong).padEnd(7)}${pct(t.gaveUp)}`);
}
