/** Small pieces shared by the subtitle panels: track chips, match details, the match picker. */
import { ChevronRight, Download as DownloadIcon, Users, AlertTriangle, BadgeCheck, Check as CheckIcon, Clock } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { languageName, type ImageRef, type MissingScanEntry, type MissingScanStatus, type SubtitleMatch, type SubtitleTrackSummary } from '@opex/shared';
import { cn } from '@/lib/cn';
import { Button, Spinner } from '@/components/ui/Button';
import { Artwork } from '@/components/media/Artwork';

/** "English · SRT · Forced" chip for a track a file already has. */
export function TrackChip({ t }: { t: SubtitleTrackSummary }) {
  const bits = [languageName(t.language), t.format, t.forced ? 'Forced' : null, t.sdh ? 'SDH' : null].filter(Boolean);
  const where = t.source === 'embedded' ? 'In the file' : t.source === 'sidecar' ? 'File next to the video' : 'Downloaded by opex';
  return (
    <span title={where} className={cn('inline-flex h-6 items-center gap-1 rounded-pill border px-2 text-xs whitespace-nowrap', t.source === 'downloaded' ? 'border-accent/40 text-fg-0' : 'border-line-2 text-fg-1')}>
      {bits.join(' · ')}
    </span>
  );
}

export function TrackChips({ tracks, empty = 'No subtitles' }: { tracks: SubtitleTrackSummary[]; empty?: string }) {
  if (!tracks.length) return <span className="text-xs text-fg-2">{empty}</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {tracks.map((t, i) => (
        <TrackChip key={i} t={t} />
      ))}
    </span>
  );
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

/** Downloads, SDH, machine translated, made for this file. */
export function MatchMeta({ m, className }: { m: SubtitleMatch; className?: string }) {
  return (
    <span className={cn('flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-fg-2', className)}>
      <span className="inline-flex items-center gap-1" title="Downloads on OpenSubtitles">
        <Users className="size-3" />
        {compact.format(m.downloads)}
      </span>
      {m.hashMatch ? (
        <span className="inline-flex items-center gap-1 text-success">
          <BadgeCheck className="size-3" /> Made for this file
        </span>
      ) : null}
      {m.hearingImpaired ? <span>SDH</span> : null}
      {m.machineTranslated ? (
        <span className="inline-flex items-center gap-1 text-warning">
          <AlertTriangle className="size-3" /> Machine translated
        </span>
      ) : null}
    </span>
  );
}

/** One OpenSubtitles result with a Download button. */
/** `replaces`: another result is already downloaded; getting this one swaps it. */
export function MatchRow({ m, onDownload, busy, disabled, best, replaces }: { m: SubtitleMatch; onDownload: () => void; busy?: boolean; disabled?: boolean; best?: boolean; replaces?: boolean }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-fg-0" title={m.release || undefined}>
          {best && !m.downloaded ? <span className="mr-1.5 rounded-sm bg-accent/15 px-1.5 py-0.5 text-2xs font-semibold text-accent-text uppercase">Best</span> : null}
          {m.release || 'Untitled release'}
        </p>
        <MatchMeta m={m} className="mt-0.5" />
      </div>
      {m.downloaded ? (
        <span className="inline-flex h-9 shrink-0 items-center gap-1.5 px-2 text-sm font-medium text-success" data-testid="match-downloaded">
          <CheckIcon className="size-4" /> Downloaded
        </span>
      ) : (
        <Button size="sm" variant={best ? 'primary' : 'secondary'} icon={<DownloadIcon className="size-4" />} loading={busy} disabled={disabled} onClick={onDownload}>
          {replaces ? 'Use this' : 'Get'}
        </Button>
      )}
    </li>
  );
}

const entryKey = (e: Pick<MissingScanEntry, 'fileId' | 'language'>) => `${e.fileId}:${e.language}`;

/** A checkbox that can show "some" (a show with only some episodes picked). */
function Check({ checked, mixed, onChange, label, disabled }: { checked: boolean; mixed?: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!mixed && !checked;
  }, [mixed, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      onClick={(e) => e.stopPropagation()}
      className="size-4.5 shrink-0 cursor-pointer accent-[var(--accent)] disabled:cursor-default disabled:opacity-30"
    />
  );
}

/**
 * The results of a "find missing subtitles" run: films, and shows as accordions of episodes,
 * each with its best match. Every match starts picked; untick what you don't want.
 */
export function MatchPicker({
  status,
  onDownload,
  downloading,
  showGroupHeaders = true,
  footerNote,
}: {
  status: MissingScanStatus;
  onDownload: (picks: MissingScanEntry[]) => void;
  downloading: boolean;
  /** Off for a single show (the panel already says which). */
  showGroupHeaders?: boolean;
  footerNote?: ReactNode;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Sent for download from here, until the server reports them downloaded. */
  const [sent, setSent] = useState<Set<string>>(new Set());
  const seen = useRef(new Set<string>());
  const run = useRef<string | null>(null);
  const entries = useMemo(() => status.groups.flatMap((g) => g.entries), [status]);
  const found = useMemo(() => entries.filter((e) => e.state === 'found' && e.match && !e.downloaded && !sent.has(entryKey(e))), [entries, sent]);
  const done = entries.filter((e) => e.downloaded).length;
  const queued = entries.filter((e) => !e.downloaded && sent.has(entryKey(e))).length;

  // Pick each match once, as it arrives (a new run starts over); later unticks stick.
  useEffect(() => {
    if (run.current !== status.startedAt) {
      run.current = status.startedAt;
      seen.current = new Set();
      setSelected(new Set());
      setSent(new Set());
    }
    const fresh = found.map(entryKey).filter((k) => !seen.current.has(k));
    if (!fresh.length) return;
    for (const k of fresh) seen.current.add(k);
    setSelected((prev) => new Set([...prev, ...fresh]));
  }, [found, status.startedAt]);

  const toggle = (keys: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (on) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  const picked = found.filter((e) => selected.has(entryKey(e)));
  const none = entries.filter((e) => e.state === 'none' || e.state === 'error').length;
  const running = status.state === 'running';
  const pct = status.total ? Math.round((status.checked / status.total) * 100) : 0;

  return (
    <div className="flex flex-col gap-3" data-testid="match-picker">
      <div className="sticky -top-px z-10 -mx-5 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-1 bg-bg-1 px-5 py-2.5">
        <p className="mr-auto text-sm text-fg-1">
          {running ? (
            <span className="inline-flex items-center gap-2">
              <Spinner className="size-4" /> Searching {status.checked.toLocaleString()} of {status.total.toLocaleString()}… {found.length.toLocaleString()} found
            </span>
          ) : (
            <>
              <span className="font-semibold text-fg-0">{found.length.toLocaleString()}</span> to download
              {queued ? <span className="text-fg-2"> · {queued.toLocaleString()} downloading</span> : null}
              {done ? <span className="text-success"> · {done.toLocaleString()} downloaded</span> : null}
              {none ? <span className="text-fg-2"> · {none.toLocaleString()} with nothing on OpenSubtitles</span> : null}
            </>
          )}
        </p>
        <Button size="sm" variant="ghost" disabled={!found.length || picked.length === found.length} onClick={() => setSelected(new Set(found.map(entryKey)))}>
          Select all
        </Button>
        <Button size="sm" variant="ghost" data-testid="unselect-all" disabled={!picked.length} onClick={() => setSelected(new Set())}>
          Unselect all
        </Button>
        {running ? (
          <div className="h-1 w-full overflow-hidden rounded-pill bg-bg-3">
            <div className="h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
          </div>
        ) : null}
      </div>

      <ul className="flex flex-col gap-2">
        {status.groups.map((g) => {
          const gFound = g.entries.filter((e) => e.state === 'found' && e.match && !e.downloaded && !sent.has(entryKey(e)));
          const gDone = g.entries.filter((e) => e.downloaded).length;
          const gKeys = gFound.map(entryKey);
          const gPicked = gKeys.filter((k) => selected.has(k)).length;
          if (g.kind === 'movie' || !showGroupHeaders) {
            return g.entries.map((e) => (
              <EntryRow
                key={entryKey(e)}
                e={e}
                title={g.kind === 'movie' ? g.title : e.label}
                sub={g.kind === 'movie' && g.year ? String(g.year) : null}
                poster={g.kind === 'movie' ? g.poster : undefined}
                checked={selected.has(entryKey(e))}
                onChange={(v) => toggle([entryKey(e)], v)}
                multiLang={status.groups.length > 0 && entries.some((x) => x.language !== e.language)}
                queued={sent.has(entryKey(e))}
              />
            ));
          }
          return (
            <li key={g.key} className="rounded-md border border-line-2">
              <details className="group/acc">
                <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
                  <Check checked={gKeys.length > 0 && gPicked === gKeys.length} mixed={gPicked > 0} disabled={!gKeys.length} onChange={(v) => toggle(gKeys, v)} label={`Pick every episode of ${g.title}`} />
                  <Artwork image={g.poster} alt="" aspect="poster" sizes="32px" width={160} widths={[160]} className="w-8 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{g.title}</p>
                    <p className="text-xs text-fg-2">
                      {gDone ? `${gDone} of ${g.entries.length} downloaded · ` : ''}
                      {gFound.length ? `${gFound.length} to download · ${gPicked} picked` : gDone === g.entries.length ? 'all done' : `${g.entries.length - gDone} without a match`}
                    </p>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-fg-2 transition-transform group-open/acc:rotate-90" />
                </summary>
                <ul className="flex flex-col border-t border-line-1 px-3 pb-1">
                  {g.entries.map((e, i) => {
                    const newSeason = i === 0 || g.entries[i - 1]!.seasonNumber !== e.seasonNumber;
                    return (
                      <SeasonBreak key={entryKey(e)} label={newSeason ? (e.seasonNumber === 0 ? 'Specials' : `Season ${e.seasonNumber ?? '?'}`) : null}>
                        <EntryRow e={e} title={e.label} checked={selected.has(entryKey(e))} onChange={(v) => toggle([entryKey(e)], v)} multiLang={entries.some((x) => x.language !== e.language)} queued={sent.has(entryKey(e))} flat />
                      </SeasonBreak>
                    );
                  })}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>

      <div className="sticky -bottom-5 z-10 -mx-5 mt-1 flex flex-wrap items-center gap-3 border-t border-line-1 bg-bg-1 px-5 py-3">
        <p className="mr-auto max-w-md text-xs text-fg-2">{footerNote}</p>
        <Button variant="primary" data-testid="download-picked" disabled={!picked.length} loading={downloading} icon={<DownloadIcon className="size-4" />} onClick={() => {
            onDownload(picked);
            const keys = picked.map(entryKey);
            setSent((prev) => new Set([...prev, ...keys]));
            setSelected((prev) => new Set([...prev].filter((k) => !keys.includes(k))));
          }}>
          Download {picked.length ? picked.length.toLocaleString() : ''} {picked.length === 1 ? 'subtitle' : 'subtitles'}
        </Button>
      </div>
    </div>
  );
}

function SeasonBreak({ label, children }: { label: string | null; children: ReactNode }) {
  return (
    <>
      {label ? <li className="pt-2.5 pb-1 text-2xs font-semibold tracking-wide text-fg-2 uppercase">{label}</li> : null}
      {children}
    </>
  );
}

function EntryRow({
  e,
  title,
  sub,
  poster,
  checked,
  onChange,
  multiLang,
  flat,
  queued,
}: {
  e: MissingScanEntry;
  title: string;
  sub?: string | null;
  poster?: ImageRef | null;
  checked: boolean;
  onChange: (v: boolean) => void;
  multiLang: boolean;
  flat?: boolean;
  queued?: boolean;
}) {
  const ok = e.state === 'found' && !!e.match && !e.downloaded && !queued;
  return (
    <li className={cn('flex items-center gap-3', flat ? 'py-2' : 'rounded-md border border-line-2 px-3 py-2.5', !ok && !e.downloaded && !queued && 'opacity-60')} data-testid="match-entry">
      <Check checked={ok && checked} disabled={!ok} onChange={onChange} label={`Download subtitles for ${title}`} />
      {poster !== undefined ? <Artwork image={poster} alt="" aspect="poster" sizes="32px" width={160} widths={[160]} className="w-8 shrink-0" /> : null}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          {title}
          {sub ? <span className="text-fg-2"> · {sub}</span> : null}
          {multiLang ? <span className="ml-1.5 text-xs text-fg-2">({languageName(e.language)})</span> : null}
        </p>
        {e.downloaded ? (
          <p className="flex items-center gap-1 text-xs text-success">
            <CheckIcon className="size-3" /> Downloaded
          </p>
        ) : queued ? (
          <p className="flex items-center gap-1 text-xs text-fg-1">
            <Clock className="size-3" /> Downloading… (waits for tomorrow if today’s limit is used up)
          </p>
        ) : e.state === 'pending' ? (
          <p className="text-xs text-fg-3">Waiting to search…</p>
        ) : e.state === 'none' ? (
          <p className="text-xs text-fg-2">Nothing on OpenSubtitles</p>
        ) : e.state === 'error' ? (
          <p className="truncate text-xs text-danger" title={e.error}>
            Search failed: {e.error}
          </p>
        ) : e.match ? (
          <>
            <p className="truncate text-xs text-fg-1" title={e.match.release || undefined}>
              {e.match.release || 'Untitled release'}
            </p>
            <MatchMeta m={e.match} />
          </>
        ) : null}
      </div>
      {ok && e.matches > 1 ? <span className="hidden shrink-0 text-xs text-fg-3 sm:inline">best of {e.matches}</span> : null}
    </li>
  );
}
