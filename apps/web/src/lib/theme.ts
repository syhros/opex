/** Applies the theme (dark / light / system) at runtime. */
type ThemePref = 'dark' | 'light' | 'system';

let mql: MediaQueryList | null = null;
let currentPref: ThemePref = 'dark';

function resolve(pref: ThemePref): 'dark' | 'light' {
  if (pref !== 'system') return pref;
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function onSystemChange() {
  if (currentPref === 'system') setThemeAttr(resolve('system'));
}

function setThemeAttr(t: 'dark' | 'light') {
  document.documentElement.setAttribute('data-theme', t);
  const meta = document.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', t === 'light' ? '#f6f6f4' : '#0a0a0b');
}

export function applyTheme(pref: ThemePref): void {
  currentPref = pref;
  setThemeAttr(resolve(pref));
  if (!mql && typeof window !== 'undefined' && window.matchMedia) {
    mql = window.matchMedia('(prefers-color-scheme: light)');
    mql.addEventListener?.('change', onSystemChange);
  }
  try {
    localStorage.setItem('opex.theme', pref);
  } catch {
    /* private mode */
  }
}
