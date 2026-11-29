#!/usr/bin/env node
// Writes THIRD_PARTY_NOTICES.md: bundled binaries, fonts and every production npm dependency
// with its licence. Run from the repo root: `node tools/release/third-party-notices.mjs`.
// `--check` exits 1 when the committed file is out of date (used in CI).
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const raw = execSync('pnpm licenses list --prod --json', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const byLicence = JSON.parse(raw);
const rows = [];
for (const [licence, pkgs] of Object.entries(byLicence)) {
  for (const p of pkgs) {
    for (const v of p.versions ?? [p.version]) rows.push({ name: p.name, version: v, licence, url: p.homepage ?? '' });
  }
}
// Installed as a dependency of another package but replaced at build time, so not in any build.
const NOT_SHIPPED = { 'rvfc-polyfill': 'not shipped: replaced by an MIT shim at build time' };
rows.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
if (rows.length < 50) {
  console.error(`third-party-notices: only ${rows.length} packages listed; is pnpm install done?`);
  process.exit(2);
}

const out = `# Third-party notices

opex itself is MIT-licensed (see \`LICENSE\`). It ships with, or downloads at build time, the
software below, each under its own licence.

## Bundled programs

| Program | Where | Licence | Source |
|---|---|---|---|
| FFmpeg / ffprobe (jellyfin-ffmpeg) | Docker image | GPL-3.0-or-later | https://github.com/jellyfin/jellyfin-ffmpeg |
| FFmpeg / ffprobe | Windows installer | GPL-3.0-or-later | https://ffmpeg.org (build source and licence text are in the installer's \`licenses\` folder) |
| mpv | Windows installer (opex Player) | GPL-2.0-or-later | https://mpv.io (licence text in the installer's \`licenses\` folder) |
| Node.js | Windows installer, Linux tarball | MIT (plus bundled dependency licences) | https://nodejs.org |

These are separate programs that opex runs as child processes; their licences apply to them, not
to opex. Each package that includes them also includes their licence text.

## Fonts

| Font | Licence |
|---|---|
| Inter (via @fontsource-variable/inter) | SIL Open Font License 1.1 |
| JASSUB default subtitle font (default.woff2) | FreeType License (FTL), chosen from FTL OR GPL-2.0-or-later |

## Libraries with copyleft terms

- **jassub** (styled subtitles in the web app): LGPL-2.1-or-later (with MIT, ISC, Zlib and similar
  components). It is loaded as its own separate script file, which can be replaced.
- **sharp / libvips** (server image resizing): Apache-2.0 and LGPL-3.0-or-later, as prebuilt shared
  libraries loaded at runtime.

## npm packages in production builds (${rows.length})

| Package | Version | Licence |
|---|---|---|
${rows.map((r) => `| ${r.name} | ${r.version} | ${NOT_SHIPPED[r.name] ? `${r.licence} (${NOT_SHIPPED[r.name]})` : r.licence} |`).join('\n')}
`;

// Prebuilt binaries come as one package per platform (@img/sharp-win32-x64, …), and pnpm only
// installs this machine's. The file is written on Windows, where the installer is built, so a
// check on another platform (CI runs on Linux) compares everything except those packages.
const PLATFORM = /^\| \S*(^|[-/])(win32|linux|linuxmusl|darwin|freebsd|android)([-/ ])/;
const comparable = (md) =>
  md
    .split('\n')
    .filter((l) => !PLATFORM.test(l) && !l.startsWith('## npm packages in production builds'))
    .join('\n');

if (process.argv.includes('--check')) {
  const current = fs.existsSync('THIRD_PARTY_NOTICES.md') ? fs.readFileSync('THIRD_PARTY_NOTICES.md', 'utf8').replace(/\r\n/g, '\n') : '';
  if (comparable(current) !== comparable(out)) {
    console.error('THIRD_PARTY_NOTICES.md is out of date: run node tools/release/third-party-notices.mjs');
    process.exit(1);
  }
  console.log('THIRD_PARTY_NOTICES.md is up to date');
} else {
  fs.writeFileSync('THIRD_PARTY_NOTICES.md', out);
  console.log(`wrote THIRD_PARTY_NOTICES.md (${rows.length} packages)`);
}
