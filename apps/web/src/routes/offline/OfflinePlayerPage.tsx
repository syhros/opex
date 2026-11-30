/**
 * Plays a download from this device's storage: the service worker answers the video's byte
 * ranges from the saved pieces, so nothing here needs the server. A plain <video> with a few
 * controls (no native fullscreen on iPhone, which would bring up the Dynamic Island's player).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Captions, Maximize, Minimize, Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import { cn } from '@/lib/cn';
import { episodeCode, formatClock } from '@/lib/format';
import { useDocumentTitle } from '@/lib/hooks';
import { fullscreenIsRedundant } from '@/lib/install';
import { setMediaSession } from '@/lib/mediaSession';
import { posterUrl, recordOfflineProgress, subtitleUrl, useOfflineEntries, videoUrl } from '@/lib/offline';
import { Button } from '@/components/ui/Button';
import { DropdownContent, DropdownItem, DropdownMenu, DropdownTrigger } from '@/components/ui/Menu';
import { EmptyState } from '@/components/ui/States';

const SKIP_S = 10;
const SAVE_EVERY_S = 10;

export function OfflinePlayerPage() {
  const { key } = useParams({ strict: false }) as { key: string };
  const entry = useOfflineEntries().find((e) => e.key === key) ?? null;
  const navigate = useNavigate();
  useDocumentTitle(entry ? entry.item.title : 'Downloads');
  const controlled = typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;

  const back = () => void navigate({ to: '/offline' });

  if (!entry || entry.state !== 'done') {
    return (
      <Shell>
        <EmptyState title={entry ? 'Still downloading' : 'Not on this device'} action={<BackButton />}>
          {entry ? 'This download hasn’t finished yet.' : 'This download was removed, or saved in another browser.'}
        </EmptyState>
      </Shell>
    );
  }
  if (!controlled) {
    return (
      <Shell>
        <EmptyState
          title="Reload once to play downloads"
          action={
            <div className="flex flex-col items-center gap-3">
              <Button variant="primary" onClick={() => window.location.reload()}>
                Reload
              </Button>
              <BackButton />
            </div>
          }
        >
          opex has just been updated on this device and needs to restart before it can play from storage.
        </EmptyState>
      </Shell>
    );
  }
  return <Player entryKey={key} onClose={back} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="grid min-h-dvh place-items-center bg-bg-0 px-6">{children}</div>;
}

function BackButton() {
  return (
    <Link to="/offline" className="inline-flex items-center gap-1.5 text-sm font-medium text-accent-text hover:underline">
      <ArrowLeft className="size-4" /> Downloads
    </Link>
  );
}

function Player({ entryKey, onClose }: { entryKey: string; onClose: () => void }) {
  const entry = useOfflineEntries().find((e) => e.key === entryKey)!;
  const videoRef = useRef<HTMLVideoElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(entry.durationS);
  const [chrome, setChrome] = useState(true);
  const [subtitle, setSubtitle] = useState<number | null>(() => entry.subtitles.find((s) => s.forced)?.streamId ?? null);
  const [isFs, setIsFs] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastSaved = useRef(0);
  const hideTimer = useRef<number | undefined>(undefined);
  const canFullscreen = typeof document !== 'undefined' && typeof document.documentElement.requestFullscreen === 'function' && !fullscreenIsRedundant();
  const item = entry.item;
  const subtitleLine = item.kind === 'episode' ? [item.showTitle, episodeCode(item.seasonNumber, item.episodeNumber, item.episodeEnd)].filter(Boolean).join(' · ') : item.year ? String(item.year) : '';

  const save = useCallback(
    (state: 'paused' | 'stopped') => {
      const v = videoRef.current;
      if (!v || !Number.isFinite(v.currentTime) || v.currentTime < 1) return;
      const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : entry.durationS;
      recordOfflineProgress(entryKey, v.ended ? d : v.currentTime, d, state);
      lastSaved.current = v.currentTime;
    },
    [entryKey, entry.durationS],
  );

  // Show the controls, then fade them out while it plays.
  const poke = useCallback(() => {
    setChrome(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setChrome(false);
    }, 3000);
  }, []);

  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
    poke();
  }, [poke]);
  const seekBy = useCallback(
    (d: number) => {
      const v = videoRef.current;
      if (!v) return;
      v.currentTime = Math.max(0, Math.min((v.duration || duration) - 0.5, v.currentTime + d));
      poke();
    },
    [duration, poke],
  );

  // Carry on where it was left on this device.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onMeta = () => {
      if (Number.isFinite(v.duration)) setDuration(v.duration);
      const resume = entry.positionS;
      if (resume > 5 && resume < (v.duration || entry.durationS) - 30) v.currentTime = resume;
      void v.play().catch(() => setPlaying(false));
    };
    v.addEventListener('loadedmetadata', onMeta, { once: true });
    return () => v.removeEventListener('loadedmetadata', onMeta);
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Subtitles: the browser's own rendering of the WebVTT tracks.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const apply = () => {
      for (const t of Array.from(v.textTracks)) {
        t.mode = t.id === `sub-${subtitle}` ? 'showing' : 'disabled';
      }
    };
    apply();
    v.textTracks.addEventListener('addtrack', apply);
    return () => v.textTracks.removeEventListener('addtrack', apply);
  }, [subtitle]);

  // Lock screen and Control Centre.
  useEffect(() => {
    const clear = setMediaSession(item, {
      play: () => void videoRef.current?.play(),
      pause: () => videoRef.current?.pause(),
      seekBy,
      seekTo: (t) => {
        if (videoRef.current) videoRef.current.currentTime = t;
      },
      skipBackS: SKIP_S,
      skipForwardS: SKIP_S,
    });
    // The artwork from the server may not load offline: use the saved poster.
    if (entry.poster && 'mediaSession' in navigator && navigator.mediaSession.metadata) {
      try {
        navigator.mediaSession.metadata.artwork = [{ src: new URL(posterUrl(entryKey), window.location.origin).href, type: 'image/jpeg' }];
      } catch {
        /* unsupported */
      }
    }
    return clear;
  }, [item, entry.poster, entryKey, seekBy]);

  // Save where it got to when leaving, and when the page is hidden.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') save('paused');
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      save('stopped');
    };
  }, [save]);

  useEffect(() => {
    const onFs = () => setIsFs(document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
      if (e.key === ' ' || e.key === 'k') {
        e.preventDefault();
        toggle();
      } else if (e.key === 'ArrowLeft' || e.key === 'j') seekBy(-SKIP_S);
      else if (e.key === 'ArrowRight' || e.key === 'l') seekBy(SKIP_S);
      else if (e.key === 'Escape' && !document.fullscreenElement) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle, seekBy, onClose]);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const pct = duration > 0 ? Math.min(100, (time / duration) * 100) : 0;

  return (
    <div
      ref={rootRef}
      className={cn('fixed inset-0 z-50 bg-black text-white select-none', !chrome && playing && 'cursor-none')}
      data-testid="offline-player"
      onPointerMove={(e) => e.pointerType === 'mouse' && poke()}
    >
      <video
        ref={videoRef}
        src={videoUrl(entryKey)}
        poster={entry.poster ? posterUrl(entryKey) : undefined}
        playsInline
        preload="auto"
        className="absolute inset-0 size-full object-contain"
        onClick={() => (chrome ? toggle() : poke())}
        onPlay={() => {
          setPlaying(true);
          poke();
        }}
        onPause={() => {
          setPlaying(false);
          setChrome(true);
          save('paused');
        }}
        onEnded={() => {
          setPlaying(false);
          setChrome(true);
          save('stopped');
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          setTime(t);
          if (Math.abs(t - lastSaved.current) >= SAVE_EVERY_S) save('paused');
        }}
        onError={() => setFailed(true)}
        data-testid="offline-video"
      >
        {entry.subtitles.map((s) => (
          <track key={s.streamId} id={`sub-${s.streamId}`} kind="subtitles" src={subtitleUrl(entryKey, s.streamId)} label={s.label} srcLang={s.language ?? undefined} />
        ))}
      </video>

      {failed ? (
        <div className="absolute inset-0 grid place-items-center bg-black/80 px-6 text-center">
          <div>
            <p className="text-lg font-semibold">This download won’t play</p>
            <p className="mt-2 text-sm text-white/70">Part of it may be missing. Remove it in Downloads and download it again.</p>
            <Button className="mt-5" onClick={onClose}>
              Downloads
            </Button>
          </div>
        </div>
      ) : null}

      <div
        className={cn(
          'pointer-events-none absolute inset-0 flex flex-col justify-between bg-gradient-to-b from-black/70 via-transparent to-black/80 transition-opacity duration-300',
          chrome ? 'opacity-100' : 'opacity-0',
        )}
      >
        <div className={cn('flex items-center gap-3 px-4 pt-[max(env(safe-area-inset-top),1rem)]', chrome && 'pointer-events-auto')}>
          <button type="button" onClick={onClose} aria-label="Close" className="-ml-2 grid size-11 place-items-center rounded-pill hover:bg-white/10" data-testid="offline-close">
            <ArrowLeft className="size-6" />
          </button>
          <div className="min-w-0 flex-1">
            {subtitleLine ? <p className="truncate text-xs text-white/70">{subtitleLine}</p> : null}
            <p className="truncate text-base font-semibold">{item.title}</p>
          </div>
          {entry.subtitles.length > 0 ? (
            <DropdownMenu>
              <DropdownTrigger asChild>
                <button type="button" aria-label="Subtitles" className={cn('grid size-11 place-items-center rounded-pill hover:bg-white/10', subtitle != null && 'text-accent-text')}>
                  <Captions className="size-6" />
                </button>
              </DropdownTrigger>
              <DropdownContent align="end">
                <DropdownItem onSelect={() => setSubtitle(null)}>{subtitle == null ? '✓ ' : ''}Off</DropdownItem>
                {entry.subtitles.map((s) => (
                  <DropdownItem key={s.streamId} onSelect={() => setSubtitle(s.streamId)}>
                    {subtitle === s.streamId ? '✓ ' : ''}
                    {s.label}
                  </DropdownItem>
                ))}
              </DropdownContent>
            </DropdownMenu>
          ) : null}
          {canFullscreen ? (
            <button
              type="button"
              aria-label={isFs ? 'Exit full screen' : 'Full screen'}
              className="grid size-11 place-items-center rounded-pill hover:bg-white/10"
              onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : void rootRef.current?.requestFullscreen().catch(() => undefined))}
            >
              {isFs ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
            </button>
          ) : null}
        </div>

        <div className={cn('flex items-center justify-center gap-10', chrome && 'pointer-events-auto')}>
          <button type="button" aria-label={`Back ${SKIP_S} seconds`} onClick={() => seekBy(-SKIP_S)} className="grid size-14 place-items-center rounded-pill hover:bg-white/10">
            <RotateCcw className="size-7" />
          </button>
          <button
            type="button"
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={toggle}
            className="glass grid size-18 place-items-center rounded-pill border border-white/20"
            data-testid="offline-play"
          >
            {playing ? <Pause className="size-8 fill-current" /> : <Play className="size-8 translate-x-0.5 fill-current" />}
          </button>
          <button type="button" aria-label={`Forward ${SKIP_S} seconds`} onClick={() => seekBy(SKIP_S)} className="grid size-14 place-items-center rounded-pill hover:bg-white/10">
            <RotateCw className="size-7" />
          </button>
        </div>

        <div className={cn('px-4 pb-[max(env(safe-area-inset-bottom),1rem)]', chrome && 'pointer-events-auto')}>
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={1}
            value={Math.min(time, duration || 0)}
            aria-label="Seek"
            aria-valuetext={`${formatClock(time)} of ${formatClock(duration)}`}
            onChange={(e) => {
              const v = videoRef.current;
              if (v) v.currentTime = Number(e.currentTarget.value);
              setTime(Number(e.currentTarget.value));
              poke();
            }}
            className="h-6 w-full cursor-pointer accent-[var(--color-accent)]"
            style={{ background: 'transparent' }}
            data-progress={pct}
          />
          <div className="tabular flex justify-between text-xs text-white/80">
            <span>{formatClock(time)}</span>
            <span>-{formatClock(Math.max(0, duration - time))}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
