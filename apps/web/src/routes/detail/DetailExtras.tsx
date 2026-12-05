/**
 * Lower part of a film/show page, after Apple TV's layout: a "More like this" shelf, then
 * quiet Information and Languages blocks (and links out), so the page has depth without
 * crowding the hero.
 */
import { ExternalLink } from 'lucide-react';
import type { ItemDetail, StreamInfo } from '@opex/shared';
import { formatDate, formatRuntime } from '@/lib/format';
import { useSimilar } from '@/queries/items';
import { PosterCard } from '@/components/media/Cards';
import { Row, RowItem } from '@/components/media/Row';

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold lg:text-xl">{title}</h2>
      <dl className="flex flex-col gap-3">{children}</dl>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  if (children == null || children === '' || (Array.isArray(children) && children.length === 0)) return null;
  return (
    <div>
      <dt className="text-sm text-fg-2">{label}</dt>
      <dd className="text-sm text-fg-0">{children}</dd>
    </div>
  );
}

/** "English (Dolby TrueHD 7.1), French (AC-3 5.1)": languages with their best format. */
export function audioSummary(streams: StreamInfo[]): string {
  const byLang = new Map<string, string[]>();
  for (const s of streams.filter((x) => x.type === 'audio')) {
    const fmt = [s.codecName, s.channelLayout ?? (s.channels ? `${s.channels} ch` : null)].filter(Boolean).join(' ');
    const list = byLang.get(s.languageName) ?? [];
    if (fmt && !list.includes(fmt)) list.push(fmt);
    byLang.set(s.languageName, list);
  }
  return [...byLang.entries()].map(([lang, fmts]) => (fmts.length ? `${lang} (${fmts.join(', ')})` : lang)).join(', ');
}

/** "English (SDH, Forced), Spanish": subtitle languages with their kinds. */
export function subtitleSummary(streams: StreamInfo[]): string {
  const byLang = new Map<string, Set<string>>();
  for (const s of streams.filter((x) => x.type === 'subtitle')) {
    const tags = byLang.get(s.languageName) ?? new Set<string>();
    if (s.isSdh) tags.add('SDH');
    if (s.isForced) tags.add('Forced');
    byLang.set(s.languageName, tags);
  }
  return [...byLang.entries()].map(([lang, tags]) => (tags.size ? `${lang} (${[...tags].join(', ')})` : lang)).join(', ');
}

export function DetailExtras({ item }: { item: ItemDetail }) {
  const isShow = item.kind === 'show';
  const similar = useSimilar(item.id, item.kind === 'movie' || isShow);
  const file = item.files.find((f) => !f.missing) ?? item.files[0];
  const streams = file?.streams ?? [];
  const audio = audioSummary(streams);
  const subs = subtitleSummary(streams);
  const links = [
    item.imdbId ? { label: 'IMDb', href: `https://www.imdb.com/title/${item.imdbId}/` } : null,
    item.tmdbId ? { label: 'TMDB', href: `https://www.themoviedb.org/${isShow ? 'tv' : 'movie'}/${item.tmdbId}` } : null,
  ].filter((x): x is { label: string; href: string } => !!x);

  return (
    <>
      {similar.data?.length ? (
        <div className="mt-10">
          <Row title="More like this" testId="similar-row" inset="gutter">
            {similar.data.map((s) => (
              <RowItem key={s.id}>
                <PosterCard item={s} />
              </RowItem>
            ))}
          </Row>
        </div>
      ) : null}

      <div data-testid="detail-information" className="page-x mt-12 grid grid-cols-1 gap-8 border-t border-line-1 pt-8 sm:grid-cols-2 lg:grid-cols-3">
        <Block title="Information">
          <Field label={isShow ? 'First aired' : 'Released'}>{item.releaseDate ? formatDate(item.releaseDate, { day: 'numeric', month: 'long', year: 'numeric' }) : item.year ? String(item.year) : null}</Field>
          {!isShow ? <Field label="Run time">{item.runtimeMin ? formatRuntime(item.runtimeMin) : null}</Field> : null}
          <Field label="Rated">{item.certification}</Field>
          <Field label="Genres">{item.genres.join(', ')}</Field>
          {item.originalTitle && item.originalTitle !== item.title ? <Field label="Original title">{item.originalTitle}</Field> : null}
          <Field label={isShow ? 'Network & studios' : 'Studios'}>{item.studios.join(', ')}</Field>
          <Field label="TMDB rating">{item.rating ? `★ ${item.rating.toFixed(1)} / 10` : null}</Field>
          {item.anime && (item.anime.set ?? item.anime.auto) ? (
            <Field label="Anime numbering">
              <span data-testid="anime-credit">
                With{' '}
                <a className="underline decoration-line-2 underline-offset-2 hover:text-fg-0" href="https://anilist.co" target="_blank" rel="noreferrer">
                  AniList
                </a>{' '}
                and{' '}
                <a className="underline decoration-line-2 underline-offset-2 hover:text-fg-0" href="https://github.com/Fribb/anime-lists" target="_blank" rel="noreferrer">
                  anime-lists
                </a>
              </span>
            </Field>
          ) : null}
        </Block>
        {!isShow && (audio || subs) ? (
          <Block title="Languages">
            <Field label="Audio">{audio}</Field>
            <Field label="Subtitles">{subs || 'None in the file'}</Field>
          </Block>
        ) : null}
        {links.length ? (
          <Block title="Elsewhere">
            <div className="flex flex-wrap gap-2">
              {links.map((l) => (
                <a
                  key={l.label}
                  href={l.href}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex h-9 items-center gap-1.5 rounded-pill border border-line-2 px-3.5 text-sm font-medium hover:bg-bg-3"
                >
                  {l.label} <ExternalLink className="size-3.5" />
                </a>
              ))}
            </div>
          </Block>
        ) : null}
      </div>
    </>
  );
}
