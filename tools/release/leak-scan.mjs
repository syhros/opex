#!/usr/bin/env node
// Release gate: fail if any tracked file contains strings that belong to one person's machine
// or library rather than to opex. Run from the repo root: `node tools/release/leak-scan.mjs`.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

/** [label, pattern]. Keep these specific: generic words (e.g. the `opex-data` volume) are fine. */
const PATTERNS = [
  ['a personal media folder name', /popcorn[ _-]?time/i],
  ['a Windows path to a local opex install or data folder', /\b[A-Z]:[\\/]+opex-(app|data)\b/i],
  ['a drive-letter media path from one machine', /\b[EF]:[\\/]+(Popcorn|Media Library|Movies)\b/i],
  ['a non-default port from one deployment', /(localhost|127\.0\.0\.1):818[01]\b/],
  ['a real Tailscale machine name', /\.tail[0-9a-f]{4,}\.ts\.net\b/i],
  ['a Windows user-profile path', /[\\/]Users[\\/](?!<|%|\$|USER|you|name)[A-Za-z0-9_.-]+[\\/](AppData|Downloads|Desktop)\b/],
  ['the real-library test corpus', /real-library-paths/],
  ['release-group tags from a real library', /\b(MeGusta|HiDt|FraMeSToR|Yogi HONE)\b/],
];

const SELF = 'tools/release/leak-scan.mjs';
const SKIP = [/^pnpm-lock\.yaml$/, /\.(png|jpe?g|webp|ico|woff2?|mkv|mp4|ass|srt|sup)$/i];

function scan(name, text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    for (const [label, re] of PATTERNS) if (re.test(line)) hits.push(`${name}:${i + 1}: ${label}: ${line.trim().slice(0, 140)}`);
  });
  return hits;
}

// Controls: the scan must catch a planted leak and pass a clean line, or it is broken.
const planted = scan('control', 'MEDIA_ROOTS=F:\\Popcorn Time and http://localhost:8180');
const clean = scan('control', 'MEDIA_ROOTS=D:\\Media and http://localhost:6739 with the opex-data volume');
if (planted.length < 2 || clean.length !== 0) {
  console.error('leak-scan: self-check failed (instrument broken)', { planted, clean });
  process.exit(2);
}

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
if (files.length < 50) {
  console.error(`leak-scan: only ${files.length} tracked files found; run it from the repository root`);
  process.exit(2);
}
const hits = [];
for (const f of files) {
  if (f === SELF || SKIP.some((re) => re.test(f)) || !fs.existsSync(f)) continue;
  hits.push(...scan(f, fs.readFileSync(f, 'utf8')));
}
if (hits.length) {
  console.error(`leak-scan: ${hits.length} hit(s) in ${files.length} tracked files:\n${hits.join('\n')}`);
  process.exit(1);
}
console.log(`leak-scan: clean (${files.length} tracked files, ${PATTERNS.length} patterns, self-check passed)`);
