/** Time, size and label formatters used across the UI (unit-tested). */
import type { ItemSummary } from '@opex/shared';

/** 3725 → "1h 2m", 2520 → "42m", 20 → "1m" (rounded up for anything above 0). */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '0m';
  const totalMin = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/** Runtime in minutes → "2h 15m". */
export function formatRuntime(min: number | null | undefined): string {
  if (!min || min <= 0) return '';
  return formatDuration(min * 60);
}

/** Player clock: 62 → "1:02", 3725 → "1:02:05". */
export function formatClock(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds ?? NaN) ? (seconds as number) : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const ss = String(sec).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

/** "33m left" (seconds remaining). */
export function formatLeft(seconds: number): string {
  return `${formatDuration(seconds)} left`;
}

/** Remaining seconds for an item, from its state or runtime. */
export function remainingSeconds(item: Pick<ItemSummary, 'state' | 'runtimeMin'>): number | null {
  const st = item.state;
  if (st && st.durationS > 0) return Math.max(0, st.durationS - st.positionS);
  if (item.runtimeMin) return item.runtimeMin * 60;
  return null;
}

/** "S1 E3", "S1 E3–E4"; specials read "Special 2". */
export function episodeCode(
  season: number | null | undefined,
  episode: number | null | undefined,
  episodeEnd?: number | null,
  style: 'short' | 'comma' = 'short',
): string {
  if (season == null || episode == null) return '';
  if (season === 0) return `Special ${episode}`;
  const ep = episodeEnd && episodeEnd > episode ? `E${episode}–E${episodeEnd}` : `E${episode}`;
  return style === 'comma' ? `S${season}, ${ep}` : `S${season} ${ep}`;
}

export function isInProgress(item: Pick<ItemSummary, 'state'>): boolean {
  const st = item.state;
  return !!st && !st.watched && st.positionS > 0 && st.progress > 0 && st.progress < 0.98;
}

/**
 * Continue Watching label, Apple TV style:
 *  episode in progress → "S1, E1 · 33m left"; movie in progress → "42m left";
 *  next-up episode (not started) → "S1, E2 · 45m"; otherwise the runtime.
 */
export function continueLabel(item: ItemSummary): string {
  const code = item.kind === 'episode' ? episodeCode(item.seasonNumber, item.episodeNumber, item.episodeEnd, 'comma') : '';
  const inProgress = isInProgress(item);
  const rem = remainingSeconds(item);
  let time = '';
  if (inProgress && rem != null) time = formatLeft(rem);
  else if (item.runtimeMin) time = formatRuntime(item.runtimeMin);
  return [code, time].filter(Boolean).join(' · ');
}

/** "Resume · 42m left" / "Play" for primary buttons. */
export function playButtonLabel(item: ItemSummary | null | undefined): { verb: 'Play' | 'Resume'; detail: string } {
  if (!item) return { verb: 'Play', detail: '' };
  const code = item.kind === 'episode' ? episodeCode(item.seasonNumber, item.episodeNumber, item.episodeEnd) : '';
  if (isInProgress(item)) {
    const rem = remainingSeconds(item);
    return { verb: 'Resume', detail: [code, rem != null ? formatLeft(rem) : ''].filter(Boolean).join(' · ') };
  }
  return { verb: 'Play', detail: [code, item.runtimeMin ? formatRuntime(item.runtimeMin) : ''].filter(Boolean).join(' · ') };
}

/** Secondary line for search results / list rows. */
export function itemSubtitle(item: ItemSummary): string {
  switch (item.kind) {
    case 'movie':
      return ['Film', item.year].filter(Boolean).join(' · ');
    case 'show':
      return ['TV', item.year, item.episodeCount ? `${item.episodeCount} episodes` : null].filter(Boolean).join(' · ');
    case 'season':
      return [item.showTitle, item.episodeCount ? `${item.episodeCount} episodes` : null].filter(Boolean).join(' · ');
    case 'episode':
      return [item.showTitle, episodeCode(item.seasonNumber, item.episodeNumber, item.episodeEnd)].filter(Boolean).join(' · ');
  }
}

export function seasonLabel(n: number): string {
  return n === 0 ? 'Specials' : `Season ${n}`;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${UNITS[i]}`;
}

/** bits/s → "8.2 Mbps" / "640 kbps". */
export function formatBitrate(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps) || bps <= 0) return '—';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(bps >= 10_000_000 ? 0 : 1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

export function formatDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, opts);
}

export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Math.round((now - t) / 1000);
  if (diff < 45) return 'just now';
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.round(diff / 86400)}d ago`;
  return formatDate(iso);
}

/** A time still to come, e.g. an expiry: "in 7 days", "in 3 hours", "in 20 minutes", "soon". */
export function formatUntil(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.round((t - now) / 1000);
  if (s <= 0) return 'now';
  if (s < 90) return 'soon';
  if (s < 3600) return `in ${plural(Math.round(s / 60), 'minute')}`;
  if (s < 86400) return `in ${plural(Math.round(s / 3600), 'hour')}`;
  return `in ${plural(Math.round(s / 86400), 'day')}`;
}

/** Pluralise: plural(3, 'episode') → "3 episodes". */
export function plural(n: number, word: string, pluralWord = `${word}s`): string {
  return `${n} ${n === 1 ? word : pluralWord}`;
}
