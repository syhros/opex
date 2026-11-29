/**
 * "Search for" a film, show, season or episode on Prowlarr's indexers and send the chosen
 * release to qBittorrent. Matching releases come first; the rest sit behind "Show all".
 */
import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Download, Search } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { Release, ReleaseHdr, ReleaseSearchInput } from '@opex/shared';
import { errorMessage, isApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatBytes, formatRelative } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useGrab, useReleaseSearch } from '@/queries/downloads';
import { Button, IconButton, Spinner } from '@/components/ui/Button';
import { Select } from '@/components/ui/Controls';
import { Sheet } from '@/components/ui/Sheet';

type Sort = 'best' | 'seeders' | 'size' | 'newest';

/** Resolution filter buckets; "sd" also takes releases whose name gives no resolution. */
type Res = '2160p' | '1080p' | '720p' | 'sd';
const RES_BUCKETS: { id: Res; label: string }[] = [
  { id: '2160p', label: '4K' },
  { id: '1080p', label: '1080p' },
  { id: '720p', label: '720p' },
  { id: 'sd', label: 'SD / other' },
];
function bucketOf(r: Release): Res {
  const res = r.quality.resolution;
  return res === '2160p' || res === '1080p' || res === '720p' ? res : 'sd';
}

/** HDR filter buckets: a release's HDR formats, or "sdr" when the name gives none. */
type Hdr = ReleaseHdr | 'sdr';
const HDR_BUCKETS: { id: Hdr; label: string }[] = [
  { id: 'dv', label: 'Dolby Vision' },
  { id: 'hdr10+', label: 'HDR10+' },
  { id: 'hdr10', label: 'HDR10' },
  { id: 'hlg', label: 'HLG' },
  { id: 'sdr', label: 'No HDR' },
];
const HDR_LABEL = Object.fromEntries(HDR_BUCKETS.map((b) => [b.id, b.label])) as Record<
  Hdr,
  string
>;

function hdrOf(r: Release): Hdr[] {
  return r.quality.hdrFormats?.length ? r.quality.hdrFormats : ['sdr'];
}

/** A multi-pick filter remembered on this device; empty = no filter. */
function usePickedFilter<T extends string>(key: string, valid: readonly { id: T }[]) {
  const [picked, setPicked] = useState<T[]>(() => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(v) ? v.filter((x): x is T => valid.some((b) => b.id === x)) : [];
    } catch {
      return [];
    }
  });
  const save = (list: T[]) => {
    try {
      if (list.length) localStorage.setItem(key, JSON.stringify(list));
      else localStorage.removeItem(key);
    } catch {
      // Storage off (private mode): the filter still works for this visit.
    }
  };
  const toggle = (id: T) =>
    setPicked((cur) => {
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      save(next);
      return next;
    });
  const clear = () => {
    save([]);
    setPicked([]);
  };
  return { picked, toggle, clear };
}

export interface ReleaseSearchTarget {
  kind: 'movie' | 'show';
  tmdbId: number;
  title: string;
  year: number | null;
  /** Shows: the season numbers to offer. */
  seasons?: number[];
  season?: number | null;
  episode?: number | null;
}

export function ReleaseSearchDialog({
  target,
  open,
  onOpenChange,
}: {
  target: ReleaseSearchTarget;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Search for ${target.title}`}
      description="Results from your Prowlarr indexers. The pick downloads in qBittorrent and lands in your library, renamed."
      width="xl"
      testId="release-search"
    >
      {open ? <ReleaseSearch target={target} onDone={() => onOpenChange(false)} /> : null}
    </Sheet>
  );
}

function ReleaseSearch({ target, onDone }: { target: ReleaseSearchTarget; onDone: () => void }) {
  const [season, setSeason] = useState<string>(
    target.season != null
      ? String(target.season)
      : target.kind === 'show' && target.seasons?.length
        ? String(target.seasons.at(-1))
        : 'all',
  );
  const [episode, setEpisode] = useState<string>(
    target.episode != null ? String(target.episode) : '',
  );
  const [text, setText] = useState('');
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [sort, setSort] = useState<Sort>('best');
  const [showAll, setShowAll] = useState(false);
  const resFilter = usePickedFilter<Res>('opex.releaseResolutions', RES_BUCKETS);
  const hdrFilter = usePickedFilter<Hdr>('opex.releaseHdr', HDR_BUCKETS);
  const resolutions = resFilter.picked;
  const hdrs = hdrFilter.picked;
  const clearFilters = () => {
    resFilter.clear();
    hdrFilter.clear();
  };

  const input = useMemo<ReleaseSearchInput>(() => {
    const s = target.kind === 'show' && season !== 'all' ? Number(season) : null;
    const e = s !== null && /^\d+$/.test(episode) ? Number(episode) : null;
    return {
      kind: target.kind,
      tmdbId: target.tmdbId,
      season: s,
      episode: e,
      ...(query ? { query } : {}),
    };
  }, [target.kind, target.tmdbId, season, episode, query]);
  const q = useReleaseSearch(input);
  const grab = useGrab();

  const releases = useMemo(() => {
    const list = (q.data?.releases ?? []).slice();
    if (sort === 'seeders') list.sort((a, b) => (b.seeders ?? -1) - (a.seeders ?? -1));
    if (sort === 'size') list.sort((a, b) => b.size - a.size);
    if (sort === 'newest')
      list.sort((a, b) => (b.publishDate ?? '').localeCompare(a.publishDate ?? ''));
    return list;
  }, [q.data, sort]);
  const matching = releases.filter((r) => r.matches);
  const pool = showAll || !matching.length ? releases : matching;
  const resOk = (r: Release) => !resolutions.length || resolutions.includes(bucketOf(r));
  const hdrOk = (r: Release) => !hdrs.length || hdrOf(r).some((h) => hdrs.includes(h));
  // Each row's counts take the other row's filter into account.
  const resCount = (id: Res) => pool.filter((r) => hdrOk(r) && bucketOf(r) === id).length;
  const hdrCount = (id: Hdr) => pool.filter((r) => resOk(r) && hdrOf(r).includes(id)).length;
  const shown = pool.filter((r) => resOk(r) && hdrOk(r));
  const filterNames = [
    resolutions.map((id) => RES_BUCKETS.find((b) => b.id === id)?.label).join(' or '),
    hdrs.map((id) => HDR_LABEL[id]).join(' or '),
  ]
    .filter(Boolean)
    .join(' + ');

  const [retrying, setRetrying] = useState<string | null>(null);
  const get = async (r: Release) => {
    const fail = (e: unknown) =>
      toast({
        title: 'Couldn’t start that download',
        description: errorMessage(e),
        variant: 'error',
      });
    const sent = () => {
      toast({ title: 'Sent to qBittorrent', description: r.title });
      onDone();
    };
    try {
      await grab.mutateAsync(r.id);
      return sent();
    } catch (e) {
      // Results are only held for a while (and not across a server restart): search again
      // and take the same release from the fresh results.
      if (!isApiError(e) || e.code !== 'release_expired') return fail(e);
    }
    setRetrying(r.id);
    try {
      const fresh = await q.refetch();
      const again = fresh.data?.releases.find(
        (x) => x.title === r.title && x.indexer === r.indexer && x.size === r.size,
      );
      if (!again) return fail(new Error('That release isn’t in the results any more'));
      await grab.mutateAsync(again.id);
      sent();
    } catch (e) {
      fail(e);
    } finally {
      setRetrying(null);
    }
  };

  const notSetUp = isApiError(q.error) && /not_set_up$/.test(q.error.code);

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(text.trim() || undefined);
        }}
      >
        {target.kind === 'show' ? (
          <>
            <label className="flex flex-col gap-1 text-xs text-fg-2">
              Season
              {target.seasons?.length ? (
                <Select
                  value={season}
                  onChange={(e) => setSeason(e.target.value)}
                  data-testid="release-season"
                  uiSize="sm"
                  className="w-36"
                >
                  <option value="all">Whole show</option>
                  {target.seasons.map((n) => (
                    <option key={n} value={String(n)}>
                      {n === 0 ? 'Specials' : `Season ${n}`}
                    </option>
                  ))}
                </Select>
              ) : (
                <input
                  value={season === 'all' ? '' : season}
                  onChange={(e) =>
                    setSeason(e.target.value.replace(/\D/g, '').slice(0, 3) || 'all')
                  }
                  inputMode="numeric"
                  placeholder="All"
                  data-testid="release-season"
                  className="h-9 w-20 rounded-md border border-line-2 bg-bg-2 px-2 text-sm text-fg-0"
                />
              )}
            </label>
            {season !== 'all' ? (
              <label className="flex flex-col gap-1 text-xs text-fg-2">
                Episode
                <input
                  value={episode}
                  onChange={(e) => setEpisode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  inputMode="numeric"
                  placeholder="All"
                  data-testid="release-episode"
                  className="h-9 w-20 rounded-md border border-line-2 bg-bg-2 px-2 text-sm text-fg-0"
                />
              </label>
            ) : null}
          </>
        ) : null}
        <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs text-fg-2">
          <span className="sr-only sm:not-sr-only">Search text</span>
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={q.data?.query ?? 'Searching…'}
            aria-label="Search text"
            className="h-9 rounded-md border border-line-2 bg-bg-2 px-2.5 text-sm text-fg-0"
          />
        </label>
        {/* Icon only on a phone; the wrappers do the hiding (classes on the buttons don't merge). */}
        <span className="flex sm:hidden">
          <IconButton type="submit" label="Search" size="sm" className="border border-line-2">
            <Search className="size-4" />
          </IconButton>
        </span>
        <span className="hidden sm:flex">
          <Button type="submit" size="sm" icon={<Search className="size-4" />}>
            Search
          </Button>
        </span>
      </form>

      {/* Phones and tablets: sort, then a row per filter. Desktop (a wide panel): all on one row. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-5 lg:gap-y-2">
      <div className="flex items-center gap-2 lg:order-last lg:ml-auto">
        <label className="flex items-center gap-1.5 text-xs text-fg-2">
          Sort
          <Select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
            uiSize="xs"
            className="w-auto"
            data-testid="release-sort"
          >
            <option value="best">Best match</option>
            <option value="seeders">Seeders</option>
            <option value="size">Size</option>
            <option value="newest">Newest</option>
          </Select>
        </label>
        {q.data && matching.length && matching.length < releases.length ? (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="ml-auto text-xs text-fg-2 underline-offset-2 hover:text-fg-0 hover:underline"
          >
            {showAll ? `Only matches (${matching.length})` : `Show all ${releases.length}`}
          </button>
        ) : null}
      </div>

      <FilterRow label="Quality" testId="release-resolutions">
        <FilterChip active={!resolutions.length} onClick={resFilter.clear}>
          Any
        </FilterChip>
        {RES_BUCKETS.map((b) => (
          <FilterChip
            key={b.id}
            active={resolutions.includes(b.id)}
            onClick={() => resFilter.toggle(b.id)}
            count={q.data ? resCount(b.id) : null}
            testId={`release-res-${b.id}`}
          >
            {b.label}
          </FilterChip>
        ))}
      </FilterRow>

      <FilterRow label="HDR" testId="release-hdr">
        <FilterChip active={!hdrs.length} onClick={hdrFilter.clear}>
          Any
        </FilterChip>
        {HDR_BUCKETS.filter(
          // HLG is rare: offer it only when a result has it (or it is already picked).
          (b) => b.id !== 'hlg' || hdrs.includes('hlg') || (q.data && hdrCount('hlg') > 0),
        ).map((b) => (
          <FilterChip
            key={b.id}
            active={hdrs.includes(b.id)}
            onClick={() => hdrFilter.toggle(b.id)}
            count={q.data ? hdrCount(b.id) : null}
            testId={`release-hdr-${b.id}`}
          >
            {b.label}
          </FilterChip>
        ))}
      </FilterRow>
      </div>

      {q.isFetching && !q.data ? (
        <div className="flex items-center gap-2 py-10 text-sm text-fg-2">
          <Spinner className="size-5" /> Asking your indexers… this can take a little while.
        </div>
      ) : notSetUp ? (
        <p className="rounded-md border border-line-2 bg-bg-2 p-4 text-sm text-fg-1">
          {errorMessage(q.error)}.{' '}
          <Link
            to="/admin"
            search={{ tab: 'downloads' }}
            className="font-medium text-accent hover:underline"
          >
            Open Downloads settings
          </Link>
        </p>
      ) : q.isError ? (
        <p className="rounded-md border border-danger/40 bg-danger/10 p-4 text-sm text-fg-0">
          {errorMessage(q.error)}
        </p>
      ) : q.data && !releases.length ? (
        <p className="py-8 text-center text-sm text-fg-2">
          No releases found for “{q.data.query}”. Try other search text.
        </p>
      ) : q.data && !shown.length ? (
        <p className="py-8 text-center text-sm text-fg-2">
          No releases match {filterNames}
          {pool.length < releases.length ? ' among the matches' : ''}.{' '}
          <button
            type="button"
            onClick={clearFilters}
            className="font-medium text-accent hover:underline"
          >
            Clear the filters ({pool.length})
          </button>
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line-1" data-testid="release-list">
          {shown.map((r) => (
            <ReleaseRow
              key={r.id}
              r={r}
              busy={retrying === r.id || (grab.isPending && grab.variables === r.id)}
              disabled={grab.isPending || retrying !== null}
              onGet={() => void get(r)}
            />
          ))}
        </ul>
      )}
      {q.isFetching && q.data ? <p className="text-xs text-fg-2">Refreshing…</p> : null}
    </div>
  );
}

/** One line of filter chips; on a phone it scrolls sideways instead of wrapping. */
function FilterRow({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid={testId}>
      <span className="w-12 shrink-0 text-xs text-fg-2 lg:w-auto">{label}</span>
      <div className="no-scrollbar -mr-4 flex min-w-0 flex-1 gap-1.5 overflow-x-auto pr-4 sm:mr-0 sm:flex-wrap sm:overflow-visible sm:pr-0 lg:flex-none lg:flex-nowrap">
        {children}
      </div>
    </div>
  );
}

function FilterChip({
  active,
  count,
  onClick,
  testId,
  children,
}: {
  active: boolean;
  count?: number | null;
  onClick: () => void;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      data-testid={testId}
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-1 rounded-pill border px-2.5 text-xs font-medium whitespace-nowrap transition-colors',
        active
          ? 'border-transparent bg-fg-0 text-bg-0'
          : 'border-line-2 bg-bg-1 text-fg-1 hover:border-line-3 hover:text-fg-0',
        count === 0 && !active && 'opacity-50',
      )}
    >
      {children}
      {count != null ? (
        <span className={cn('tabular text-2xs', active ? 'opacity-70' : 'text-fg-2')}>{count}</span>
      ) : null}
    </button>
  );
}

function qualityChips(r: Release): string[] {
  const q = r.quality;
  const src = {
    remux: 'Remux',
    bluray: 'Blu-ray',
    'web-dl': 'WEB-DL',
    webrip: 'WEBRip',
    hdtv: 'HDTV',
    dvd: 'DVD',
    cam: 'CAM',
  } as const;
  const hdr = q.hdrFormats?.length
    ? q.hdrFormats.map((h) => HDR_LABEL[h])
    : q.hdr
      ? [{ dv: 'Dolby Vision', 'hdr10+': 'HDR10+', hdr: 'HDR' }[q.hdr]]
      : [];
  const codec = { hevc: 'HEVC', avc: 'H.264', av1: 'AV1', xvid: 'XviD' } as const;
  return [
    q.resolution === '2160p' ? '4K' : q.resolution,
    q.source ? src[q.source] : null,
    ...hdr,
    q.codec ? codec[q.codec] : null,
    q.audio,
    r.seasons.length > 1
      ? `S${r.seasons[0]}–S${r.seasons.at(-1)}`
      : r.seasons.length === 1
        ? r.episode !== null
          ? `S${r.seasons[0]}E${r.episode}`
          : `Season ${r.seasons[0]}`
        : null,
  ].filter((x): x is string => !!x);
}

function ReleaseRow({
  r,
  busy,
  disabled,
  onGet,
}: {
  r: Release;
  busy: boolean;
  disabled: boolean;
  onGet: () => void;
}) {
  return (
    <li
      className={cn('flex items-start gap-3 py-3', !r.matches && 'opacity-60')}
      data-testid="release-row"
    >
      <div className="min-w-0 flex-1">
        <p className="break-all text-sm font-medium leading-snug text-fg-0">{r.title}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {qualityChips(r).map((c) => (
            <span
              key={c}
              className="rounded-xs border border-line-3 px-1.5 py-px text-2xs font-semibold tracking-wide text-fg-1"
            >
              {c}
            </span>
          ))}
          {r.warning ? (
            <span className="rounded-xs bg-warning/15 px-1.5 py-px text-2xs font-semibold text-warning">
              {r.warning}
            </span>
          ) : null}
        </div>
        <p className="tabular mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-2">
          <span className="font-medium text-fg-1">{formatBytes(r.size)}</span>
          <span
            className={cn(
              'inline-flex items-center gap-0.5',
              (r.seeders ?? 0) >= 10
                ? 'text-success'
                : (r.seeders ?? 0) > 0
                  ? 'text-fg-1'
                  : 'text-danger',
            )}
            title="Seeders"
          >
            <ArrowUp className="size-3" />
            {r.seeders ?? '?'}
          </span>
          <span className="inline-flex items-center gap-0.5" title="Leechers">
            <ArrowDown className="size-3" />
            {r.leechers ?? '?'}
          </span>
          {r.publishDate ? <span>{formatRelative(r.publishDate)}</span> : null}
          {r.infoUrl ? (
            <a
              href={r.infoUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="hover:text-fg-0 hover:underline"
            >
              {r.indexer}
            </a>
          ) : (
            <span>{r.indexer}</span>
          )}
        </p>
      </div>
      <Button
        size="sm"
        variant={r.matches ? 'primary' : 'secondary'}
        onClick={onGet}
        disabled={disabled}
        loading={busy}
        icon={<Download className="size-4" />}
        data-testid="release-get"
      >
        Get
      </Button>
    </li>
  );
}
