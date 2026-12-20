/** Rotating home hero: backdrop + title logo + metadata + Play/Resume + More info. */
import { Info, Play } from 'lucide-react';
import type { ItemSummary } from '@opex/shared';
import { imageSrcSet, imageUrl } from '@/lib/images';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { blurbCandidates } from '@/lib/blurb';
import { blurhashToDataUrl } from '@/lib/blurhash';
import { cn } from '@/lib/cn';
import { ItemLink } from '@/components/media/ItemLink';
import { ItemScope, titleKey } from '@/components/media/ItemScope';
import { formatRuntime, playButtonLabel } from '@/lib/format';
import { useImageOk, useReducedMotion } from '@/lib/hooks';
import { Button } from '@/components/ui/Button';
import { ScopedLink, useScopedNavigate, useServerScope } from '@/components/ScopedLink';
import { usePlayBest } from '@/queries/sources';

const ROTATE_MS = 9000;

/** True after the first scroll, touch, pointer or key press on the page. */
function useEngaged(): boolean {
  const [engaged, setEngaged] = useState(false);
  useEffect(() => {
    if (engaged) return;
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
    const on = () => setEngaged(true);
    for (const e of events) window.addEventListener(e, on, { passive: true, once: true });
    return () => {
      for (const e of events) window.removeEventListener(e, on);
    };
  }, [engaged]);
  return engaged;
}

export function Hero({ items }: { items: ItemSummary[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduced = useReducedMotion();
  const engaged = useEngaged();
  const scope = useServerScope();
  const count = items.length;

  // Auto-advance once the viewer is actually using the page, so the first screen settles
  // instead of swapping artwork while it is still loading (and on a phone left idle).
  // `index` is a dependency so a swipe or dot tap restarts the countdown.
  useEffect(() => {
    if (count < 2 || paused || reduced || !engaged) return;
    const t = setTimeout(() => setIndex((i) => (i + 1) % count), ROTATE_MS);
    return () => clearTimeout(t);
  }, [count, paused, reduced, engaged, index]);

  // Horizontal swipe (touch or pen) steps through the titles; vertical drags still scroll.
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || count < 2) return;
    swipe.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = swipe.current;
    swipe.current = null;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    setIndex((i) => (((i + (dx < 0 ? 1 : -1)) % count) + count) % count);
  };

  if (count === 0) return null;
  const item = items[index % count]!;
  // Under the top bar on your own Home; on a friend's, below the "You're watching" banner.
  const underNav = scope === null;

  return (
    <section
      data-testid="hero"
      aria-roledescription="carousel"
      aria-label="Featured"
      className={cn('relative mb-6 touch-pan-y lg:mb-10', underNav && 'lg:-mt-[var(--topnav-h)]')}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (swipe.current = null)}
    >
      {/* Content is anchored to the artwork box, not the section, so the in-flow
          dots row below never ends up under the buttons on phones. */}
      <div className="relative">
        <div className="relative aspect-[4/5] w-full overflow-hidden sm:aspect-[16/9] lg:aspect-[21/9] lg:max-h-[75vh] lg:min-h-[32rem]">
          {items.map((it, i) => (
            // Other slides only fetch artwork once rotation can actually reach them (stacked in the
          // viewport, loading="lazy" would not defer them and they'd compete with the first image).
          <HeroBackdrop key={titleKey(it)} item={it} active={i === index % count} priority={i === 0} load={i === index % count || engaged} />
          ))}
          <div className="hero-scrim absolute inset-0" />
        </div>
        {/* Lined up with the rows below (the left gutter). The width cap sits inside it. */}
        <div className="page-gutter absolute inset-x-0 bottom-0 pb-2 lg:bottom-[12%] lg:pb-0">
          <div className="lg:max-w-[41rem]">
            <ItemScope key={titleKey(item)} item={item}>
              <HeroContent item={item} />
            </ItemScope>
          </div>
        </div>
      </div>
      {count > 1 ? (
        <div className="page-gutter mt-4 flex justify-center gap-1.5 lg:absolute lg:right-0 lg:bottom-[12%] lg:mt-0" role="tablist" aria-label="Featured items">
          {items.map((it, i) => (
            <button
              key={titleKey(it)}
              type="button"
              role="tab"
              aria-selected={i === index % count}
              aria-label={it.title}
              onClick={() => setIndex(i)}
              className={cn('h-1.5 rounded-pill transition-all duration-[var(--dur-base)]', i === index % count ? 'w-6 bg-fg-0' : 'w-1.5 bg-fg-3 hover:bg-fg-2')}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function HeroBackdrop({ item, active, priority, load }: { item: ItemSummary; active: boolean; priority: boolean; load: boolean }) {
  const img = item.backdrop ?? item.still ?? item.poster;
  const mobilePoster = item.poster ?? img;
  const placeholder = img ? blurhashToDataUrl(img.blurhash) : null;
  // A friend's featured title (joined Home) loads its artwork from their server.
  const scope = item.remote ? item.remote.serverId : undefined;
  return (
    <div
      aria-hidden={!active}
      className={cn('hero-art hero-art-full absolute inset-0 transition-opacity duration-[900ms] ease-out', active ? 'opacity-100' : 'opacity-0')}
      style={placeholder ? { backgroundImage: `url(${placeholder})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
    >
      {img && load ? (
        <picture>
          {mobilePoster && mobilePoster !== img ? (
            <source media="(max-width: 639px)" srcSet={imageSrcSet(mobilePoster.id, [480, 640, 960, 1280], 'webp', scope)} sizes="100vw" />
          ) : null}
          <img
            src={imageUrl(img.id, 1280, 'webp', scope)}
            srcSet={imageSrcSet(img.id, [640, 960, 1280, 1920], 'webp', scope)}
            sizes="100vw"
            alt=""
            width={1920}
            height={1080}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'low'}
            decoding="async"
            className="size-full object-cover object-top sm:object-center"
          />
        </picture>
      ) : null}
    </div>
  );
}

function HeroContent({ item }: { item: ItemSummary }) {
  const navigate = useScopedNavigate();
  const playBest = usePlayBest();
  const { verb, detail } = playButtonLabel(item);
  const logoSrc = item.logo ? imageUrl(item.logo.id, 640, 'webp', item.remote ? item.remote.serverId : undefined) : null;
  const logo = useImageOk(logoSrc);
  const meta = [item.year, item.kind === 'show' ? 'TV' : formatRuntime(item.runtimeMin), item.certification, item.genres.slice(0, 2).join(', ')].filter(Boolean);
  // Phones show the poster (HeroBackdrop), which has the title printed on it: drawing the logo
  // too put "DJANGO" on screen twice. The link keeps the title for screen readers.
  const onPoster = item.poster ? 'max-sm:hidden' : '';
  const detailLink =
    item.kind === 'show' ? (
      <ScopedLink to="/show/$id" params={{ id: String(item.id) }} className="inline-flex h-12 items-center gap-2 rounded-pill border border-line-2 bg-bg-3/60 px-5 font-semibold backdrop-blur hover:bg-bg-4">
        <Info className="size-5" /> More info
      </ScopedLink>
    ) : (
      <ScopedLink to="/movie/$id" params={{ id: String(item.id) }} className="inline-flex h-12 items-center gap-2 rounded-pill border border-line-2 bg-bg-3/60 px-5 font-semibold backdrop-blur hover:bg-bg-4">
        <Info className="size-5" /> More info
      </ScopedLink>
    );
  return (
    <div className="animate-fade-in">
      {/* The title opens the info page (Play starts it). */}
      <ItemLink item={item} className={cn('block w-fit max-w-full', onPoster)} aria-label={`${item.title}, more info`}>
        {item.logo && logo.ok ? (
          <img
            src={logoSrc!}
            onError={logo.onError}
            alt={item.title}
            width={item.logo.width ?? 640}
            height={item.logo.height ?? 240}
            className="mb-4 h-auto max-h-24 w-auto max-w-[70%] object-contain object-left drop-shadow-[0_2px_12px_rgba(0,0,0,0.5)] sm:max-h-28 lg:max-h-36"
          />
        ) : (
          <p className="mb-3 text-3xl font-bold tracking-tight text-balance drop-shadow hover:underline lg:text-4xl">{item.title}</p>
        )}
      </ItemLink>
      <p className="mb-2 text-sm text-fg-1">{meta.join(' · ')}</p>
      <HeroBlurb overview={item.overview} tagline={item.tagline} />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          size="lg"
          icon={<Play className="size-5 fill-current" />}
          onClick={() => {
            // Shows: play the server's resume/next target via the detail's playTarget; the show page handles it.
            if (item.kind === 'show') void navigate({ to: '/show/$id', params: { id: String(item.id) } });
            else void playBest(item, item.sources);
          }}
        >
          {verb}
          {detail && verb === 'Resume' ? <span className="font-normal opacity-80">· {detail.split(' · ').pop()}</span> : null}
        </Button>
        {detailLink}
      </div>
    </div>
  );
}

const BLURB_LINES = 2;

/**
 * At most two lines of copy, without cutting a sentence: the whole overview if it fits, else
 * its leading sentences, else the tagline; only the last resort is clamped with an ellipsis.
 * Re-measured when the width changes. Hidden on phones, where the artwork is portrait.
 */
function HeroBlurb({ overview, tagline }: { overview: string | null; tagline?: string | null }) {
  const boxRef = useRef<HTMLParagraphElement>(null);
  const candidates = useMemo(() => blurbCandidates(overview, tagline), [overview, tagline]);
  const [text, setText] = useState(candidates[0] ?? '');
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box || !candidates.length) return;
    const measure = () => {
      const probe = box.cloneNode() as HTMLParagraphElement;
      probe.removeAttribute('data-testid');
      Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', display: 'block', webkitLineClamp: 'none', width: `${box.clientWidth}px` });
      box.parentElement!.appendChild(probe);
      const line = parseFloat(getComputedStyle(probe).lineHeight) || 24;
      let pick = candidates[candidates.length - 1]!;
      // Prefer the overview's sentences; the tagline only when no sentence fits.
      const fits = (t: string) => {
        probe.textContent = t;
        return probe.scrollHeight <= line * BLURB_LINES + 2;
      };
      const overviewFit = candidates.find((t) => t !== tagline && fits(t));
      if (overviewFit) pick = overviewFit;
      else if (tagline && fits(tagline)) pick = tagline;
      else pick = candidates[candidates.length - (tagline ? 2 : 1)] ?? pick;
      probe.remove();
      setText(pick);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [candidates, tagline]);
  if (!candidates.length) return <div className="mb-4" />;
  return (
    <div className="relative mb-5 hidden max-w-xl sm:block">
      <p ref={boxRef} data-testid="hero-blurb" className="line-clamp-2 text-base text-fg-1">
        {text}
      </p>
    </div>
  );
}

export function HeroSkeleton() {
  return (
    <div className="relative mb-6 aspect-[4/5] w-full sm:aspect-[16/9] lg:aspect-[21/9] lg:max-h-[75vh] lg:min-h-[32rem]" aria-hidden>
      <div className="skeleton absolute inset-0 rounded-none" />
      <div className="page-gutter absolute inset-x-0 bottom-6 lg:bottom-[14%]">
        <div className="skeleton mb-4 h-14 w-64" />
        <div className="skeleton mb-5 h-4 w-48" />
        <div className="flex gap-3">
          <div className="skeleton h-12 w-32 rounded-pill" />
          <div className="skeleton h-12 w-36 rounded-pill" />
        </div>
      </div>
    </div>
  );
}
