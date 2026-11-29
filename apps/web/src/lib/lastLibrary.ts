/** The library the Library tab opens: the one last viewed on this device, else the first. */
const KEY = 'opex:last-library';

export function pickLibrary<T extends { id: number }>(libs: readonly T[] | undefined, storedId: number | null): T | undefined {
  if (!libs?.length) return undefined;
  return libs.find((l) => l.id === storedId) ?? libs[0];
}

export function readLastLibrary(): number | null {
  try {
    const n = Number(localStorage.getItem(KEY));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function rememberLibrary(id: number): void {
  try {
    localStorage.setItem(KEY, String(id));
  } catch {
    // private mode / storage full: the tab falls back to the first library
  }
}
