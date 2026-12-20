/**
 * Settings → Server → Intros & credits: which series have their intros and end credits found,
 * each episode's markers with a preview, setting them by hand, and finding a hand-set one in
 * the other episodes.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Minus, Pause, Play, Plus, RefreshCw, Search } from 'lucide-react';
import type { IntroApplyResult, IntroEpisode, IntroMarkerInput, IntroShowResponse, IntroShowsResponse, IntroShowSummary, MarkerSource } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { getCapabilities } from '@/lib/capabilities';
import { cn } from '@/lib/cn';
import { formatClock, plural } from '@/lib/format';
import { imageUrl } from '@/lib/images';
import { toast } from '@/lib/toast';
import { Button, IconButton } from '@/components/ui/Button';
import { Chip, Segmented } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';
import { Dialog } from '@/components/ui/Sheet';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { usePlaybackSession } from '@/routes/player/usePlaybackSession';

const KEY = ['admin', 'intros'];

const SOURCE_LABEL: Record<MarkerSource, string> = {
  chapter: 'chapter',
  audio: 'sound',
  video: 'picture',
  'audio+video': 'sound and picture',
  manual: 'set by hand',
  template: 'from a hand-set one',
};

type Filter = 'all' | 'missing' | 'unchecked' | 'manual';

/** " 1,234 left to read, catching up after the update (12 seasons queued)." — or nothing when caught up. */
function introBacklog(toRead: number, unchecked: number, queued: number): string {
  if (!toRead) return '';
  const what = toRead > unchecked ? 'left to read, catching up after the update' : 'not checked yet';
  return ` ${toRead.toLocaleString()} ${what}${queued ? ` (${plural(queued, 'season')} queued)` : ''}.`;
}

const hasIntro = (e: IntroEpisode) => !!e.intro && e.intro.end > e.intro.start;
const hasRecap = (e: IntroEpisode) => !!e.recap && e.recap.end > e.recap.start;
const hasCredits = (e: IntroEpisode) => !!e.credits && e.credits.start < e.durationS - 1;

export function IntrosSection() {
  const [showId, setShowId] = useState<number | null>(null);
  return showId === null ? <ShowList onOpen={setShowId} /> : <ShowDetail showId={showId} onBack={() => setShowId(null)} />;
}

// ── Every series ─────────────────────────────────────────────────────────

function ShowList({ onOpen }: { onOpen: (id: number) => void }) {
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<IntroShowsResponse>('/api/admin/intros'),
    refetchInterval: (s) => (s.state.data?.queued ? 10_000 : false),
  });
  const [filter, setFilter] = useState<Filter>('all');
  const [text, setText] = useState('');
  const shows = useMemo(() => q.data?.shows ?? [], [q.data]);
  const totals = useMemo(
    () => shows.reduce((t, s) => ({ episodes: t.episodes + s.episodes, intro: t.intro + s.intro, unchecked: t.unchecked + s.unchecked }), { episodes: 0, intro: 0, unchecked: 0 }),
    [shows],
  );
  const counts: Record<Filter, number> = {
    all: shows.length,
    missing: shows.filter((s) => s.notFound > 0).length,
    unchecked: shows.filter((s) => s.unchecked > 0).length,
    manual: shows.filter((s) => s.manual > 0).length,
  };
  const visible = shows.filter(
    (s) =>
      (filter === 'all' || (filter === 'missing' ? s.notFound > 0 : filter === 'unchecked' ? s.unchecked > 0 : s.manual > 0)) &&
      (!text || s.title.toLowerCase().includes(text.toLowerCase())),
  );
  return (
    <SettingsSection
      title="Intros & credits"
      description={
        q.data
          ? `${totals.intro.toLocaleString()} of ${plural(totals.episodes, 'episode')} have an intro.${introBacklog(q.data.toRead, totals.unchecked, q.data.queued)} Open a series to see each episode, preview it and set it by hand.`
          : 'Which episodes have their intro and end credits found.'
      }
      bare
      testId="intros-section"
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(['all', 'missing', 'unchecked', 'manual'] as Filter[]).map((f) => (
          <Chip key={f} active={filter === f} count={counts[f]} onClick={() => setFilter(f)}>
            {{ all: 'All', missing: 'Missing intros', unchecked: 'Not checked', manual: 'Set by hand' }[f]}
          </Chip>
        ))}
        <label className="relative ml-auto min-w-[12rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-3" aria-hidden />
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Find a series"
            aria-label="Find a series"
            className="h-9 w-full rounded-pill border border-line-2 bg-bg-1 pl-9 pr-3 text-sm outline-none focus:border-line-3"
          />
        </label>
      </div>
      {q.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !visible.length ? (
        <EmptyState title={shows.length ? 'No series match' : 'No TV episodes yet'} />
      ) : (
        <ul className="divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1" data-testid="intros-shows">
          {visible.map((s) => (
            <li key={s.showId}>
              <ShowRow s={s} onOpen={() => onOpen(s.showId)} />
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

function ShowRow({ s, onOpen }: { s: IntroShowSummary; onOpen: () => void }) {
  const pct = (n: number) => `${(100 * n) / s.episodes}%`;
  return (
    <button type="button" onClick={onOpen} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-bg-2" data-testid="intros-show">
      <div className="h-12 w-8 shrink-0 overflow-hidden rounded bg-bg-3">
        {s.posterId ? <img src={imageUrl(s.posterId, 92)} alt="" className="size-full object-cover" loading="lazy" /> : null}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{s.title}</div>
        <div className="mt-1 flex h-1.5 overflow-hidden rounded-pill bg-bg-3" aria-hidden>
          <span className="bg-accent" style={{ width: pct(s.intro) }} />
          <span className="bg-warn/70" style={{ width: pct(s.notFound) }} />
        </div>
      </div>
      <div className="shrink-0 text-right text-xs text-fg-2 tabular">
        <div>
          {s.intro}/{s.episodes} intros
        </div>
        <div>
          {s.notFound ? `${s.notFound} not found` : s.unchecked ? `${s.unchecked} not checked` : `${s.credits} credits`}
        </div>
      </div>
    </button>
  );
}

// ── One series ───────────────────────────────────────────────────────────

function ShowDetail({ showId, onBack }: { showId: number; onBack: () => void }) {
  const qc = useQueryClient();
  const key = [...KEY, showId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<IntroShowResponse>(`/api/admin/intros/${showId}`) });
  const [open, setOpen] = useState<IntroEpisode | null>(null);
  const recheck = useMutation({
    mutationFn: () => api.post<{ queued: number }>(`/api/admin/intros/${showId}/recheck`),
    onSuccess: (r) => {
      toast({ title: 'Checked again', description: r.queued ? `${plural(r.queued, 'season')} still to be read first.` : undefined, variant: 'success' });
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast({ title: 'Couldn’t check again', description: errorMessage(e), variant: 'error' }),
  });
  return (
    <SettingsSection
      title={q.data?.title ?? 'Series'}
      description="Each episode’s intro and where its credits start. Preview one to check it, or set it by hand and look for it in the other episodes."
      action={
        <>
          <Button size="sm" icon={<ArrowLeft />} onClick={onBack}>
            All series
          </Button>
          <Button size="sm" icon={<RefreshCw />} loading={recheck.isPending} onClick={() => recheck.mutate()}>
            Check again
          </Button>
        </>
      }
      bare
      testId="intros-show-detail"
    >
      {q.isPending ? (
        <Skeleton className="h-64" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-4">
          {q.data.seasons.map((season) => (
            <div key={season.season} className="rounded-lg border border-line-2 bg-bg-1">
              <h3 className="border-b border-line-1 px-3 py-2 text-sm font-semibold">{season.season === 0 ? 'Specials' : `Season ${season.season}`}</h3>
              <ul className="divide-y divide-line-1">
                {season.episodes.map((e) => (
                  <li key={e.fileId}>
                    <EpisodeRow e={e} onOpen={() => setOpen(e)} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {open ? (
        <MarkerDialog
          episode={q.data?.seasons.flatMap((s) => s.episodes).find((e) => e.fileId === open.fileId) ?? open}
          onClose={() => setOpen(null)}
          onChanged={() => void qc.invalidateQueries({ queryKey: KEY })}
        />
      ) : null}
    </SettingsSection>
  );
}

function markerText(e: IntroEpisode): { intro: string; recap: string; credits: string } {
  const intro = hasIntro(e)
    ? `${formatClock(e.intro!.start)}–${formatClock(e.intro!.end)} · ${SOURCE_LABEL[e.intro!.source]}`
    : e.intro?.source === 'manual'
      ? 'None (set by hand)'
      : e.checked
        ? 'None found'
        : 'Not checked yet';
  const credits = hasCredits(e) ? `${formatClock(e.credits!.start)} · ${SOURCE_LABEL[e.credits!.source]}` : e.credits?.source === 'manual' ? 'None (set by hand)' : '—';
  const recap = hasRecap(e) ? `${formatClock(e.recap!.start)}–${formatClock(e.recap!.end)} · ${SOURCE_LABEL[e.recap!.source]}` : e.recap?.source === 'manual' ? 'None (set by hand)' : 'None';
  return { intro, recap, credits };
}

function EpisodeRow({ e, onOpen }: { e: IntroEpisode; onOpen: () => void }) {
  const t = markerText(e);
  return (
    <button type="button" onClick={onOpen} className="grid w-full grid-cols-[3rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 px-3 py-2 text-left text-sm hover:bg-bg-2 sm:grid-cols-[3rem_minmax(0,1fr)_14rem_9rem]" data-testid="intros-episode">
      <span className="text-fg-2 tabular">{e.episode != null ? `E${e.episode}` : '—'}</span>
      <span className="truncate">{e.title}</span>
      <span className={cn('col-start-2 text-xs sm:col-start-auto sm:text-sm', hasIntro(e) ? 'text-fg-1' : 'text-fg-3')}>
        <span className="sm:hidden">Intro: </span>
        {t.intro}
        {hasRecap(e) ? (
          <span className="block text-xs text-fg-2" data-testid="intros-recap">
            Recap {formatClock(e.recap!.start)}–{formatClock(e.recap!.end)}
          </span>
        ) : null}
      </span>
      <span className="col-start-2 text-xs text-fg-2 sm:col-start-auto sm:text-sm">
        <span className="sm:hidden">Credits: </span>
        {t.credits}
      </span>
    </button>
  );
}

// ── Preview and set by hand ──────────────────────────────────────────────

function MarkerDialog({ episode: e, onClose, onChanged }: { episode: IntroEpisode; onClose: () => void; onChanged: () => void }) {
  const [part, setPart] = useState<'recap' | 'intro' | 'credits'>('intro');
  const [start, setStart] = useState(() => (hasIntro(e) ? e.intro!.start : 0));
  const [end, setEnd] = useState(() => (hasIntro(e) ? e.intro!.end : 0));
  const [recapStart, setRecapStart] = useState(() => (hasRecap(e) ? e.recap!.start : 0));
  const [recapEnd, setRecapEnd] = useState(() => (hasRecap(e) ? e.recap!.end : 0));
  const [creditsAt, setCreditsAt] = useState(() => (hasCredits(e) ? e.credits!.start : Math.max(0, e.durationS - 120)));
  const player = useRef<MiniPlayerHandle | null>(null);

  const save = useMutation({
    mutationFn: (body: IntroMarkerInput) => api.put<IntroEpisode>(`/api/admin/intros/files/${e.fileId}`, body),
    onSuccess: (r) => {
      if (hasIntro(r)) {
        setStart(r.intro!.start);
        setEnd(r.intro!.end);
      }
      if (hasCredits(r)) setCreditsAt(r.credits!.start);
      if (hasRecap(r)) {
        setRecapStart(r.recap!.start);
        setRecapEnd(r.recap!.end);
      }
      onChanged();
      toast({ title: 'Saved', variant: 'success' });
    },
    onError: (err) => toast({ title: 'Couldn’t save it', description: errorMessage(err), variant: 'error' }),
  });
  const apply = useMutation({
    mutationFn: (scope: 'season' | 'show') => api.post<IntroApplyResult>(`/api/admin/intros/files/${e.fileId}/apply`, { part: part === 'credits' ? 'credits' : 'intro', scope }),
    onSuccess: (r) => {
      onChanged();
      toast({
        title: `Found in ${plural(r.found, 'episode')}`,
        description: [r.missed ? `Not found in ${r.missed}.` : '', r.skipped ? `${r.skipped} set by hand or not read yet: left alone.` : ''].filter(Boolean).join(' ') || undefined,
        variant: r.found ? 'success' : 'default',
      });
    },
    onError: (err) => toast({ title: 'Couldn’t look for it', description: errorMessage(err), variant: 'error' }),
  });

  const valid = part === 'intro' ? end > start : part === 'recap' ? recapEnd > recapStart : creditsAt < e.durationS;
  const saved = part === 'intro' ? hasIntro(e) && (e.intro!.source === 'manual' || e.intro!.source === 'template') : hasCredits(e) && (e.credits!.source === 'manual' || e.credits!.source === 'template');
  const changed =
    part === 'intro'
      ? !hasIntro(e) || e.intro!.start !== start || e.intro!.end !== end
      : part === 'recap'
        ? !hasRecap(e) || e.recap!.start !== recapStart || e.recap!.end !== recapEnd
        : !hasCredits(e) || e.credits!.start !== creditsAt;
  const t = markerText(e);
  const from = part === 'intro' ? start : part === 'recap' ? recapStart : creditsAt;
  const to = part === 'intro' ? end : part === 'recap' ? recapEnd : Math.min(e.durationS, creditsAt + 15);
  const label = { recap: 'Recap', intro: 'Intro', credits: 'Credits' }[part];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${e.episode != null ? `E${e.episode} · ` : ''}${e.title}`} description={`${label}: ${t[part]}`} width="lg" testId="intro-dialog">
      <div className="space-y-4">
        <Segmented
          value={part}
          onChange={(v) => setPart(v)}
          options={[
            { value: 'recap', label: 'Recap' },
            { value: 'intro', label: 'Intro' },
            { value: 'credits', label: 'Credits' },
          ]}
          label="Marker"
        />
        <MiniPlayer ref={player} itemId={e.itemId} fileId={e.fileId} from={Math.max(0, from - 3)} to={Math.min(e.durationS, to + 3)} />
        {part === 'intro' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TimeField label="Starts" value={start} onChange={setStart} max={e.durationS} onSetHere={() => player.current && setStart(round(player.current.time()))} onSeek={() => player.current?.seek(start)} />
            <TimeField label="Ends" value={end} onChange={setEnd} max={e.durationS} onSetHere={() => player.current && setEnd(round(player.current.time()))} onSeek={() => player.current?.seek(end)} />
          </div>
        ) : part === 'recap' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TimeField label="Starts" value={recapStart} onChange={setRecapStart} max={e.durationS} onSetHere={() => player.current && setRecapStart(round(player.current.time()))} onSeek={() => player.current?.seek(recapStart)} />
            <TimeField label="Ends" value={recapEnd} onChange={setRecapEnd} max={e.durationS} onSetHere={() => player.current && setRecapEnd(round(player.current.time()))} onSeek={() => player.current?.seek(recapEnd)} />
          </div>
        ) : (
          <TimeField label="Credits start" value={creditsAt} onChange={setCreditsAt} max={e.durationS} onSetHere={() => player.current && setCreditsAt(round(player.current.time()))} onSeek={() => player.current?.seek(creditsAt)} />
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" disabled={!valid || !changed} loading={save.isPending} onClick={() => save.mutate(part === 'intro' ? { intro: { start, end } } : part === 'recap' ? { recap: { start: recapStart, end: recapEnd } } : { credits: { start: creditsAt } })}>
            Save
          </Button>
          <Button size="sm" onClick={() => save.mutate({ [part]: null })}>
            No {part}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => save.mutate({ reset: [part] })}>
            Back to automatic
          </Button>
        </div>
        {part === 'recap' ? null : (
        <div className="rounded-lg border border-line-2 p-3">
          <p className="text-sm font-medium">Find this in the other episodes</p>
          <p className="mt-0.5 text-xs text-fg-2">
            Looks for the same sound and picture in each episode{part === 'intro' ? '’s first 10 minutes' : '’s last 5 minutes'}. Episodes set by hand are left alone.
            {!saved ? ' Save the marker on this episode first.' : ''}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" disabled={!saved || changed} loading={apply.isPending && apply.variables === 'season'} onClick={() => apply.mutate('season')}>
              This season
            </Button>
            <Button size="sm" disabled={!saved || changed} loading={apply.isPending && apply.variables === 'show'} onClick={() => apply.mutate('show')}>
              Whole series
            </Button>
          </div>
        </div>
        )}
      </div>
    </Dialog>
  );
}

const round = (s: number) => Math.round(s * 10) / 10;

function TimeField({ label, value, onChange, max, onSetHere, onSeek }: { label: string; value: number; onChange: (v: number) => void; max: number; onSetHere: () => void; onSeek: () => void }) {
  const nudge = (d: number) => onChange(Math.max(0, Math.min(max, round(value + d))));
  return (
    <div>
      <div className="mb-1 text-xs text-fg-2">{label}</div>
      <div className="flex items-center gap-1.5">
        <IconButton label={`${label} 1 second earlier`} size="sm" onClick={() => nudge(-1)}>
          <Minus />
        </IconButton>
        <button type="button" onClick={onSeek} className="min-w-[4.5rem] rounded border border-line-2 px-2 py-1 text-center text-sm tabular hover:border-line-3" title="Go here in the preview">
          {formatClock(value)}.{Math.round((value % 1) * 10)}
        </button>
        <IconButton label={`${label} 1 second later`} size="sm" onClick={() => nudge(1)}>
          <Plus />
        </IconButton>
        <Button size="sm" variant="ghost" onClick={onSetHere}>
          Set here
        </Button>
      </div>
    </div>
  );
}

interface MiniPlayerHandle {
  time(): number;
  seek(t: number): void;
}

/** A small player for one stretch of an episode: plays from `from` and stops at `to`. */
function MiniPlayer({ itemId, fileId, from, to, ref }: { itemId: number; fileId: number; from: number; to: number; ref: React.Ref<MiniPlayerHandle> }) {
  const video = useRef<HTMLVideoElement | null>(null);
  const profile = useMemo(() => getCapabilities(), []);
  const pb = usePlaybackSession(video, { itemId, fileId, profile, initialQuality: '4', startS: from });
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(from);
  const stopAt = useRef(to);
  stopAt.current = to;

  const handle = useMemo<MiniPlayerHandle>(
    () => ({
      time: () => video.current?.currentTime ?? 0,
      seek: (t) => {
        if (video.current) video.current.currentTime = t;
      },
    }),
    [],
  );
  useEffect(() => {
    if (typeof ref === 'function') ref(handle);
    else if (ref) (ref as React.RefObject<MiniPlayerHandle | null>).current = handle;
  }, [ref, handle]);

  // A new stretch (marker moved, or Intro ↔ Credits): go to its start.
  useEffect(() => {
    if (pb.status === 'ready' && video.current) video.current.currentTime = from;
  }, [from, pb.status]);

  const playStretch = () => {
    const v = video.current;
    if (!v) return;
    if (!playing && (v.currentTime >= stopAt.current - 0.2 || v.currentTime < from - 0.5)) v.currentTime = from;
    if (playing) v.pause();
    else void v.play();
  };

  return (
    <div className="overflow-hidden rounded-lg bg-black">
      <video
        ref={video}
        className="aspect-video w-full bg-black"
        playsInline
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(ev) => {
          const v = ev.currentTarget;
          setNow(v.currentTime);
          if (!v.paused && v.currentTime >= stopAt.current) v.pause();
        }}
        data-testid="intro-preview"
      />
      <div className="flex items-center gap-3 bg-bg-1 px-3 py-2 text-sm">
        <IconButton label={playing ? 'Pause' : 'Play the stretch'} size="sm" onClick={playStretch} disabled={pb.status !== 'ready'}>
          {playing ? <Pause /> : <Play />}
        </IconButton>
        <span className="tabular text-fg-1">
          {formatClock(now)}.{Math.floor((now % 1) * 10)}
        </span>
        <input
          type="range"
          min={Math.max(0, from - 30)}
          max={to + 30}
          step={0.1}
          value={now}
          onChange={(ev) => {
            if (video.current) video.current.currentTime = Number(ev.target.value);
          }}
          className="flex-1 accent-[var(--color-accent)]"
          aria-label="Position"
        />
        {pb.status === 'loading' ? <span className="text-xs text-fg-3">Loading…</span> : pb.error ? <span className="text-xs text-danger">{pb.error}</span> : null}
      </div>
    </div>
  );
}
