/**
 * Generates the synthetic fixture media set described in tools/fixtures/SPEC.md,
 * then verifies every file with ffprobe and fails loudly on any deviation.
 *
 *   pnpm --filter @opex/tools fixtures            # build missing files, verify all
 *   pnpm --filter @opex/tools fixtures --force    # rebuild everything
 *   pnpm --filter @opex/tools fixtures --verify   # verify only
 *   pnpm --filter @opex/tools fixtures --jobs 2   # limit parallel ffmpeg jobs
 *
 * Env: FIXTURES_DIR (output root), FFMPEG_PATH / FFPROBE_PATH.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findFfmpeg, findFfprobe, isAvailable, listEncoders, run } from './ffmpeg';
import {
  type AudioSpec,
  FIXTURES,
  type Layout,
  type MediaFixture,
  type SidecarFixture,
  type SubSpec,
} from './manifest';
import { writeSup } from './pgs';
import { toAss, toFfmetadata, toSrt } from './text';
import { encodeTrueHd71, sineChannels } from './truehd';
import { formatTable, verifyFixtures } from './verify';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MASTER_DISPLAY = 'G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)';

interface Encoders {
  h264: string;
  hevc: string;
  av1: string;
}

interface Ctx {
  root: string;
  ffmpeg: string;
  enc: Encoders;
  force: boolean;
  workRoot: string;
}

// --- audio tones -----------------------------------------------------------

/** Distinct frequencies per channel (LFE gets a low tone); `track` shifts the set. */
function toneFrequencies(layout: Layout, track: number): number[] {
  const shift = 2 ** ((track * 2) / 12); // two semitones per track
  const base: Record<Layout, number[]> = {
    stereo: [440, 554],
    '5.1': [330, 392, 494, 55, 587, 659],
    '7.1': [220, 247, 262, 60, 294, 330, 349, 392],
  };
  return base[layout].map((f, i) =>
    layout !== 'stereo' && i === 3 ? f : Math.round(f * shift * 10) / 10,
  );
}

function aevalsrc(layout: Layout, track: number, duration: number): string {
  const exprs = toneFrequencies(layout, track)
    .map((f) => `0.1*sin(2*PI*${f}*t)`)
    .join('|');
  return `aevalsrc=exprs=${exprs}:s=48000:d=${duration}:c=${layout}`;
}

// --- per-codec argument builders ----------------------------------------------

function videoArgs(fx: MediaFixture, enc: Encoders): string[] {
  const gop = ['-g', '48', '-keyint_min', '48'];
  switch (fx.video.codec) {
    case 'h264':
      return [
        '-c:v',
        enc.h264,
        '-preset',
        'veryfast',
        '-crf',
        '23',
        '-pix_fmt',
        'yuv420p',
        '-profile:v',
        'high',
        ...gop,
        '-sc_threshold',
        '0',
      ];
    case 'hevc': {
      const color = [
        '-color_primaries',
        'bt2020',
        '-color_trc',
        'smpte2084',
        '-colorspace',
        'bt2020nc',
        '-color_range',
        'tv',
      ];
      if (enc.hevc === 'libx265') {
        const x265 = [
          'hdr10=1',
          'repeat-headers=1',
          'colorprim=bt2020',
          'transfer=smpte2084',
          'colormatrix=bt2020nc',
          `master-display=${MASTER_DISPLAY}`,
          'max-cll=1000,400',
          'keyint=48',
          'min-keyint=48',
          'scenecut=0',
          'log-level=error',
        ].join(':');
        return [
          '-c:v',
          'libx265',
          '-preset',
          'ultrafast',
          '-crf',
          '28',
          '-pix_fmt',
          'yuv420p10le',
          '-profile:v',
          'main10',
          '-x265-params',
          x265,
          ...color,
        ];
      }
      return [
        '-c:v',
        'hevc_nvenc',
        '-preset',
        'p4',
        '-profile:v',
        'main10',
        '-pix_fmt',
        'p010le',
        ...gop,
        '-forced-idr',
        '1',
        ...color,
      ];
    }
    case 'av1':
      if (enc.av1 === 'libsvtav1') {
        return ['-c:v', 'libsvtav1', '-preset', '10', '-crf', '40', ...gop, '-pix_fmt', 'yuv420p'];
      }
      if (enc.av1 === 'av1_nvenc') {
        return ['-c:v', 'av1_nvenc', '-preset', 'p4', ...gop, '-pix_fmt', 'yuv420p'];
      }
      return [
        '-c:v',
        'libaom-av1',
        '-cpu-used',
        '8',
        '-row-mt',
        '1',
        '-crf',
        '40',
        '-b:v',
        '0',
        ...gop,
        '-pix_fmt',
        'yuv420p',
      ];
  }
}

function audioCodecArgs(a: AudioSpec, i: number): string[] {
  switch (a.codec) {
    case 'aac':
      return [`-c:a:${i}`, 'aac', `-b:a:${i}`, '160k'];
    case 'ac3':
      return [`-c:a:${i}`, 'ac3', `-b:a:${i}`, '448k'];
    case 'eac3':
      return [`-c:a:${i}`, 'eac3', `-b:a:${i}`, '640k'];
    case 'opus':
      return [`-c:a:${i}`, 'libopus', `-b:a:${i}`, '256k', `-mapping_family:a:${i}`, '1'];
    case 'truehd':
      return [`-c:a:${i}`, 'copy']; // pre-encoded by truehd.ts
  }
}

async function writeSubInput(sub: SubSpec, work: string, i: number): Promise<string> {
  switch (sub.codec) {
    case 'subrip': {
      const p = path.join(work, `s${i}.srt`);
      await writeFile(p, toSrt(sub.cues));
      return p;
    }
    case 'ass': {
      const p = path.join(work, `s${i}.ass`);
      await writeFile(p, toAss(sub.cues, sub.title ?? 'Subtitles'));
      return p;
    }
    case 'hdmv_pgs_subtitle': {
      const p = path.join(work, `s${i}.sup`);
      await writeFile(p, writeSup(sub.cues));
      return p;
    }
  }
}

// --- jobs ----------------------------------------------------------------------

function outPath(root: string, rel: string): string {
  return path.join(root, ...rel.split('/'));
}

function partialPath(out: string): string {
  const ext = path.extname(out);
  return `${out.slice(0, -ext.length)}.partial${ext}`;
}

function tail(s: string, n = 30): string {
  return s.trim().split(/\r?\n/).slice(-n).join('\n');
}

async function buildMedia(fx: MediaFixture, ctx: Ctx): Promise<boolean> {
  const out = outPath(ctx.root, fx.rel);
  if (!ctx.force && existsSync(out)) return false;
  await mkdir(path.dirname(out), { recursive: true });
  const partial = partialPath(out);
  const work = await mkdtemp(path.join(ctx.workRoot, 'job-'));
  try {
    const d = fx.duration;
    const { width, height } = fx.video;
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
    const maps: string[] = [];
    let input = 0;

    args.push('-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=24:duration=${d}`);
    maps.push('-map', `${input++}:v:0`);

    for (const [i, a] of fx.audio.entries()) {
      if (a.codec === 'truehd') {
        if (a.layout !== '7.1') throw new Error('only TrueHD 7.1 is supported');
        const thd = path.join(work, `a${i}.thd`);
        await writeFile(thd, encodeTrueHd71(sineChannels(toneFrequencies('7.1', i), d)));
        args.push('-f', 'truehd', '-i', thd);
      } else {
        args.push('-f', 'lavfi', '-i', aevalsrc(a.layout, i, d));
      }
      maps.push('-map', `${input++}:a:0`);
    }

    for (const [i, s] of fx.subs.entries()) {
      args.push('-i', await writeSubInput(s, work, i));
      maps.push('-map', `${input++}:0`);
    }

    if (fx.chapters.length > 0) {
      const meta = path.join(work, 'chapters.txt');
      await writeFile(meta, toFfmetadata(fx.chapters, d));
      args.push('-f', 'ffmetadata', '-i', meta);
      // Chapter titles travel with metadata: `-map_metadata -1` would strip them.
      maps.push('-map_chapters', String(input), '-map_metadata', String(input));
      input++;
    } else {
      maps.push('-map_chapters', '-1', '-map_metadata', '-1');
    }

    args.push(...maps);
    args.push(...videoArgs(fx, ctx.enc), '-disposition:v:0', 'default');
    for (const [i, a] of fx.audio.entries()) {
      args.push(...audioCodecArgs(a, i), `-metadata:s:a:${i}`, `language=${a.lang}`);
      if (a.title) args.push(`-metadata:s:a:${i}`, `title=${a.title}`);
      args.push(`-disposition:a:${i}`, a.default ? 'default' : '0');
    }
    if (fx.subs.length > 0) args.push('-c:s', 'copy');
    for (const [i, s] of fx.subs.entries()) {
      args.push(`-metadata:s:s:${i}`, `language=${s.lang}`);
      if (s.title) args.push(`-metadata:s:s:${i}`, `title=${s.title}`);
      args.push(`-disposition:s:${i}`, s.forced ? 'forced' : '0');
    }
    args.push('-t', String(d));
    if (fx.container === 'mp4') args.push('-movflags', '+faststart', '-f', 'mp4');
    else args.push('-default_mode', 'passthrough', '-f', 'matroska');
    args.push(partial);

    const r = await run(ctx.ffmpeg, args, { env: { SVT_LOG: '1' } });
    if (r.code !== 0) {
      await rm(partial, { force: true });
      throw new Error(`${fx.rel}: ffmpeg exited with ${r.code}\n${tail(r.stderr)}`);
    }
    await rename(partial, out);
    return true;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function buildSidecar(fx: SidecarFixture, ctx: Ctx): Promise<boolean> {
  const out = outPath(ctx.root, fx.rel);
  if (!ctx.force && existsSync(out)) return false;
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, fx.render());
  return true;
}

async function pool<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const errors: unknown[] = [];
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      try {
        await fn(item);
      } catch (err) {
        errors.push(err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (errors.length > 0) {
    throw new AggregateError(errors, errors.map((e) => (e as Error).message).join('\n\n'));
  }
}

async function removeStalePartials(dir: string): Promise<void> {
  if (!existsSync(dir)) return;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) await removeStalePartials(p);
    else if (/\.partial\.[^.]+$/.test(entry.name)) await rm(p, { force: true });
  }
}

async function pickEncoders(ffmpeg: string): Promise<{ enc: Encoders; missing: string[] }> {
  const have = await listEncoders(ffmpeg);
  const missing = ['libx264', 'aac', 'ac3', 'eac3', 'libopus'].filter((e) => !have.has(e));
  const first = (names: string[], label: string) => {
    const hit = names.find((n) => have.has(n));
    if (!hit) missing.push(`${label} (${names.join(' / ')})`);
    return hit ?? names[0]!;
  };
  return {
    enc: {
      h264: 'libx264',
      hevc: first(['libx265', 'hevc_nvenc'], 'HEVC'),
      av1: first(['libsvtav1', 'av1_nvenc', 'libaom-av1'], 'AV1'),
    },
    missing,
  };
}

function parseArgs(argv: string[]) {
  const opts = { force: false, verifyOnly: false, jobs: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--force') opts.force = true;
    else if (a === '--verify') opts.verifyOnly = true;
    else if (a === '--jobs') opts.jobs = Number(argv[++i]);
    else if (a.startsWith('--jobs=')) opts.jobs = Number(a.slice(7));
    else if (a === '--') continue;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!Number.isInteger(opts.jobs) || opts.jobs < 0)
    throw new Error('--jobs needs a positive integer');
  return opts;
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const started = performance.now();
  const root = path.resolve(process.env.FIXTURES_DIR ?? path.join(REPO_ROOT, 'fixtures', 'media'));
  const ffmpeg = findFfmpeg();
  const ffprobe = findFfprobe(ffmpeg);
  for (const bin of [ffmpeg, ffprobe]) {
    if (!(await isAvailable(bin))) {
      throw new Error(
        `cannot run ${bin}; install jellyfin-ffmpeg or set FFMPEG_PATH / FFPROBE_PATH`,
      );
    }
  }
  const version = (await run(ffmpeg, ['-version'])).stdout.toString('utf8').split(/\r?\n/)[0];
  const { enc, missing } = await pickEncoders(ffmpeg);
  const jobs = opts.jobs || Math.max(2, Math.min(4, Math.floor(os.availableParallelism() / 4)));

  console.log(`ffmpeg   ${ffmpeg}\n         ${version}`);
  console.log(`encoders h264=${enc.h264} hevc=${enc.hevc} av1=${enc.av1}`);
  console.log(`output   ${root}`);

  if (!opts.verifyOnly) {
    if (missing.length > 0)
      throw new Error(`ffmpeg lacks required encoders: ${missing.join(', ')}`);
    const ctx: Ctx = {
      root,
      ffmpeg,
      enc,
      force: opts.force,
      workRoot: await mkdtemp(path.join(os.tmpdir(), 'opex-fixtures-')),
    };
    try {
      await mkdir(root, { recursive: true });
      await removeStalePartials(root);
      for (const fx of FIXTURES) {
        if (fx.kind === 'sidecar' && (await buildSidecar(fx, ctx)))
          console.log(`  wrote  ${fx.rel}`);
      }
      const media = FIXTURES.filter((f): f is MediaFixture => f.kind === 'media').sort(
        (a, b) => b.cost - a.cost,
      );
      console.log(`encoding ${media.length} media files with up to ${jobs} parallel jobs…`);
      let done = 0;
      await pool(media, jobs, async (fx) => {
        const t = performance.now();
        const built = await buildMedia(fx, ctx);
        done++;
        const what = built ? `built  (${((performance.now() - t) / 1000).toFixed(1)}s)` : 'exists';
        console.log(`  [${String(done).padStart(2)}/${media.length}] ${what} ${fx.rel}`);
      });
    } finally {
      await rm(ctx.workRoot, { recursive: true, force: true });
    }
  }

  console.log('\nverifying with ffprobe…\n');
  const results = await verifyFixtures(root, FIXTURES, ffprobe, {
    requireHdrSei: enc.hevc === 'libx265',
  });
  console.log(formatTable(results));
  const total = results.reduce((n, r) => n + r.size, 0);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`\n${results.length} files, ${mb(total)} total, ${seconds}s`);

  const failures = results.filter((r) => r.problems.length > 0);
  if (failures.length > 0) {
    console.error(`\nFIXTURE VERIFICATION FAILED (${failures.length} files):`);
    for (const f of failures) {
      console.error(`  ${f.rel}`);
      for (const p of f.problems) console.error(`    - ${p}`);
    }
    process.exitCode = 1;
  } else {
    console.log('all fixtures match SPEC.md');
  }
}

main().catch((err: unknown) => {
  console.error(
    `\nfixture generation failed:\n${err instanceof Error ? err.message : String(err)}`,
  );
  process.exitCode = 1;
});
