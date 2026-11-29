/** Path containment checks (library roots, media roots). */
import fs from 'node:fs';
import path from 'node:path';

const caseInsensitive = process.platform === 'win32';

function norm(p: string): string {
  const r = path.resolve(p);
  return caseInsensitive ? r.toLowerCase() : r;
}

/** True when `child` is `root` or lies beneath it (lexically, after resolving). */
export function isWithin(root: string, child: string): boolean {
  const rel = path.relative(norm(root), norm(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Realpath when it exists, else the resolved path. */
export function safeRealpath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** True when `p` (and its real path, following symlinks) is inside one of `roots`. */
export function isInsideRoots(roots: string[], p: string): boolean {
  const real = safeRealpath(p);
  return roots.some((r) => isWithin(r, p) && (isWithin(safeRealpath(r), real) || isWithin(r, real)));
}

/** Forward-slash relative path from root (for the parser). */
export function relPath(root: string, p: string): string {
  return path.relative(path.resolve(root), path.resolve(p)).split(path.sep).join('/');
}
