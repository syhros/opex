#!/usr/bin/env node
// Renders every PNG icon from the two SVG masters, so the opex colour lives in one place:
//   public/favicon.svg   (rounded tile)  → icon-192/512.png, desktop icon.png and tray.png
//   public/maskable.svg  (full bleed)    → maskable-192/512.png, apple-touch-icon.png
// Run after changing either SVG: `node apps/web/scripts/render-icons.mjs` (uses the server's sharp).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(web, '..', '..');
const sharp = createRequire(path.join(root, 'apps', 'server', 'package.json'))('sharp');

const pub = (f) => path.join(web, 'public', f);
const desktop = (f) => path.join(root, 'apps', 'desktop', 'assets', f);
const jobs = [
  ['favicon.svg', pub('icon-192.png'), 192],
  ['favicon.svg', pub('icon-512.png'), 512],
  ['favicon.svg', desktop('icon.png'), 512],
  ['favicon.svg', desktop('tray.png'), 192],
  ['maskable.svg', pub('maskable-192.png'), 192],
  ['maskable.svg', pub('maskable-512.png'), 512],
  ['maskable.svg', pub('apple-touch-icon.png'), 180],
];

for (const [svg, out, size] of jobs) {
  const src = fs.readFileSync(pub(svg));
  await sharp(src, { density: Math.ceil((72 * size) / 512) * 4 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(out);
  console.log(`${path.relative(root, out)}  ${size}x${size}`);
}
