/**
 * Title page → Find subtitles. A film or episode: the subtitles its file has, and what
 * OpenSubtitles offers (searched on open: free), each with a Get button. A show: what the whole
 * series has by language and format, a search for every episode still missing one (pick from
 * the matches, all picked to start with), then an accordion per episode.
 */
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { languageName, normalizeLang, type ItemSubtitlesFile, type ItemSubtitlesResponse, type MissingScanEntry, type SubtitleMatch } from '@opex/shared';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { plural } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useDownloadPicks, useDownloadSubtitle, useItemSubtitles, useMissingScan, useStartMissingScan, useSubtitleSearch } from '@/queries/subtitles';
import { Button, Spinner } from '@/components/ui/Button';
import { Select } from '@/components/ui/Controls';
import { Sheet } from '@/components/ui/Sheet';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { MatchPicker, MatchRow, TrackChips } from './SubtitleBits';

export function SubtitlesPanel({ item, open, onOpenChange }: { item: { id: number; kind: string; title: string }; open: boolean; onOpenChange: (o: boolean) => void }) {
  const q = useItemSubtitles(item.id, open);
  const series = item.kind === 'show' || item.kind === 'season';
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Subtitles · ${item.title}`}
      description={series ? 'What every episode has, and matches from OpenSubtitles for the ones missing a language.' : 'What this file has, and matches from OpenSubtitles. Searching is free; each download uses one of your daily downloads.'}
      width="lg"
      testId="subtitles-panel"
    >
      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : series ? (
        <SeriesSubtitles data={q.data} />
      ) : (
        <FileSubtitles data={q.data} itemId={item.id} />
      )}
    </Sheet>
  );
}

function LanguagePick({ languages, value, onChange }: { languages: string[]; value: string; onChange: (v: string) => void }) {
  if (languages.length < 2) return null;
  return (
    <Select uiSize="sm" className="w-auto" aria-label="Language" value={value} onChange={(e) => onChange(e.target.value)}>
      {languages.map((l) => (
        <option key={l} value={l}>
          {languageName(l)}
        </option>
      ))}
    </Select>
  );
}

function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-3">
      <h3 className="text-xs font-semibold tracking-wide text-fg-2 uppercase">{children}</h3>
      {action}
    </div>
  );
}

function quotaNote(data: ItemSubtitlesResponse): string | null {
  if (!data.quotaBlockedUntil) return null;
  return `Today’s OpenSubtitles downloads are used up until ${new Date(data.quotaBlockedUntil).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`;
}

/** Tracks in the server's subtitle languages first. */
function mineFirst(tracks: ItemSubtitlesFile['tracks'], languages: string[]): ItemSubtitlesFile['tracks'] {
  const mine = languages.map((l) => normalizeLang(l));
  const rank = (l: string | null) => (l && mine.includes(l) ? mine.indexOf(l) : mine.length);
  return [...tracks].sort((a, b) => rank(a.language) - rank(b.language));
}

/** A film's (or one episode's) file: its tracks, then OpenSubtitles results. */
function FileSubtitles({ data, itemId }: { data: ItemSubtitlesResponse; itemId: number }) {
  const file = data.files[0];
  const [language, setLanguage] = useState(data.languages[0] ?? 'en');
  return (
    <div className="flex flex-col gap-6">
      <section>
        <SectionTitle>On this file</SectionTitle>
        {file ? <TrackChips tracks={mineFirst(file.tracks, data.languages)} empty="No subtitles in or next to the file." /> : <p className="text-sm text-fg-2">No file.</p>}
      </section>
      {data.openSubtitles && file ? (
        <section>
          <SectionTitle action={<LanguagePick languages={data.languages} value={language} onChange={setLanguage} />}>From OpenSubtitles</SectionTitle>
          {quotaNote(data) ? <p className="mb-2 text-xs text-warning">{quotaNote(data)}</p> : null}
          <Results itemId={itemId} language={language} enabled />
        </section>
      ) : !data.openSubtitles ? (
        <p className="text-sm text-fg-2">Add an OpenSubtitles API key in Admin → Settings to search for subtitles.</p>
      ) : null}
    </div>
  );
}

/**
 * The player's Audio & subtitles → Find online: OpenSubtitles matches for what's playing, in the
 * server's subtitle languages. `onAdded` runs once one is saved next to the file.
 */
export function FindSubtitlesOnline({ itemId, onAdded }: { itemId: number; onAdded: (language: string) => void }) {
  const q = useItemSubtitles(itemId);
  const [picked, setPicked] = useState<string | null>(null);
  if (q.isPending)
    return (
      <p className="flex items-center gap-2 py-3 text-sm text-fg-2">
        <Spinner className="size-4" /> Loading…
      </p>
    );
  if (q.isError) return <p className="py-2 text-sm text-danger">{errorMessage(q.error)}</p>;
  if (!q.data.openSubtitles) return <p className="py-2 text-sm text-fg-2">Add an OpenSubtitles API key in Admin → Settings to search for subtitles.</p>;
  const language = picked ?? q.data.languages[0] ?? 'en';
  return (
    <div data-testid="find-subtitles-online">
      <SectionTitle action={<LanguagePick languages={q.data.languages} value={language} onChange={setPicked} />}>From OpenSubtitles</SectionTitle>
      {quotaNote(q.data) ? <p className="mb-2 text-xs text-warning">{quotaNote(q.data)}</p> : null}
      <Results itemId={itemId} language={language} enabled onAdded={() => onAdded(language)} />
    </div>
  );
}

/** OpenSubtitles results for one film or episode, each with a Get button. */
function Results({ itemId, language, enabled, onAdded }: { itemId: number; language: string; enabled: boolean; onAdded?: () => void }) {
  const q = useSubtitleSearch(itemId, language, enabled);
  const dl = useDownloadSubtitle();
  const [busy, setBusy] = useState<string | null>(null);
  const get = (m: SubtitleMatch) => {
    setBusy(m.subtitleId);
    dl.mutate(
      { itemId, language, match: m },
      {
        onSuccess: (r) => {
          const st = r.results[0]?.state;
          if (st === 'found') onAdded?.();
          toast(
            st === 'found'
              ? { title: 'Subtitles added', description: m.release || undefined, variant: 'success' }
              : st === 'deferred'
                ? { title: 'Daily download limit reached', description: 'OpenSubtitles resets it within a day. Try again then.' }
                : { title: 'Couldn’t get that subtitle', variant: 'error' },
          );
        },
        onError: (e) => toast({ title: 'Couldn’t get that subtitle', description: errorMessage(e), variant: 'error' }),
        onSettled: () => setBusy(null),
      },
    );
  };
  if (q.isPending)
    return (
      <p className="flex items-center gap-2 py-4 text-sm text-fg-2">
        <Spinner className="size-4" /> Searching OpenSubtitles…
      </p>
    );
  if (q.isError) return <p className="text-sm text-danger">{errorMessage(q.error)}</p>;
  if (!q.data.results.length) return <p className="py-3 text-sm text-fg-2">Nothing on OpenSubtitles in {languageName(language)}.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line-1" data-testid="subtitle-results">
      {q.data.results.map((m, i) => (
        <MatchRow key={m.subtitleId} m={m} best={i === 0} replaces={q.data.results.some((r) => r.downloaded)} busy={busy === m.subtitleId} disabled={dl.isPending} onDownload={() => get(m)} />
      ))}
    </ul>
  );
}

/** "English: PGS in 22 of 22 · SRT in 20" per language, for a whole series. */
export function CoverageSummary({ data, className, preferred = [] }: { data: ItemSubtitlesResponse; className?: string; preferred?: (string | null | undefined)[] }) {
  const [all, setAll] = useState(false);
  const total = data.files.length;
  if (!total) return null;
  const byLang = new Map<string, { format: string; files: number }[]>();
  for (const c of data.coverage) {
    const k = c.language ?? 'und';
    byLang.set(k, [...(byLang.get(k) ?? []), { format: c.format, files: c.files }]);
  }
  // Your languages (and the server's subtitle languages) first, always shown; the rest fold away.
  const mine = [...new Set([...preferred, ...data.languages].filter(Boolean).map((l) => normalizeLang(l)))];
  const langs = [...byLang.keys()].sort((a, b) => Number(mine.includes(b)) - Number(mine.includes(a)) || mine.indexOf(a) - mine.indexOf(b));
  const main = langs.filter((l) => mine.includes(l));
  const others = langs.filter((l) => !mine.includes(l));
  const shown = all || !main.length ? langs : main;
  const missingMine = mine.filter((l) => !byLang.has(l));
  if (!byLang.size) return <p className={cn('text-sm text-fg-2', className)}>No episode has subtitles yet.</p>;
  return (
    <div className={cn('flex flex-col gap-1.5', className)} data-testid="subtitle-coverage">
      <ul className="flex flex-col gap-1.5">
        {shown.map((lang) => (
          <li key={lang} className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="w-24 shrink-0 font-medium text-fg-0">{languageName(lang)}</span>
            {byLang.get(lang)!.map((f) => (
              <span key={f.format} className={cn('inline-flex h-6 items-center gap-1 rounded-pill border px-2 text-xs', f.files === total ? 'border-success/40 text-fg-0' : 'border-line-2 text-fg-1')}>
                {f.format}
                <span className="tabular text-fg-2">{f.files === total ? `all ${total}` : `${f.files} of ${total}`}</span>
              </span>
            ))}
          </li>
        ))}
        {missingMine.map((lang) => (
          <li key={lang} className="flex items-center gap-1.5 text-sm">
            <span className="w-24 shrink-0 font-medium text-fg-0">{languageName(lang)}</span>
            <span className="text-xs text-warning">None yet</span>
          </li>
        ))}
      </ul>
      {main.length && others.length ? (
        <button type="button" onClick={() => setAll((v) => !v)} className="self-start text-xs text-fg-2 hover:text-fg-0" aria-expanded={all}>
          {all ? 'Show fewer languages' : `+ ${others.length} more ${others.length === 1 ? 'language' : 'languages'} (${others.slice(0, 3).map(languageName).join(', ')}${others.length > 3 ? '…' : ''})`}
        </button>
      ) : null}
    </div>
  );
}

function SeriesSubtitles({ data }: { data: ItemSubtitlesResponse }) {
  const missingFiles = data.files.filter((f) => f.missing.length);
  const scan = useMissingScan(data.itemId, data.openSubtitles);
  const start = useStartMissingScan();
  const picks = useDownloadPicks();
  const st = scan.data;
  const started = st && st.state !== 'idle';
  const download = (entries: MissingScanEntry[]) =>
    picks.mutate(
      { picks: entries.map((e) => ({ fileId: e.fileId, language: e.language, subtitleId: e.match!.subtitleId, osFileId: e.match!.osFileId, release: e.match!.release || undefined, hearingImpaired: e.match!.hearingImpaired, fps: e.match!.fps ?? undefined })) },
      {
        onSuccess: (r) => toast({ title: `Downloading ${plural(r.queued, 'subtitle')}`, description: 'They appear on each episode as they finish.', variant: 'success' }),
        onError: (e) => toast({ title: 'Couldn’t queue the downloads', description: errorMessage(e), variant: 'error' }),
      },
    );
  const seasons = [...new Set(data.files.map((f) => f.seasonNumber))];
  return (
    <div className="flex flex-col gap-6">
      <section>
        <SectionTitle>Whole series</SectionTitle>
        <CoverageSummary data={data} />
        <p className="mt-2 text-sm text-fg-2">
          {missingFiles.length
            ? `${plural(missingFiles.length, 'episode')} of ${data.files.length} missing ${data.languages.map(languageName).join(' or ')} subtitles.`
            : `Every episode has ${data.languages.map(languageName).join(' and ')} subtitles.`}
        </p>
        {data.files.some((f) => f.unreadable) ? (
          <p className="mt-1 text-sm text-danger">
            {plural(data.files.filter((f) => f.unreadable).length, 'file')} opex couldn’t read (still downloading, or damaged): subtitles won’t help those play.
          </p>
        ) : null}
        {data.openSubtitles && missingFiles.length ? (
          <div className="mt-3">
            {!started ? (
              <Button
                size="sm"
                variant="primary"
                data-testid="series-find-matches"
                loading={start.isPending}
                onClick={() => start.mutate({ itemId: data.itemId }, { onError: (e) => toast({ title: 'Couldn’t search', description: errorMessage(e), variant: 'error' }) })}
              >
                Find matches for {plural(missingFiles.length, 'episode')}
              </Button>
            ) : st && st.total === 0 && st.state !== 'running' ? (
              <p className="rounded-md bg-bg-2 p-3 text-sm text-fg-1">
                Nothing left to search: every episode opex can read has subtitles in your languages.
              </p>
            ) : st ? (
              <div className="rounded-md border border-line-2 px-5 pt-1">
                <MatchPicker
                  status={st}
                  showGroupHeaders={false}
                  downloading={picks.isPending}
                  onDownload={download}
                  footerNote={quotaNote(data) ?? 'Free accounts get 20 downloads a day; any more wait and finish over the next days by themselves.'}
                />
                {st.state !== 'running' ? (
                  <button type="button" className="mb-3 text-xs text-fg-2 hover:text-fg-0" onClick={() => start.mutate({ itemId: data.itemId })}>
                    Search again
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {seasons.map((s) => (
        <section key={String(s)}>
          <SectionTitle>{s === 0 ? 'Specials' : s == null ? 'Episodes' : `Season ${s}`}</SectionTitle>
          <ul className="flex flex-col gap-1.5">
            {data.files
              .filter((f) => f.seasonNumber === s)
              .map((f) => (
                <EpisodeAccordion key={f.fileId} f={f} data={data} />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function EpisodeAccordion({ f, data }: { f: ItemSubtitlesFile; data: ItemSubtitlesResponse }) {
  const [open, setOpen] = useState(false);
  const [language, setLanguage] = useState(f.missing[0] ?? data.languages[0] ?? 'en');
  const formats = [...new Set(f.tracks.map((t) => t.format))];
  return (
    <li className="rounded-md border border-line-2" data-testid="episode-subtitles">
      <details className="group/acc" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{f.label}</p>
            <p className="truncate text-xs text-fg-2">
              {f.unreadable ? <span className="text-danger">opex couldn’t read this file (still downloading, or damaged)</span> : formats.length ? formats.join(' · ') : 'No subtitles'}
              {f.missing.length ? <span className="text-warning"> · no {f.missing.map(languageName).join(' or ')}</span> : null}
            </p>
          </div>
          <ChevronRight className="size-4 shrink-0 text-fg-2 transition-transform group-open/acc:rotate-90" />
        </summary>
        <div className="flex flex-col gap-4 border-t border-line-1 px-3 py-3">
          <TrackChips tracks={mineFirst(f.tracks, data.languages)} empty="No subtitles in or next to the file." />
          {data.openSubtitles ? (
            <div>
              <SectionTitle action={<LanguagePick languages={data.languages} value={language} onChange={setLanguage} />}>From OpenSubtitles</SectionTitle>
              {open ? <Results itemId={f.itemId} language={language} enabled={open} /> : null}
            </div>
          ) : null}
        </div>
      </details>
    </li>
  );
}
