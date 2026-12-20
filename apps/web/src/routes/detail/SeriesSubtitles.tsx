import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, Captions } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { languageName, normalizeLang, type ItemSubtitlesFile, type SubtitleSyncStatus } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { syncSummary } from '@/lib/subtitles';
import { toast } from '@/lib/toast';
import { usePrefs } from '@/queries/auth';
import { useSeriesSubtitles, useSetSeriesSubtitles } from '@/queries/series';
import { useItemSubtitles } from '@/queries/subtitles';
import { Select } from '@/components/ui/Controls';
import { Spinner } from '@/components/ui/Button';
import { Sheet } from '@/components/ui/Sheet';
import { cn } from '@/lib/cn';
import { ActionButton } from './ActionButton';

type Mode = 'off' | 'forced' | 'always';

/** "English subtitles only for foreign-language parts", "subtitles off"… */
export function modeSentence(mode: Mode, lang: string): string {
  if (mode === 'off') return 'subtitles off';
  if (mode === 'forced') return `${languageName(lang)} subtitles only for foreign-language parts`;
  return `${languageName(lang)} subtitles on`;
}

/** Per language: in how many episode files it appears, and in which formats. */
export function seriesCoverage(files: ItemSubtitlesFile[]): Map<string, { episodes: number; formats: Set<string> }> {
  const map = new Map<string, { episodes: number; formats: Set<string> }>();
  for (const f of files) {
    const seen = new Set<string>();
    for (const t of f.tracks) {
      const l = normalizeLang(t.language);
      const c = map.get(l) ?? { episodes: 0, formats: new Set<string>() };
      c.formats.add(t.format);
      if (!seen.has(l)) c.episodes++;
      seen.add(l);
      map.set(l, c);
    }
  }
  return map;
}

/**
 * The show page's Subtitles button: the series' subtitle choice and coverage open in a panel, so
 * the page goes straight from the title to its episodes. Pressed when the series has a choice of
 * its own.
 */
export function SeriesSubtitlesButton({ showId, isAdmin, onDetails }: { showId: number; isAdmin: boolean; onDetails: () => void }) {
  const [open, setOpen] = useState(false);
  const q = useSeriesSubtitles(showId);
  const prefs = usePrefs();
  const pref = q.data ?? null;
  const sentence = pref
    ? modeSentence(pref.mode, normalizeLang(pref.language ?? prefs.subtitleLanguage))
    : `your default, ${modeSentence(prefs.subtitleMode, normalizeLang(prefs.subtitleLanguage))}`;
  return (
    <>
      <ActionButton
        testId="series-subtitles-button"
        label="Subtitles"
        fullLabel={`Subtitles for this series: ${sentence}`}
        pressed={!!pref}
        icon={<Captions className="size-5" />}
        onClick={() => setOpen(true)}
      />
      <Sheet open={open} onOpenChange={setOpen} title="Subtitles" description="How this series' episodes start, and which languages they have." width="lg">
        <SeriesSubtitles
          showId={showId}
          isAdmin={isAdmin}
          bare
          onDetails={() => {
            setOpen(false);
            onDetails();
          }}
        />
      </Sheet>
    </>
  );
}

/**
 * The series' subtitles: how its episodes start (your default, or a choice for this series in
 * a language of its own) and which languages its episodes have. `bare`: inside a panel, which
 * has its own title and frame.
 */
export function SeriesSubtitles({ showId, isAdmin, onDetails, bare }: { showId: number; isAdmin: boolean; onDetails: () => void; bare?: boolean }) {
  const q = useSeriesSubtitles(showId);
  const have = useItemSubtitles(showId);
  const set = useSetSeriesSubtitles(showId);
  const prefs = usePrefs();
  const [allLangs, setAllLangs] = useState(false);
  const pref = q.data ?? null;
  const myLang = normalizeLang(prefs.subtitleLanguage);
  const lang = normalizeLang(pref?.language ?? prefs.subtitleLanguage);
  const files = have.data?.files ?? [];
  const total = files.length;
  const cov = seriesCoverage(files);
  const timed = files.reduce((n, f) => n + (f.timed ?? 0), 0);
  const drifting = files.reduce((n, f) => n + (f.drifting ?? 0), 0);
  // "Sync all subtitles": checked every couple of seconds while it waits or runs.
  const qc = useQueryClient();
  const syncKey = ['subtitle-sync', showId] as const;
  const syncQ = useQuery({
    queryKey: syncKey,
    queryFn: () => api.get<SubtitleSyncStatus | null>(`/api/items/${showId}/subtitles/sync`),
    enabled: isAdmin,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== 'done' ? 2000 : false),
  });
  const status = syncQ.data ?? null;
  const busy = status?.state === 'queued' || status?.state === 'running';
  const sync = useMutation({
    mutationFn: () => api.post<{ files: number; status: SubtitleSyncStatus | null }>(`/api/items/${showId}/subtitles/sync`),
    onSuccess: (r) => {
      qc.setQueryData(syncKey, r.status);
      if (!r.files) toast({ title: 'Nothing to sync', description: 'No episode file has been read yet.' });
    },
    onError: (err) => toast({ title: 'Couldn’t start syncing', description: errorMessage(err), variant: 'error' }),
  });
  // Seen running, now done: say what it did.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (busy) wasBusy.current = true;
    else if (wasBusy.current && status?.state === 'done') {
      wasBusy.current = false;
      toast({ title: status.synced ? 'Subtitles synced' : 'Subtitle sync finished', description: syncSummary(status), variant: status.synced ? 'success' : undefined });
    }
  }, [busy, status]);
  const save = (next: { mode: Mode; language: string | null } | null) =>
    set.mutate(next, { onError: (err) => toast({ title: 'Couldn’t save', description: errorMessage(err), variant: 'error' }) });

  // Your languages (and the server's subtitle languages) first; the rest fold away.
  const mine = [...new Set([myLang, lang, ...(have.data?.languages ?? []).map((l) => normalizeLang(l))])];
  const langs = [...cov.keys()].sort(
    (a, b) => Number(mine.includes(b)) - Number(mine.includes(a)) || cov.get(b)!.episodes - cov.get(a)!.episodes,
  );
  const others = langs.filter((l) => !mine.includes(l));
  const shown = allLangs ? langs : langs.filter((l) => mine.includes(l));
  const missingMine = mine.filter((l) => l !== 'und' && !cov.has(l));
  const count = (l: string) => {
    const n = cov.get(l)?.episodes ?? 0;
    if (n === total) return total === 1 ? 'the episode' : `all ${total} episodes`;
    return `${n} of ${total} episodes`;
  };
  // The language picker offers what the series has, plus the language already chosen.
  const langChoices = [...new Set([lang, myLang, ...langs])].filter((l) => l !== 'und');
  const mode = pref ? pref.mode : prefs.subtitleMode;
  const short = mode !== 'off' && total > 0 && (cov.get(lang)?.episodes ?? 0) < total;

  return (
    <section className={cn(!bare && 'page-x relative mt-8')} aria-labelledby={bare ? undefined : 'series-subs-h'} data-testid="series-subtitles-section">
      {/* Two columns from laptop width up, like Settings: how episodes start on the left,
          what the series has on the right. In a panel, one column. */}
      <div
        className={cn(
          'grid grid-cols-1 gap-4',
          !bare && 'max-w-5xl rounded-lg border border-line-2 bg-bg-1/70 p-4 lg:grid-cols-2 lg:gap-0 lg:divide-x lg:divide-line-1 lg:p-0',
        )}
      >
        <div className={cn('min-w-0', !bare && 'lg:p-5')}>
          {bare ? null : (
            <h2 id="series-subs-h" className="text-lg font-semibold">
              Subtitles
            </h2>
          )}
          <p className="text-sm text-fg-2" data-testid="series-subtitles-summary">
            {pref
              ? `Episodes start with ${modeSentence(pref.mode, lang)}.`
              : `Episodes follow your default: ${modeSentence(prefs.subtitleMode, myLang)}.`}
            {short ? ` ${count(lang).replace(/^all/, 'All')} ${cov.get(lang)?.episodes === 1 ? 'has' : 'have'} ${languageName(lang)}.` : ''}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Select
              id="series-subs"
              aria-label="Subtitles for this series"
              data-testid="series-subtitles"
              uiSize="sm"
              className="w-auto min-w-52"
              value={pref ? pref.mode : 'default'}
              disabled={q.isPending || set.isPending}
              onChange={(e) => {
                const v = e.target.value;
                save(v === 'default' ? null : { mode: v as Mode, language: pref?.language ?? null });
              }}
            >
              <option value="default">My default</option>
              <option value="always">Always</option>
              <option value="forced">Only for foreign languages</option>
              <option value="off">Off</option>
            </Select>
            {pref && pref.mode !== 'off' ? (
              <>
                <label htmlFor="series-subs-lang" className="text-sm text-fg-1">
                  in
                </label>
                <Select
                  id="series-subs-lang"
                  data-testid="series-subtitles-language"
                  uiSize="sm"
                  className="w-auto min-w-40"
                  value={lang}
                  disabled={set.isPending}
                  onChange={(e) => save({ mode: pref.mode, language: e.target.value === myLang ? null : e.target.value })}
                >
                  {langChoices.map((l) => (
                    <option key={l} value={l}>
                      {languageName(l)}
                      {total ? ` (${cov.get(l)?.episodes ?? 0} of ${total})` : ''}
                    </option>
                  ))}
                </Select>
              </>
            ) : null}
          </div>
        </div>

        {total ? (
          <div className={cn('min-w-0 border-t border-line-1 pt-3', !bare && 'lg:border-t-0 lg:p-5')}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-2">In this series</h3>
              {isAdmin ? (
                // Same shape and colour as the dropdowns beside it.
                <button
                  type="button"
                  onClick={onDetails}
                  className="field inline-flex h-9 min-h-0 w-auto cursor-pointer items-center gap-2 py-0 text-sm font-medium"
                  data-testid="series-subtitles-details"
                >
                  <Captions className="size-4 text-fg-2" aria-hidden />
                  {files.some((f) => f.missing.length) ? 'Find missing subtitles' : 'Subtitles by episode'}
                </button>
              ) : null}
            </div>
            {cov.size ? (
              <ul className="flex flex-col gap-1" data-testid="subtitle-coverage">
                {shown.map((l) => (
                  <li key={l} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="w-28 shrink-0 font-medium text-fg-0">{languageName(l)}</span>
                    <span className={cov.get(l)!.episodes === total ? 'text-fg-1' : 'text-fg-2'}>{count(l)}</span>
                    <span className="text-xs text-fg-2">{[...cov.get(l)!.formats].join(', ')}</span>
                  </li>
                ))}
                {missingMine.map((l) => (
                  <li key={l} className="flex items-baseline gap-x-2 text-sm">
                    <span className="w-28 shrink-0 font-medium text-fg-0">{languageName(l)}</span>
                    <span className="text-warning">none yet</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-fg-2">No episode has subtitles yet.</p>
            )}
            {others.length ? (
              <button type="button" onClick={() => setAllLangs((v) => !v)} className="mt-1 text-xs text-fg-2 hover:text-fg-0" aria-expanded={allLangs}>
                {allLangs
                  ? 'Show fewer languages'
                  : `+ ${others.length} more ${others.length === 1 ? 'language' : 'languages'} (${others.slice(0, 3).map(languageName).join(', ')}${others.length > 3 ? '…' : ''})`}
              </button>
            ) : null}
            {isAdmin && cov.size ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-1 pt-3">
                <p className="min-w-0 flex-1 basis-48 text-xs text-fg-2" data-testid="series-subtitles-timing">
                  {busy
                    ? 'Lining each subtitle up with the speech. You can leave this page: it carries on in the background.'
                    : status?.state === 'done'
                      ? `Last sync: ${syncSummary(status)}`
                      : drifting
                        ? `${drifting} ${drifting === 1 ? 'subtitle was' : 'subtitles were'} timed for another frame rate; ${drifting === 1 ? 'its' : 'their'} speed is corrected.`
                        : timed
                          ? `${timed} ${timed === 1 ? 'subtitle has' : 'subtitles have'} timing set.`
                          : 'Out of step? Sync lines every subtitle up with the speech, in the background.'}
                </p>
                <button
                  type="button"
                  onClick={() => sync.mutate()}
                  disabled={sync.isPending || busy}
                  className="field inline-flex h-9 min-h-0 w-auto cursor-pointer items-center gap-2 py-0 text-sm font-medium disabled:cursor-wait"
                  data-testid="series-subtitles-sync"
                  aria-live="polite"
                >
                  {busy ? <Spinner className="size-4" /> : <AudioLines className="size-4 text-fg-2" aria-hidden />}
                  {status?.state === 'running'
                    ? `Syncing… ${status.filesDone} of ${status.files}`
                    : status?.state === 'queued'
                      ? 'Waiting to sync…'
                      : 'Sync all subtitles'}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
