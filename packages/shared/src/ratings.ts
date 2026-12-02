/**
 * Age ratings (TMDB certifications for the server's metadata region) as the youngest age each is
 * meant for, so one per-user limit ("up to 12") works whatever the country's rating system.
 */

const NAMED: Record<string, number> = {
  // United States: films, then TV.
  G: 0, PG: 8, 'PG-13': 13, R: 17, 'NC-17': 18, X: 18,
  'TV-Y': 0, 'TV-Y7': 7, 'TV-Y7-FV': 7, 'TV-G': 0, 'TV-PG': 10, 'TV-14': 14, 'TV-MA': 17,
  // United Kingdom, Ireland.
  U: 0, UC: 0, '12A': 12, R18: 18,
  // Australia, New Zealand.
  E: 0, M: 15, 'MA15+': 15, 'R18+': 18, 'X18+': 18, R13: 13, R15: 15, R16: 16, RP13: 13, RP16: 16, RP18: 18,
  // Canada.
  '14A': 14, '18A': 18, C: 0, C8: 8, 'PG-8': 8,
  // Netherlands, Belgium, Nordics, France, Spain, Italy and others.
  AL: 0, KT: 0, 'KT/EA': 0, TP: 0, APTA: 0, ALL: 0, L: 0, BTL: 0, 'TOUS PUBLICS': 0,
  // Brazil.
  LIVRE: 0,
};

/** The youngest age a rating is meant for, or null when it's unknown or "not rated". */
export function ratingAge(cert: string | null | undefined): number | null {
  if (!cert) return null;
  const c = cert.trim();
  if (!c || /^(nr|ur|unrated|not rated|n\/a|tbc|tba)$/i.test(c)) return null;
  const named = NAMED[c] ?? NAMED[c.toUpperCase()];
  if (named !== undefined) return named;
  // Numeric systems: "12", "FSK 16", "-12", "16+", "K-15", "MA15+", "R18", "PG-15".
  const n = /(\d{1,2})/.exec(c);
  if (n) {
    const age = Number(n[1]);
    return age <= 21 ? age : null;
  }
  return null;
}

/** May someone with this limit watch a title with this rating? null limit = everything. */
export function ratingAllowed(cert: string | null | undefined, maxAge: number | null, hideUnrated: boolean): boolean {
  if (maxAge === null) return true;
  const age = ratingAge(cert);
  return age === null ? !hideUnrated : age <= maxAge;
}

/** The limits an admin can pick for a user (Settings → Users). */
export const AGE_LIMITS: { value: number; label: string }[] = [
  { value: 0, label: 'All ages only' },
  { value: 7, label: 'Up to 7' },
  { value: 10, label: 'Up to 10' },
  { value: 12, label: 'Up to 12' },
  { value: 13, label: 'Up to 13' },
  { value: 15, label: 'Up to 15' },
  { value: 16, label: 'Up to 16' },
  { value: 17, label: 'Up to 17' },
];

export function ageLimitLabel(maxAge: number | null): string {
  if (maxAge === null) return 'No age limit';
  return AGE_LIMITS.find((l) => l.value === maxAge)?.label ?? `Up to ${maxAge}`;
}
