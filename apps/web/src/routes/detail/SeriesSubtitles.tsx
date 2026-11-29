import { Captions } from 'lucide-react';
import { useState } from 'react';
import { languageName, normalizeLang, type ItemSubtitlesFile } from '@opex/shared';
import { errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { usePrefs } from '@/queries/auth';
import { useSeriesSubtitles, useSetSeriesSubtitles } from '@/queries/series';
import { useItemSubtitles } from '@/queries/subtitles';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Controls';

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
 * The series' subtitles: how its episodes start (your default, or a choice for this series in
 * a language of its own) and which languages its episodes have.
 */
export function SeriesSubtitles({ showId, isAdmin, onDetails }: { showId: number; isAdmin: boolean; onDetails: () => void }) {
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
    <section className="page-x relative mt-8" aria-labelledby="series-subs-h" data-testid="series-subtitles-section">
      <div className="max-w-3xl rounded-lg border border-line-2 bg-bg-1/70 p-4 lg:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <h2 id="series-subs-h" className="text-lg font-semibold">
              Subtitles
            </h2>
            <p className="text-sm text-fg-2" data-testid="series-subtitles-summary">
              {pref
                ? `Episodes start with ${modeSentence(pref.mode, lang)}.`
                : `Episodes follow your default: ${modeSentence(prefs.subtitleMode, myLang)}.`}
              {short ? ` ${count(lang).replace(/^all/, 'All')} ${cov.get(lang)?.episodes === 1 ? 'has' : 'have'} ${languageName(lang)}.` : ''}
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor="series-subs" className="text-sm text-fg-1">
            Show
          </label>
          <Select
            id="series-subs"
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
            <option value="default">As my default</option>
            <option value="always">Always</option>
            <option value="forced">Only for foreign-language parts</option>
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

        {total ? (
          <div className="mt-4 border-t border-line-1 pt-3">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-2">In this series</h3>
            {isAdmin ? (
              <Button size="sm" variant="secondary" icon={<Captions className="size-4" />} onClick={onDetails} className="mb-3" data-testid="series-subtitles-details">
                {files.some((f) => f.missing.length) ? 'Find missing subtitles' : 'Subtitles by episode'}
              </Button>
            ) : null}
            {cov.size ? (
              <ul className="flex flex-col gap-1" data-testid="subtitle-coverage">
                {shown.map((l) => (
                  <li key={l} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="w-28 shrink-0 font-medium text-fg-0">{languageName(l)}</span>
                    <span className={cov.get(l)!.episodes === total ? 'text-fg-1' : 'text-fg-2'}>{count(l)}</span>
                    <span className="text-xs text-fg-3">{[...cov.get(l)!.formats].join(', ')}</span>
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
          </div>
        ) : null}
      </div>
    </section>
  );
}
