import { AudioLines, Check, ChevronDown, ImageIcon, LoaderCircle, Play, Search, X } from 'lucide-react';
import { channelLabel, friendlyCodec, type ItemSummary, type PlaybackSession, type QueueItem, type TrackOption, type UserPrefs } from '@opex/shared';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { episodeCode, formatBitrate, formatRuntime, itemSubtitle } from '@/lib/format';
import { Artwork } from '@/components/media/Artwork';
import { Sheet } from '@/components/ui/Sheet';
import { Switch } from '@/components/ui/Controls';
import { SubtitleAdjustPanel, SubtitleStyleControls } from '@/components/SubtitleStyleControls';
import { FindSubtitlesOnline } from '@/components/subtitles/SubtitlesPanel';

// ── Audio & subtitles ────────────────────────────────────────────────────

function TrackButton({ active, onClick, children, sub }: { active: boolean; onClick: () => void; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cn('flex min-h-12 w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors', active ? 'bg-white/12 text-fg-0' : 'text-fg-1 hover:bg-white/6')}
    >
      <Check className={cn('size-4 shrink-0 text-accent-text', !active && 'invisible')} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block text-base font-medium">{children}</span>
        {sub ? <span className="block text-xs text-fg-2">{sub}</span> : null}
      </span>
    </button>
  );
}

/** A track list that shows about three tracks and scrolls the rest, so a file with many
 *  languages doesn't push the timing and style controls far down. The chosen track is
 *  scrolled into view when the list opens. */
function TrackList({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <div ref={ref} role="radiogroup" aria-label={label} data-testid="track-list" className="flex max-h-[11rem] flex-col gap-0.5 overflow-y-auto overscroll-contain">
      {children}
    </div>
  );
}

/** The details under a track's name, leaving out what the name already says. */
function trackSub(t: TrackOption, kind: 'audio' | 'subtitle'): string {
  const bits = [kind === 'subtitle' && t.imageBased ? 'Image subtitles' : friendlyCodec(t.codec)];
  if (kind === 'audio' && t.channels) bits.push(channelLabel(t.channels));
  if (t.isForced) bits.push('Forced');
  if (t.isSdh) bits.push('SDH');
  if (t.external) bits.push('External');
  const label = t.label.toLowerCase();
  return bits.filter((b) => !label.includes(b.toLowerCase())).join(' · ');
}

export function TracksSheet({
  open,
  onOpenChange,
  session,
  activeSubtitle,
  onAudio,
  onSubtitle,
  container,
  series,
  style,
  onStyle,
  onStylePreview,
  offset,
  onOffset,
  autoSync,
  findOnline,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  session: PlaybackSession;
  activeSubtitle: number | null;
  onAudio: (id: number) => void;
  onSubtitle: (id: number | null) => void;
  container: HTMLElement | null;
  /** Episodes: keep this subtitle choice for the whole series. */
  series?: { title: string; on: boolean; onChange: (on: boolean) => void } | null;
  style: UserPrefs['subtitleStyle'];
  onStyle: (patch: Partial<UserPrefs['subtitleStyle']>) => void;
  /** Live, unsaved style while a slider is dragged. */
  onStylePreview?: (patch: Partial<UserPrefs['subtitleStyle']> | null) => void;
  /** Subtitle delay (s, positive = later), for this title. */
  offset: number;
  onOffset: (v: number) => void;
  /** Match the subtitles to the speech (text subtitles only; null hides the button). */
  autoSync?: { busy: boolean; run: () => void } | null;
  /** Search OpenSubtitles for what's playing (admins on their own server; null hides it). */
  findOnline?: { itemId: number; onAdded: (language: string) => void } | null;
}) {
  const [styleOpen, setStyleOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [peek, setPeek] = useState(false);
  // Phones: size and height are set in a small panel over the video, with the sheet put away.
  const [adjusting, setAdjusting] = useState(false);
  return (
    <>
    {adjusting
      ? createPortal(
          <SubtitleAdjustPanel
            style={style}
            onChange={onStyle}
            onPreview={onStylePreview}
            onDone={() => {
              onStylePreview?.(null);
              setAdjusting(false);
              onOpenChange(true);
            }}
          />,
          container ?? document.body,
        )
      : null}
    <Sheet open={open} onOpenChange={onOpenChange} title="Audio & subtitles" side="auto" overlayStyle="media" container={container} className="lg:!max-w-2xl" peek={peek}>
      <div className="grid grid-cols-1 gap-6 landscape:grid-cols-2 lg:grid-cols-2">
        <section>
          <h3 className="mb-2 px-3 text-xs font-semibold uppercase tracking-wide text-fg-2">Audio</h3>
          <TrackList label="Audio track">
            {session.audioTracks.map((t) => (
              <TrackButton key={t.streamId} active={session.selectedAudioId === t.streamId} onClick={() => onAudio(t.streamId)} sub={trackSub(t, 'audio') || undefined}>
                {t.label}
              </TrackButton>
            ))}
            {session.audioTracks.length === 0 ? <p className="px-3 text-sm text-fg-2">No audio tracks.</p> : null}
          </TrackList>
        </section>
        <section>
          <h3 className="mb-2 px-3 text-xs font-semibold uppercase tracking-wide text-fg-2">Subtitles</h3>
          <TrackList label="Subtitles">
            <TrackButton active={activeSubtitle == null} onClick={() => onSubtitle(null)}>
              Off
            </TrackButton>
            {session.subtitleTracks.map((t) => (
              <TrackButton
                key={t.streamId}
                active={activeSubtitle === t.streamId}
                onClick={() => onSubtitle(t.streamId)}
                sub={
                  t.imageBased ? (
                    <span title="Picture-based subtitles are burned into the video, so the server converts it while you watch.">
                      <ImageIcon className="mr-1 inline size-3 align-[-1px]" aria-hidden />
                      {[trackSub(t, 'subtitle'), 'converts the video'].filter(Boolean).join(' · ')}
                    </span>
                  ) : (
                    trackSub(t, 'subtitle') || undefined
                  )
                }
              >
                {t.label}
              </TrackButton>
            ))}
          </TrackList>
          {series ? (
            <label className="mt-3 flex items-center justify-between gap-3 rounded-md border border-white/10 px-3 py-2.5">
              <span className="min-w-0 text-sm">
                <span className="block font-medium">Use for every episode</span>
                <span className="block truncate text-xs text-fg-2">{series.on ? `Remembered for ${series.title}` : `Of ${series.title}`}</span>
              </span>
              <Switch label={`Use this subtitle choice for every episode of ${series.title}`} checked={series.on} onCheckedChange={series.onChange} />
            </label>
          ) : null}
          {findOnline ? (
            <button
              type="button"
              data-testid="find-subtitles-toggle"
              aria-expanded={findOpen}
              onClick={() => setFindOpen((o) => !o)}
              className="mt-3 flex w-full items-center justify-between rounded-md px-3 py-2.5 text-left text-sm font-medium hover:bg-white/6"
            >
              <span className="inline-flex items-center gap-2">
                <Search className="size-4" /> Find subtitles online
              </span>
              <ChevronDown className={cn('size-4 transition-transform', findOpen && 'rotate-180')} />
            </button>
          ) : null}
        </section>
        {findOnline && findOpen ? (
          <section className="px-3 landscape:col-span-2 lg:col-span-2">
            <FindSubtitlesOnline itemId={findOnline.itemId} onAdded={findOnline.onAdded} />
          </section>
        ) : null}
      </div>
      <section className="mt-6 border-t border-white/10 pt-4" aria-label="Subtitle timing and style">
        <div className="flex flex-wrap items-center justify-between gap-3 px-3">
          <div>
            <p className="text-sm font-medium">Subtitle timing</p>
            <p className="text-xs text-fg-2">{offset === 0 ? 'In sync' : offset > 0 ? `${offset.toFixed(1)} s later` : `${Math.abs(offset).toFixed(1)} s earlier`}</p>
          </div>
          <div className="flex items-center gap-1" role="group" aria-label="Subtitle offset">
            {[-0.5, -0.1].map((d) => (
              <button key={d} type="button" onClick={() => onOffset(offset + d)} className="h-9 min-w-12 rounded-pill border border-white/15 px-2 text-sm hover:bg-white/10" aria-label={`Subtitles ${Math.abs(d)} seconds earlier`}>
                {d}
              </button>
            ))}
            <output data-testid="subtitle-offset" className="tabular w-16 text-center text-sm font-semibold">
              {offset > 0 ? '+' : ''}
              {offset.toFixed(1)} s
            </output>
            {[0.1, 0.5].map((d) => (
              <button key={d} type="button" onClick={() => onOffset(offset + d)} className="h-9 min-w-12 rounded-pill border border-white/15 px-2 text-sm hover:bg-white/10" aria-label={`Subtitles ${d} seconds later`}>
                +{d}
              </button>
            ))}
            {offset !== 0 ? (
              <button type="button" onClick={() => onOffset(0)} className="ml-1 h-9 rounded-pill px-3 text-sm text-fg-2 hover:text-fg-0">
                Reset
              </button>
            ) : null}
          </div>
        </div>
        {autoSync ? (
          <div className="mt-2 flex items-center justify-between gap-3 px-3">
            <p className="text-xs text-fg-2">Listens to the speech around this point and lines the subtitles up with it.</p>
            <button
              type="button"
              data-testid="subtitle-auto-sync"
              onClick={autoSync.run}
              disabled={autoSync.busy}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-pill border border-white/15 px-3 text-sm font-medium hover:bg-white/10 disabled:cursor-wait disabled:opacity-70"
            >
              {autoSync.busy ? <LoaderCircle className="size-4 animate-spin" /> : <AudioLines className="size-4" />}
              {autoSync.busy ? 'Listening…' : 'Auto sync'}
            </button>
          </div>
        ) : null}
        <button
          type="button"
          aria-expanded={styleOpen}
          onClick={() => setStyleOpen((o) => !o)}
          className="mt-3 flex w-full items-center justify-between rounded-md px-3 py-2.5 text-left text-sm font-medium hover:bg-white/6"
        >
          Subtitle style
          <ChevronDown className={cn('size-4 transition-transform', styleOpen && 'rotate-180')} />
        </button>
        {styleOpen ? (
          <div className="px-3">
            <SubtitleStyleControls
              style={style}
              onChange={onStyle}
              onPreview={onStylePreview}
              onPeek={setPeek}
              onAdjust={() => {
                setAdjusting(true);
                onOpenChange(false);
              }}
              dark
            />
          </div>
        ) : null}
      </section>
    </Sheet>
    </>
  );
}

// ── Stats for nerds ──────────────────────────────────────────────────────

function useLiveVideoStats(videoRef: RefObject<HTMLVideoElement | null>) {
  const [s, setS] = useState({ buffer: 0, dropped: 0, total: 0, width: 0, height: 0 });
  useEffect(() => {
    const tick = () => {
      const v = videoRef.current;
      if (!v) return;
      let buffer = 0;
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= v.currentTime) buffer = v.buffered.end(i) - v.currentTime;
      }
      const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
      setS({ buffer, dropped: q?.droppedVideoFrames ?? 0, total: q?.totalVideoFrames ?? 0, width: v.videoWidth, height: v.videoHeight });
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [videoRef]);
  return s;
}

export function StatsPanel({ session, videoRef, measuredBps, onClose }: { session: PlaybackSession; videoRef: RefObject<HTMLVideoElement | null>; measuredBps: number | null; onClose: () => void }) {
  const live = useLiveVideoStats(videoRef);
  const d = session.decision;
  const v = d.video;
  const a = d.audio;
  const rows: [string, React.ReactNode][] = [
    ['Mode', <span key="m" className="font-semibold uppercase">{d.mode}</span>],
    ['Summary', d.summary],
    ['Delivery', `${session.streamType === 'hls' ? 'HLS (fMP4)' : 'Direct (range)'} · ${session.resolvedQuality === 'original' ? 'Original' : `${session.resolvedQuality} Mbps`}${session.quality === 'auto' ? ' (Auto)' : ''}`],
    // "copy" means the stream is passed through untouched (direct play, or remuxed into HLS).
    ['Video', v ? `${v.action === 'copy' ? `${v.sourceCodec} · original` : `${v.sourceCodec} → ${v.codec}`} · ${v.width}×${v.height}${v.toneMap ? ' · tone-mapped' : ''}${v.hdr ? ' · HDR' : ''}` : '—'],
    ['Encoder', v ? (v.action === 'copy' ? 'None (not converted)' : `${v.encoder}${v.hwDecode ? ' · NVDEC' : ''}`) : '—'],
    ['Hardware', v && v.action === 'transcode' ? (v.encoder.includes('nvenc') ? 'Yes (GPU)' : 'No (CPU)') : 'Not needed'],
    ['Audio', a ? `${a.action === 'copy' ? `${a.sourceCodec} · original` : `${a.sourceCodec} → ${a.codec}`} · ${a.channels}ch${a.bitrate ? ` · ${formatBitrate(a.bitrate)}` : ''}` : '—'],
    ['Subtitles', d.subtitle.delivery === 'none' ? 'Off' : `${d.subtitle.codec ?? ''} · ${d.subtitle.delivery}`],
    ['Bitrate', formatBitrate(d.targetBitrate)],
    ['Bandwidth', measuredBps ? formatBitrate(measuredBps) : '—'],
    ['Rendered', live.width ? `${live.width}×${live.height}` : '—'],
    ['Buffer', `${live.buffer.toFixed(1)} s`],
    ['Dropped', `${live.dropped} / ${live.total} frames`],
    ['Session', session.sessionId.slice(0, 12)],
  ];
  return (
    <div
      data-testid="player-stats"
      className="glass pointer-events-auto absolute top-[calc(var(--safe-top)+4rem)] left-[max(1rem,var(--safe-left))] z-30 w-[min(24rem,calc(100vw-2rem))] rounded-lg border border-white/15 bg-black/70 p-3 font-mono text-[11px] leading-relaxed text-white"
      role="region"
      aria-label="Stats for nerds"
    >
      <div className="mb-1 flex items-center justify-between font-sans text-xs font-semibold">
        Stats for nerds
        <button type="button" onClick={onClose} aria-label="Close stats" className="grid size-7 place-items-center rounded-pill hover:bg-white/15">
          <X className="size-3.5" />
        </button>
      </div>
      <dl className="grid grid-cols-[6rem_1fr] gap-x-2">
        {rows.map(([k, val]) => (
          <div key={k} className="contents">
            <dt className="text-white/60">{k}</dt>
            <dd className="break-words">{val}</dd>
          </div>
        ))}
      </dl>
      {session.reasons.length ? (
        <div className="mt-2 border-t border-white/15 pt-2">
          <p className="mb-1 text-white/60">Why</p>
          <ul className="list-inside list-disc">
            {session.reasons.map((r) => (
              <li key={`${r.code}-${r.message}`}>{r.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ── Up Next ──────────────────────────────────────────────────────────────

export function UpNextCard({
  next,
  countdown,
  onPlay,
  onCancel,
}: {
  next: ItemSummary;
  /** Seconds left, or null when autoplay is off. */
  countdown: number | null;
  onPlay: () => void;
  onCancel: () => void;
}) {
  const label = next.kind === 'episode' ? [episodeCode(next.seasonNumber, next.episodeNumber, next.episodeEnd), next.title].filter(Boolean).join(' · ') : next.title;
  return (
    <div
      data-testid="up-next"
      role="dialog"
      aria-label="Up next"
      className="glass pointer-events-auto absolute right-[max(1rem,var(--safe-right))] bottom-[calc(var(--safe-bottom)+7.5rem)] z-30 w-[min(22rem,calc(100vw-2rem))] animate-pop-in overflow-hidden rounded-lg border border-white/15 bg-black/70 text-white"
    >
      <div className="flex gap-3 p-3">
        <button type="button" onClick={onPlay} className="relative w-32 shrink-0 overflow-hidden rounded-md" aria-label={`Play ${label} now`}>
          <Artwork image={next.still ?? next.backdrop ?? next.poster} alt="" aspect="landscape" sizes="128px" width={240} widths={[240, 320]} />
          <span className="absolute inset-0 grid place-items-center bg-black/30">
            <Play className="size-6 fill-white" />
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/70">{countdown != null ? `Up next in ${countdown}` : 'Up next'}</p>
          <p className="line-clamp-2 text-sm font-semibold">{next.kind === 'episode' ? next.showTitle : next.title}</p>
          <p className="truncate text-xs text-white/70">{next.kind === 'episode' ? label : [next.year, formatRuntime(next.runtimeMin)].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      {countdown != null ? (
        <div className="h-0.5 bg-white/20">
          <div className="h-full bg-accent transition-[width] duration-1000 ease-linear" style={{ width: `${(countdown / 10) * 100}%` }} />
        </div>
      ) : null}
      <div className="flex border-t border-white/10">
        <button type="button" onClick={onCancel} className="h-11 flex-1 text-sm font-medium text-white/80 hover:bg-white/10">
          Cancel
        </button>
        <button type="button" onClick={onPlay} className="h-11 flex-1 text-sm font-semibold text-accent-text hover:bg-white/10">
          Play now
        </button>
      </div>
    </div>
  );
}

// ── Playlist queue ───────────────────────────────────────────────────────

export function QueueSheet({
  open,
  onOpenChange,
  name,
  items,
  index,
  onJump,
  container,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  name: string;
  items: QueueItem[];
  index: number;
  onJump: (i: number) => void;
  container: HTMLElement | null;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={name} description={`${index + 1} of ${items.length}`} side="auto" overlayStyle="media" container={container}>
      <ol className="flex flex-col gap-0.5">
        {items.map((q, i) => (
          <li key={`${q.entryId}-${q.item.id}-${i}`}>
            <button
              type="button"
              onClick={() => onJump(i)}
              aria-current={i === index ? 'true' : undefined}
              className={cn('flex w-full items-center gap-3 rounded-md p-2 text-left', i === index ? 'bg-white/12' : 'hover:bg-white/6', i < index && 'opacity-60')}
            >
              <span className="tabular w-6 text-center text-xs text-fg-2">{i === index ? '▶' : i + 1}</span>
              <Artwork image={q.item.still ?? q.item.backdrop ?? q.item.poster} alt="" aspect="landscape" sizes="96px" width={160} widths={[160, 240]} className="w-24 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{q.item.kind === 'episode' ? q.item.title : q.item.title}</span>
                <span className="block truncate text-xs text-fg-2">{itemSubtitle(q.item)}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </Sheet>
  );
}
