#!/usr/bin/env node
// Fails the installer build when a bundled piece is missing, instead of shipping an installer
// without a server, ffmpeg or mpv.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const vendor = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor');
const need = {
  'node/node.exe': 'pnpm --filter @opex/desktop fetch-vendor',
  'ffmpeg/ffmpeg.exe': 'pnpm --filter @opex/desktop fetch-vendor',
  'ffmpeg/ffprobe.exe': 'pnpm --filter @opex/desktop fetch-vendor',
  'mpv/mpv.exe': 'pnpm --filter @opex/desktop fetch-vendor',
  'licenses/README.txt': 'pnpm --filter @opex/desktop fetch-vendor',
  'server/dist/index.js': 'pnpm --filter @opex/desktop prepare-server',
  'web/index.html': 'pnpm --filter @opex/desktop prepare-server',
  'LICENSE': 'pnpm --filter @opex/desktop prepare-server',
};
const missing = Object.entries(need).filter(([f]) => !fs.existsSync(path.join(vendor, f)));
if (missing.length) {
  for (const [f, fix] of missing) console.error(`missing vendor/${f}  (run: ${fix})`);
  process.exit(1);
}
console.log('vendor: all bundled pieces present');
