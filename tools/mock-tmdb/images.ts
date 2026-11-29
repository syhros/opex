/**
 * Deterministic artwork for the mock TMDB image CDN (`/t/p/:size/:file`).
 * Everything is drawn as SVG (gradients + geometry, no text, so no fonts are
 * needed) and rasterised with sharp. Results are cached in memory.
 */
import { createHash } from 'node:crypto';
import sharp from 'sharp';

export type ImageKind = 'poster' | 'backdrop' | 'still' | 'profile' | 'logo';

export const BASE_SIZE: Record<ImageKind, [number, number]> = {
  poster: [500, 750],
  backdrop: [1280, 720],
  still: [640, 360],
  profile: [300, 450],
  logo: [800, 240],
};

export const IMAGE_SIZES = {
  backdrop_sizes: ['w300', 'w780', 'w1280', 'original'],
  logo_sizes: ['w45', 'w92', 'w154', 'w185', 'w300', 'w500', 'original'],
  poster_sizes: ['w92', 'w154', 'w185', 'w342', 'w500', 'w780', 'original'],
  profile_sizes: ['w45', 'w185', 'h632', 'original'],
  still_sizes: ['w92', 'w185', 'w300', 'original'],
};

const VALID_SIZES = new Set(Object.values(IMAGE_SIZES).flat());

export interface ImageEntry {
  file_path: string;
  kind: ImageKind;
  /** Seed for the composition; the title drives the palette so variants stay related. */
  title: string;
  variant: number;
  iso_639_1: string | null;
  width: number;
  height: number;
  vote_average: number;
  vote_count: number;
}

const registry = new Map<string, ImageEntry>();
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function filePathFor(key: string, ext: string): string {
  const digest = createHash('sha256').update(key).digest();
  let name = '';
  for (let i = 0; i < 27; i++) name += BASE62[digest[i]! % 62];
  return `/${name}${ext}`;
}

/** Register (idempotently) an image and return its TMDB-style metadata. */
export function registerImage(
  kind: ImageKind,
  key: string,
  title: string,
  variant: number,
  iso: string | null,
): ImageEntry {
  const file_path = filePathFor(`${kind}:${key}:${variant}`, kind === 'logo' ? '.png' : '.jpg');
  const existing = registry.get(file_path);
  if (existing) return existing;
  const [width, height] = BASE_SIZE[kind];
  const rng = mulberry32(hash(file_path));
  const entry: ImageEntry = {
    file_path,
    kind,
    title,
    variant,
    iso_639_1: iso,
    width,
    height,
    vote_average: Math.round((5 + rng() * 0.6 - variant * 0.2) * 1000) / 1000,
    vote_count: Math.max(0, 6 - variant * 2),
  };
  registry.set(file_path, entry);
  return entry;
}

export function lookupImage(filePath: string): ImageEntry | undefined {
  return registry.get(filePath);
}

/** TMDB image list item shape. */
export function imageJson(e: ImageEntry) {
  return {
    aspect_ratio: Math.round((e.width / e.height) * 1000) / 1000,
    height: e.height,
    iso_639_1: e.iso_639_1,
    file_path: e.file_path,
    vote_average: e.vote_average,
    vote_count: e.vote_count,
    width: e.width,
  };
}

// --- rendering ---------------------------------------------------------------------

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hsl = (h: number, s: number, l: number, a = 1) =>
  `hsla(${((h % 360) + 360) % 360},${s}%,${l}%,${a})`;

const f = (n: number) => n.toFixed(1);

/** 12 hues 30° apart (amber, teal, crimson, …) so neighbouring titles look clearly different. */
const HUES = [20, 200, 340, 140, 260, 45, 180, 300, 100, 230, 0, 160];
const paletteHue = (seed: number) => HUES[Math.floor(seed / 7) % HUES.length]!;

type Style = 'mountains' | 'rings' | 'grid' | 'monolith' | 'waves';
const STYLES: Style[] = ['mountains', 'rings', 'grid', 'monolith', 'waves'];

function scene(e: ImageEntry, w: number, h: number): string {
  const titleSeed = hash(e.title);
  const rng = mulberry32(hash(`${e.title}#${e.kind}#${e.variant}`));
  const hue = paletteHue(titleSeed) + e.variant * 27;
  const style = STYLES[(titleSeed >>> 9) % STYLES.length]!;
  const horizon = h * (e.kind === 'poster' ? 0.58 + rng() * 0.1 : 0.6 + rng() * 0.12);
  const sunX = w * (0.25 + rng() * 0.5);
  const sunY = horizon - h * (0.08 + rng() * 0.18);
  const sunR = Math.min(w, h) * (0.09 + rng() * 0.08);
  const parts: string[] = [];

  parts.push(`<defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${hsl(hue, 45, 7)}"/>
      <stop offset="0.55" stop-color="${hsl(hue + 25, 50, 22)}"/>
      <stop offset="1" stop-color="${hsl(hue + 45, 65, 48)}"/>
    </linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="${hsl(hue + 55, 95, 75, 0.85)}"/><stop offset="1" stop-color="${hsl(hue + 55, 95, 60, 0)}"/></radialGradient>
    <radialGradient id="vig" cx="0.5" cy="0.5" r="0.75"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.7"/></radialGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.85"/></linearGradient>
    <linearGradient id="side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.65"/><stop offset="0.55" stop-color="#000" stop-opacity="0"/></linearGradient>
  </defs>`);
  parts.push(`<rect width="${w}" height="${h}" fill="url(#bg)"/>`);

  // stars
  const stars = Math.floor(20 + rng() * 60);
  for (let i = 0; i < stars; i++) {
    parts.push(
      `<circle cx="${f(rng() * w)}" cy="${f(rng() * horizon * 0.8)}" r="${f(0.6 + rng() * 1.6)}" fill="#fff" fill-opacity="${f(0.15 + rng() * 0.6)}"/>`,
    );
  }
  parts.push(`<circle cx="${f(sunX)}" cy="${f(sunY)}" r="${f(sunR * 3)}" fill="url(#glow)"/>`);
  parts.push(
    `<circle cx="${f(sunX)}" cy="${f(sunY)}" r="${f(sunR)}" fill="${hsl(hue + 50, 90, 80)}"/>`,
  );

  const layer = (i: number, n: number) => hsl(hue - 10 + i * 6, 35, 4 + (n - i) * 4);
  switch (style) {
    case 'mountains': {
      const n = 3;
      for (let i = 0; i < n; i++) {
        const base = horizon + i * h * 0.07;
        let d = `M0 ${f(h)} L0 ${f(base)}`;
        const peaks = 4 + Math.floor(rng() * 5);
        for (let p = 1; p <= peaks; p++) {
          const x = (w / peaks) * p;
          const y = base - h * (0.04 + rng() * 0.16) * (1 - i * 0.2);
          d += ` L${f(x - w / peaks / 2)} ${f(y)} L${f(x)} ${f(base - rng() * h * 0.03)}`;
        }
        parts.push(`<path d="${d} L${w} ${f(h)} Z" fill="${layer(i, n)}"/>`);
      }
      break;
    }
    case 'rings': {
      for (let i = 1; i <= 7; i++) {
        parts.push(
          `<circle cx="${f(sunX)}" cy="${f(sunY)}" r="${f(sunR * (1 + i * 0.55))}" fill="none" stroke="${hsl(hue + 40, 80, 70)}" stroke-opacity="${f(0.5 - i * 0.06)}" stroke-width="${f(1 + rng() * 3)}"/>`,
        );
      }
      parts.push(
        `<rect y="${f(horizon)}" width="${w}" height="${f(h - horizon)}" fill="${layer(0, 2)}"/>`,
      );
      break;
    }
    case 'grid': {
      parts.push(
        `<rect y="${f(horizon)}" width="${w}" height="${f(h - horizon)}" fill="${layer(1, 2)}"/>`,
      );
      const stroke = hsl(hue + 180, 85, 65);
      for (let i = 0; i <= 14; i++) {
        const x = (w / 14) * i;
        parts.push(
          `<line x1="${f(w / 2 + (x - w / 2) * 0.15)}" y1="${f(horizon)}" x2="${f(w / 2 + (x - w / 2) * 2.4)}" y2="${h}" stroke="${stroke}" stroke-opacity="0.45" stroke-width="1.5"/>`,
        );
      }
      for (let i = 1; i <= 8; i++) {
        const y = horizon + (h - horizon) * (i / 8) ** 1.8;
        parts.push(
          `<line x1="0" y1="${f(y)}" x2="${w}" y2="${f(y)}" stroke="${stroke}" stroke-opacity="0.4" stroke-width="1.5"/>`,
        );
      }
      break;
    }
    case 'monolith': {
      parts.push(
        `<rect y="${f(horizon)}" width="${w}" height="${f(h - horizon)}" fill="${layer(0, 2)}"/>`,
      );
      const count = 3 + Math.floor(rng() * 4);
      for (let i = 0; i < count; i++) {
        const bw = w * (0.04 + rng() * 0.08);
        const bh = h * (0.15 + rng() * 0.35);
        const x = rng() * (w - bw);
        parts.push(
          `<rect x="${f(x)}" y="${f(horizon - bh)}" width="${f(bw)}" height="${f(bh + 2)}" fill="${hsl(hue - 20, 25, 6 + rng() * 6)}"/>`,
        );
      }
      parts.push(
        `<polygon points="${f(w * 0.5)},${f(horizon - h * 0.3)} ${f(w * 0.62)},${f(horizon)} ${f(w * 0.38)},${f(horizon)}" fill="${hsl(hue, 30, 4)}" fill-opacity="0.9"/>`,
      );
      break;
    }
    case 'waves': {
      for (let i = 0; i < 5; i++) {
        const base = horizon + i * (h - horizon) * 0.2;
        const amp = h * (0.01 + rng() * 0.025);
        const len = w / (2 + rng() * 3);
        let d = `M0 ${f(base)}`;
        for (let x = 0; x <= w + len; x += len) {
          d += ` Q${f(x + len / 4)} ${f(base - amp)} ${f(x + len / 2)} ${f(base)} T${f(x + len)} ${f(base)}`;
        }
        parts.push(
          `<path d="${d} L${w} ${h} L0 ${h} Z" fill="${hsl(hue + 190 + i * 8, 45, 10 + i * 4)}" fill-opacity="0.92"/>`,
        );
      }
      break;
    }
  }

  if (e.kind === 'poster') parts.push(`<rect width="${w}" height="${h}" fill="url(#fade)"/>`);
  if (e.kind === 'backdrop') parts.push(`<rect width="${w}" height="${h}" fill="url(#side)"/>`);
  parts.push(`<rect width="${w}" height="${h}" fill="url(#vig)"/>`);
  return parts.join('');
}

function profile(e: ImageEntry, w: number, h: number): string {
  const hue = paletteHue(hash(e.title));
  return `<defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${hsl(hue, 30, 34)}"/><stop offset="1" stop-color="${hsl(hue + 35, 35, 14)}"/>
      </linearGradient>
      <radialGradient id="vig" cx="0.5" cy="0.4" r="0.8"><stop offset="0.5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.55"/></radialGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#bg)"/>
    <ellipse cx="${w / 2}" cy="${h * 1.02}" rx="${w * 0.44}" ry="${h * 0.34}" fill="${hsl(hue + 10, 18, 72)}" fill-opacity="0.9"/>
    <rect x="${w * 0.42}" y="${h * 0.5}" width="${w * 0.16}" height="${h * 0.2}" fill="${hsl(hue + 10, 18, 66)}"/>
    <ellipse cx="${w / 2}" cy="${h * 0.38}" rx="${w * 0.19}" ry="${h * 0.15}" fill="${hsl(hue + 10, 18, 76)}"/>
    <rect width="${w}" height="${h}" fill="url(#vig)"/>`;
}

function logo(e: ImageEntry, w: number, h: number): string {
  const hue = paletteHue(hash(e.title));
  const rng = mulberry32(hash(`${e.title}#logo#${e.variant}`));
  const words = e.title
    .toUpperCase()
    .split(/\s+/)
    .map((word) => word.replace(/[^A-Z0-9&]/g, ''))
    .filter(Boolean);
  const letters = words.reduce((n, word) => n + word.length, 0);
  const unit = (w * 0.94) / (letters + (words.length - 1) * 0.9);
  const capH = Math.min(h * (e.variant === 0 ? 0.55 : 0.42), unit * 2.2);
  const top = (h - capH) / 2;
  const shapes: string[] = []; // white = ink, black = punched out (transparent)
  let x = w * 0.03;
  for (const word of words) {
    for (const ch of word) {
      const lw = unit * (ch === 'I' || ch === '1' ? 0.32 : 0.62 + rng() * 0.22);
      const lx = x + (unit - lw) / 2;
      const tall = rng() < 0.15 ? capH * 0.12 : 0;
      shapes.push(
        `<rect x="${f(lx)}" y="${f(top - tall)}" width="${f(lw)}" height="${f(capH + tall)}" rx="${f(lw * 0.18)}" fill="#fff"/>`,
      );
      if (lw > unit * 0.4 && rng() < 0.7) {
        // a notch so the blocks read as glyphs rather than bars
        shapes.push(
          `<rect x="${f(lx + lw * 0.3)}" y="${f(top + capH * (0.2 + rng() * 0.4))}" width="${f(lw * 0.4)}" height="${f(capH * 0.16)}" fill="#000"/>`,
        );
      }
      x += unit;
    }
    x += unit * 0.9;
  }
  shapes.push(
    `<rect x="${f(w * 0.03)}" y="${f(top + capH + h * 0.08)}" width="${f(w * 0.94)}" height="${f(h * 0.025)}" rx="3" fill="#fff"/>`,
  );
  return `<defs>
      <linearGradient id="ink" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="${hsl(hue + 40, 70, 75)}"/></linearGradient>
      <mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#000"/>${shapes.join('')}</mask>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#ink)" mask="url(#m)"/>`;
}

function svgFor(e: ImageEntry): string {
  const [w, h] = BASE_SIZE[e.kind];
  const inner =
    e.kind === 'profile' ? profile(e, w, h) : e.kind === 'logo' ? logo(e, w, h) : scene(e, w, h);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`;
}

const cache = new Map<string, Promise<Buffer>>();

/** Target dimensions for a TMDB size token, or null if the token is unknown. */
export function sizeFor(e: ImageEntry, size: string): [number, number] | null {
  if (!VALID_SIZES.has(size)) return null;
  if (size === 'original') return [e.width, e.height];
  const n = Number(size.slice(1));
  if (size.startsWith('w')) {
    const w = Math.min(n, e.width);
    return [w, Math.round((w * e.height) / e.width)];
  }
  const ht = Math.min(n, e.height);
  return [Math.round((ht * e.width) / e.height), ht];
}

/** Render (or fetch from cache) an image at a TMDB size token. */
export function renderImage(e: ImageEntry, size: string): Promise<Buffer> | null {
  const dims = sizeFor(e, size);
  if (!dims) return null;
  const key = `${dims[0]}x${dims[1]}${e.file_path}`;
  let p = cache.get(key);
  if (!p) {
    const img = sharp(Buffer.from(svgFor(e))).resize(dims[0], dims[1]);
    p = (e.kind === 'logo' ? img.png() : img.jpeg({ quality: 82 })).toBuffer();
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}
