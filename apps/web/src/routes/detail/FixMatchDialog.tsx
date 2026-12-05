/** Admin: Fix match (TMDB search → pick → lock), alternate artwork, and field edits. */
import * as Tabs from '@radix-ui/react-tabs';
import { Check, Search, Upload } from 'lucide-react';
import type { ItemDetail } from '@opex/shared';
import { useRef, useState, type FormEvent } from 'react';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useDebounced } from '@/lib/hooks';
import { useDiscover } from '@/queries/discover';
import { useApplyMatch, useArtwork, useMatchSearch, usePatchItem, useSelectArtwork, useUploadArtwork } from '@/queries/items';
import { useTmdbArtwork } from '@/queries/lists';
import { Button } from '@/components/ui/Button';
import { Field, Segmented, Select, Switch } from '@/components/ui/Controls';
import { Sheet } from '@/components/ui/Sheet';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { toast } from '@/lib/toast';

const tab = 'h-10 flex-1 rounded-pill text-sm font-medium text-fg-2 data-[state=active]:bg-bg-4 data-[state=active]:text-fg-0';

export function FixMatchDialog({ item, open, onOpenChange }: { item: ItemDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Fix match" description={item.files[0]?.path ?? item.title} side="center" className="!max-w-2xl">
      <Tabs.Root defaultValue="match">
        <Tabs.List className="mb-4 flex rounded-pill border border-line-2 bg-bg-2 p-1" aria-label="Fix match sections">
          <Tabs.Trigger value="match" className={tab}>
            Match
          </Tabs.Trigger>
          <Tabs.Trigger value="artwork" className={tab}>
            Artwork
          </Tabs.Trigger>
          <Tabs.Trigger value="edit" className={tab}>
            Details
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="match">
          <MatchTab item={item} onDone={() => onOpenChange(false)} />
        </Tabs.Content>
        <Tabs.Content value="artwork">
          <ArtworkTab item={item} />
        </Tabs.Content>
        <Tabs.Content value="edit">
          <EditTab item={item} onDone={() => onOpenChange(false)} />
        </Tabs.Content>
      </Tabs.Root>
    </Sheet>
  );
}

function MatchTab({ item, onDone }: { item: ItemDetail; onDone: () => void }) {
  const [q, setQ] = useState(item.title);
  const [year, setYear] = useState(item.year ? String(item.year) : '');
  const [submitted, setSubmitted] = useState<{ q: string; year: string } | null>(null);
  const [lock, setLock] = useState(true);
  const results = useMatchSearch(item.id, submitted?.q ?? '', submitted?.year ?? '', !!submitted);
  const apply = useApplyMatch(item.id);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted({ q: q.trim(), year: year.trim() });
  };
  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex gap-2">
        <input className="field" aria-label="Title" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title" />
        <input className="field w-24" aria-label="Year" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="Year" />
        <Button type="submit" variant="primary" icon={<Search className="size-4" />} aria-label="Search TMDB">
          <span className="max-sm:sr-only">Search</span>
        </Button>
      </form>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>Lock match (future scans won’t change it)</span>
        <Switch checked={lock} onCheckedChange={setLock} label="Lock match" />
      </label>
      {results.isFetching ? (
        Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-20" />)
      ) : results.isError ? (
        <ErrorState error={results.error} onRetry={() => void results.refetch()} compact />
      ) : (
        <ul className="flex flex-col gap-2">
          {(results.data ?? []).map((c) => (
            <li key={`${c.kind}-${c.tmdbId}`}>
              <button
                type="button"
                disabled={apply.isPending}
                onClick={() =>
                  apply.mutate(
                    { tmdbId: c.tmdbId, lock },
                    {
                      onSuccess: () => {
                        toast({ title: 'Match updated', description: `${c.title}${c.year ? ` (${c.year})` : ''}`, variant: 'success' });
                        onDone();
                      },
                      onError: (e) => toast({ title: 'Couldn’t apply match', description: errorMessage(e), variant: 'error' }),
                    },
                  )
                }
                className={cn('flex w-full gap-3 rounded-md border border-line-1 p-2 text-left hover:bg-bg-2', item.tmdbId === c.tmdbId && 'border-accent')}
              >
                {c.posterUrl ? (
                  <img src={c.posterUrl} alt="" width={56} height={84} loading="lazy" className="h-[84px] w-14 shrink-0 rounded-sm object-cover" />
                ) : (
                  <div className="h-[84px] w-14 shrink-0 rounded-sm bg-bg-3" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">
                    {c.title} {c.year ? <span className="font-normal text-fg-2">({c.year})</span> : null}
                  </span>
                  <span className="block text-xs text-fg-2">
                    {c.kind === 'movie' ? 'Film' : 'TV'} · TMDB {c.tmdbId} · {Math.round(c.score * 100)}% match
                  </span>
                  {c.overview ? <span className="mt-1 line-clamp-2 block text-xs text-fg-1">{c.overview}</span> : null}
                </span>
                {item.tmdbId === c.tmdbId ? <Check className="size-5 text-accent-text" aria-label="Current match" /> : null}
              </button>
            </li>
          ))}
          {submitted && results.data?.length === 0 ? <li className="py-6 text-center text-sm text-fg-2">No TMDB results. Try another title or year.</li> : null}
        </ul>
      )}
    </div>
  );
}

type ArtType = 'poster' | 'backdrop' | 'logo';
const ART_NOUN: Record<ArtType, string> = { poster: 'poster', backdrop: 'backdrop', logo: 'logo' };

function ArtworkTab({ item }: { item: ItemDetail }) {
  const [type, setType] = useState<ArtType>('poster');
  const [borrowing, setBorrowing] = useState(false);
  const art = useArtwork(item.id, type, true);
  const select = useSelectArtwork(item.id);
  const upload = useUploadArtwork(item.id);
  const fileInput = useRef<HTMLInputElement>(null);
  const onFile = (file: File | undefined) => {
    if (!file) return;
    upload.mutate(
      { type, file },
      {
        onSuccess: () => toast({ title: 'Artwork updated', variant: 'success' }),
        onError: (err) => toast({ title: 'Couldn’t use that image', description: errorMessage(err), variant: 'error' }),
      },
    );
  };
  if (borrowing) return <BorrowArtwork itemId={item.id} type={type} onBack={() => setBorrowing(false)} />;
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        label="Artwork type"
        value={type}
        onChange={setType}
        options={[
          { value: 'poster', label: 'Posters' },
          { value: 'backdrop', label: 'Backdrops' },
          { value: 'logo', label: 'Logos' },
        ]}
      />
      <div className="flex flex-wrap gap-2">
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          data-testid="artwork-upload"
          aria-label={`Upload a ${ART_NOUN[type]}`}
          onChange={(e) => {
            onFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <Button size="sm" onClick={() => fileInput.current?.click()} loading={upload.isPending}>
          <Upload className="size-4" aria-hidden /> Upload {ART_NOUN[type]}
        </Button>
        <Button size="sm" onClick={() => setBorrowing(true)}>
          <Search className="size-4" aria-hidden /> From another title
        </Button>
      </div>
      {art.isError ? <ErrorState error={art.error} onRetry={() => void art.refetch()} compact /> : null}
      <ul className={cn('grid gap-2', type === 'poster' ? 'grid-cols-3 sm:grid-cols-4' : 'grid-cols-2')}>
        {art.isPending
          ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className={type === 'poster' ? 'aspect-[2/3]' : 'aspect-video'} />)
          : (art.data ?? []).map((a) => (
              <li key={a.sourcePath}>
                <button
                  type="button"
                  aria-pressed={a.selected}
                  aria-label={`Use this ${type}${a.language ? ` (${a.language})` : ''}`}
                  onClick={() =>
                    !a.selected &&
                    select.mutate(
                      { type, sourcePath: a.sourcePath },
                      { onSuccess: () => toast({ title: 'Artwork updated', variant: 'success' }), onError: () => toast({ title: 'Couldn’t set artwork', variant: 'error' }) },
                    )
                  }
                  className={cn(
                    'relative block w-full overflow-hidden rounded-md border-2 bg-bg-2',
                    type === 'poster' ? 'aspect-[2/3]' : 'aspect-video',
                    a.selected ? 'border-accent' : 'border-transparent hover:border-line-3',
                  )}
                >
                  <img src={a.url} alt="" loading="lazy" width={a.width ?? 300} height={a.height ?? 450} className={cn('size-full', type === 'logo' ? 'object-contain p-2' : 'object-cover')} />
                  {a.language ? <span className="absolute bottom-1 left-1 rounded-xs bg-black/60 px-1 text-2xs uppercase text-white">{a.language}</span> : null}
                </button>
              </li>
            ))}
      </ul>
      {art.data?.length === 0 ? <p className="text-center text-sm text-fg-2">No alternatives on TMDB. Upload one, or borrow one from another title.</p> : null}
    </div>
  );
}

/** Pick artwork from any TMDB film or show (e.g. the parent show of a spin-off TMDB doesn't list). */
function BorrowArtwork({ itemId, type, onBack }: { itemId: number; type: ArtType; onBack: () => void }) {
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);
  const results = useDiscover(q, true);
  const [title, setTitle] = useState<{ kind: 'movie' | 'show'; tmdbId: number; name: string } | null>(null);
  const art = useTmdbArtwork(title?.kind ?? null, title?.tmdbId ?? null);
  const select = useSelectArtwork(itemId);
  const list = type === 'poster' ? (art.data?.posters ?? []) : type === 'logo' ? (art.data?.logos ?? []) : (art.data?.backdrops ?? []);
  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={title ? () => setTitle(null) : onBack} className="self-start text-sm text-fg-2 hover:text-fg-0">
        ← {title ? title.name : 'Back'}
      </button>
      {title ? (
        art.isPending ? (
          <div className="grid grid-cols-3 gap-2">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className={type === 'poster' ? 'aspect-[2/3]' : 'aspect-video'} />
            ))}
          </div>
        ) : list.length === 0 ? (
          <p className="py-6 text-center text-sm text-fg-2">TMDB has no {ART_NOUN[type]}s for this title.</p>
        ) : (
          <ul className={cn('grid gap-2', type === 'poster' ? 'grid-cols-3 sm:grid-cols-4' : 'grid-cols-2')} data-testid="borrow-art-grid">
            {list.map((a) => (
              <li key={a.path}>
                <button
                  type="button"
                  disabled={select.isPending}
                  aria-label={`Use this ${ART_NOUN[type]}`}
                  onClick={() =>
                    select.mutate(
                      { type, sourcePath: a.path },
                      {
                        onSuccess: () => {
                          toast({ title: 'Artwork updated', variant: 'success' });
                          onBack();
                        },
                        onError: (err) => toast({ title: 'Couldn’t use that image', description: errorMessage(err), variant: 'error' }),
                      },
                    )
                  }
                  className={cn(
                    'block w-full overflow-hidden rounded-md bg-bg-2 ring-accent hover:ring-2',
                    type === 'poster' ? 'aspect-[2/3]' : type === 'logo' ? 'bg-[repeating-conic-gradient(#2a2a2e_0_25%,#1c1c1f_0_50%)] bg-[length:16px_16px] p-3' : 'aspect-video',
                  )}
                >
                  <img src={a.url} alt="" loading="lazy" referrerPolicy="no-referrer" className={cn('w-full', type === 'logo' ? 'h-16 object-contain' : 'h-full object-cover')} />
                </button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-2" aria-hidden />
            <input autoFocus className="field pl-9" type="search" placeholder="Search any film or show" aria-label="Search TMDB" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <ul className="flex flex-col">
            {(results.data ?? []).map((r) => (
              <li key={`${r.kind}${r.tmdbId}`}>
                <button type="button" onClick={() => setTitle({ kind: r.kind, tmdbId: r.tmdbId, name: r.title })} className="flex w-full items-center gap-3 rounded-md py-1.5 text-left hover:bg-bg-3/60">
                  <div className="aspect-[2/3] w-10 shrink-0 overflow-hidden rounded-xs bg-bg-3">{r.posterUrl ? <img src={r.posterUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" /> : null}</div>
                  <span className="min-w-0 flex-1 truncate font-medium">{r.title}</span>
                  <span className="text-xs text-fg-2">{[r.kind === 'show' ? 'TV' : 'Film', r.year].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            ))}
            {q.length >= 2 && results.data && results.data.length === 0 ? <li className="py-6 text-center text-sm text-fg-2">No matches.</li> : null}
            {results.isError ? <li className="py-6 text-center text-sm text-fg-2">{errorMessage(results.error)}</li> : null}
          </ul>
        </>
      )}
    </div>
  );
}

function EditTab({ item, onDone }: { item: ItemDetail; onDone: () => void }) {
  const patch = usePatchItem(item.id);
  const [title, setTitle] = useState(item.title);
  const [sortTitle, setSortTitle] = useState(item.sortTitle);
  const [year, setYear] = useState(item.year ? String(item.year) : '');
  const [overview, setOverview] = useState(item.overview ?? '');
  const [tagline, setTagline] = useState(item.tagline ?? '');
  const [lock, setLock] = useState(true);
  const [anime, setAnime] = useState<'auto' | 'yes' | 'no'>(item.anime?.set === true ? 'yes' : item.anime?.set === false ? 'no' : 'auto');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    patch.mutate(
      {
        title: title.trim(),
        sortTitle: sortTitle.trim(),
        year: year ? Number(year) : null,
        overview: overview || null,
        tagline: tagline || null,
        lock,
        ...(item.anime ? { anime: anime === 'auto' ? null : anime === 'yes' } : {}),
      },
      {
        onSuccess: () => {
          toast({ title: 'Details saved', variant: 'success' });
          onDone();
        },
        onError: (err) => toast({ title: 'Couldn’t save', description: errorMessage(err), variant: 'error' }),
      },
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Title" htmlFor="e-title">
        <input id="e-title" className="field" value={title} onChange={(e) => setTitle(e.target.value)} required />
      </Field>
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        <Field label="Sort title" htmlFor="e-sort">
          <input id="e-sort" className="field" value={sortTitle} onChange={(e) => setSortTitle(e.target.value)} />
        </Field>
        <Field label="Year" htmlFor="e-year">
          <input id="e-year" className="field" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))} />
        </Field>
      </div>
      <Field label="Tagline" htmlFor="e-tag">
        <input id="e-tag" className="field" value={tagline} onChange={(e) => setTagline(e.target.value)} />
      </Field>
      <Field label="Overview" htmlFor="e-ov">
        <textarea id="e-ov" className="field min-h-28" value={overview} onChange={(e) => setOverview(e.target.value)} />
      </Field>
      {item.anime ? (
        <Field label="Anime" htmlFor="e-anime" hint="Anime episode numbers that TMDB counts differently (“Show - 112”, a season in parts) are put right using AniList.">
          <Select id="e-anime" value={anime} onChange={(e) => setAnime(e.target.value as typeof anime)}>
            <option value="auto">Go by TMDB ({item.anime.auto ? 'anime' : 'not anime'})</option>
            <option value="yes">Anime</option>
            <option value="no">Not anime</option>
          </Select>
        </Field>
      ) : null}
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>Lock these fields against metadata refreshes</span>
        <Switch checked={lock} onCheckedChange={setLock} label="Lock fields" />
      </label>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={patch.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
