import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A grid that only declares columns at a breakpoint (`grid lg:grid-cols-3`) gets one
 * implicit `auto` track on phones. WebKit then sizes that track from min-content through
 * flex rows holding aspect-ratio thumbnails and truncated text, and redoes it on every
 * frame: search ran at ~5 fps in WebKit and screenshots came out blank. `grid-cols-1`
 * (minmax(0, 1fr)) skips the min-content pass.
 */
function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
  });
}

describe('responsive grids', () => {
  it('always declare a base column count when they declare breakpoint columns', () => {
    const offenders: string[] = [];
    for (const file of tsxFiles(path.resolve(__dirname, '..'))) {
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/className="([^"]*)"/g)) {
        const cls = m[1]!.split(/\s+/);
        if (!cls.includes('grid')) continue;
        const responsive = cls.some((c) => /^[a-z-]+:grid-cols-/.test(c));
        const base = cls.some((c) => /^grid-cols-/.test(c));
        if (responsive && !base) offenders.push(`${path.relative(process.cwd(), file)}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
