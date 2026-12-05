/**
 * /watch/:itemId?playlist=&index=&t=&shuffle= — the player.
 * A custom control layer over <video>; captions-first; touch gestures + desktop keyboard.
 * In the desktop app the same controls drive mpv (see lib/native.ts).
 */
import { useParams, useRouter, useSearch } from '@tanstack/react-router';
import {
  Airplay,
  ArrowLeft,
  Captions,
  Gauge,
  Info,
  ListOrdered,
  ListPlus,
  ListVideo,
  Crop,
  Maximize,
  Minimize,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  ScreenShare,
  SkipForward,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { QUALITY_OPTIONS, normalizeLang, type ItemSummary, type QualityId, type SubtitleSyncResult, type UserPrefs } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { getCapabilities } from '@/lib/capabilities';
import { getNativeBridge, nativeSubtitleStyle } from '@/lib/native';
import { episodeCode, formatClock } from '@/lib/format';
import { useDocumentTitle, useLatest } from '@/lib/hooks';
import { setMediaSession, setPositionState } from '@/lib/mediaSession';
import { fullscreenIsRedundant } from '@/lib/install';
import { canShiftCaptions, captionShiftCss, cueCss, cueLift, cuePlacement, cueScale, padCueText, readSubtitleOffset, readSubtitleSpeed, shiftCues, storeSubtitleOffset, storeSubtitleSpeed } from '@/lib/subtitles';
import { seededShuffle } from '@/lib/reorder';
import { useMe, usePrefs, useUpdatePrefs } from '@/queries/auth';
import { putPlaylistResume, usePlaylistQueue } from '@/queries/lists';
import type { WatchSearch } from '@/router';
import { openAddToPlaylist } from '@/components/media/addToPlaylist';
import { Button, Spinner } from '@/components/ui/Button';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownRadioGroup, DropdownRadioItem, DropdownTrigger } from '@/components/ui/Menu';
import { QueueSheet, StatsPanel, TracksPopover, TracksSheet, UpNextCard } from './Panels';
import { useParty } from './useParty';
import { WatchTogetherSheet } from './WatchTogether';
import { markContinued, showSkipIntro, wasContinued } from '@/lib/intro';
import { creditsSkip, upNextStart } from '@/lib/credits';
import { cropTransform, PICTURE_MODES, pictureModeLabel, readPictureMode, storePictureMode, type PictureMode } from '@/lib/picture';
import { LiveClock, LiveScrubber } from './LiveTime';
import { usePlaybackSession } from './usePlaybackSession';
import { useProgressReporter } from './useProgressReporter';
import { useStyledSubtitles } from './useStyledSubtitles';
import { useSeriesSubtitles, useSetSeriesSubtitles } from '@/queries/series';
import { useStreamFeed, useStreamSettings, useStreamSound, useStreamWindowState } from '@/lib/streamWindow';
import { StreamPanel } from './StreamPanel';
import { seriesPrefFromPick } from '@/lib/seriesSubtitles';
import { useScopedNavigate } from '@/components/ScopedLink';
import { currentScope } from '@/lib/serverScope';
import { useStore } from '@/lib/store';
import { clampMiniPos, clampMiniWidth, miniPlayerStore, playerKey, readMiniPos, readMiniWidth, storeMiniPos, storeMiniWidth, useLocalWatch, type MiniPos } from '@/lib/miniPlayer';
import { useNativeMiniHole } from '@/lib/nativeMiniHole';
import { MiniPlayerControls } from './MiniPlayer';
import { useDesktopFullScreen } from '@/lib/desktopWindow';

type WebkitVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitShowPlaybackTargetPicker?: () => void;
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: string) => void;
  remote?: { watchAvailability: (cb: (a: boolean) => void) => Promise<number>; cancelWatchAvailability: (id?: number) => Promise<void>; prompt: () => Promise<void> };
};

/** A friend's server (/s/<server>/watch/<id>): the player as a plain page, no mini player. */
export function PlayerPage() {
  const { itemId } = useParams({ strict: false }) as { itemId: string };
  const search = useSearch({ strict: false }) as WatchSearch;
  // Remount per item so every bit of session state resets cleanly.
  return <Player key={playerKey(Number(itemId), search)} itemId={Number(itemId)} search={search} />;
}

/**
 * This server's player, mounted by the signed-in layout rather than the /watch route so it
 * survives leaving /watch: full size on /watch/<id>, and the mini player (lib/miniPlayer.ts)
 * anywhere else. The same key in both places means the same player, still playing.
 */
export function PlayerHost() {
  const watch = useLocalWatch();
  const mini = useStore(miniPlayerStore);
  const watchKey = watch ? playerKey(watch.itemId, watch.search) : null;
  // Something else was opened full size: the mini player's video is gone for good.
  useEffect(() => {
    if (watchKey && mini && playerKey(mini.itemId, mini.search) !== watchKey) miniPlayerStore.set(null);
  }, [watchKey, mini]);
  // The popped-out title opened full size (from its page, say): the picture is back in opex.
  const lastWatch = useRef(watchKey);
  useEffect(() => {
    const entered = watchKey !== null && watchKey !== lastWatch.current;
    lastWatch.current = watchKey;
    const m = miniPlayerStore.get();
    if (entered && m?.popped && playerKey(m.itemId, m.search) === watchKey) miniPlayerStore.set({ ...m, popped: false });
  }, [watchKey]);
  if (watch) return <Player key={watchKey!} itemId={watch.itemId} search={watch.search} hosted />;
  if (mini) return <Player key={playerKey(mini.itemId, mini.search)} itemId={mini.itemId} search={mini.search} mode="mini" popped={!!mini.popped} hosted />;
  return null;
}

function Player({
  itemId,
  search,
  mode = 'full',
  popped = false,
  hosted = false,
}: {
  itemId: number;
  search: WatchSearch;
  mode?: 'full' | 'mini';
  /** Desktop app: the picture is in the pop-out window (picture in picture). */
  popped?: boolean;
  hosted?: boolean;
}) {
  const mini = mode === 'mini';
  const poppedOut = mini && popped;
  const navigate = useScopedNavigate();
  const router = useRouter();
  const prefs = usePrefs();
  const profile = useMemo(() => getCapabilities(), []);
  // Desktop app: mpv plays the stream. Its point is direct play, so Auto means Original there.
  const native = useMemo(() => getNativeBridge(), []);
  const nativeSubtitlesRef = useRef({ delayS: 0, speed: 1, style: nativeSubtitleStyle(prefs.subtitleStyle) });
  const videoRef = useRef<WebkitVideo>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const styledRef = useRef<(streamId: number | null) => boolean>(() => false);
  const cueOriginals = useRef(new WeakMap<object, { start: number; end: number }>());
  const updatePrefs = useUpdatePrefs();
  // Unsaved style while a size/height slider is dragged, drawn over the saved prefs.
  const [stylePreview, setStylePreview] = useState<Partial<UserPrefs['subtitleStyle']> | null>(null);
  const subStyle = useMemo(() => (stylePreview ? { ...prefs.subtitleStyle, ...stylePreview } : prefs.subtitleStyle), [prefs.subtitleStyle, stylePreview]);

  const pb = usePlaybackSession(videoRef, {
    itemId,
    profile,
    initialQuality: native && prefs.quality === 'auto' ? 'original' : prefs.quality,
    startS: search.t,
    playlistId: search.playlist,
    onNotice: setNotice,
    isStyledRef: styledRef,
    nativeSubtitlesRef,
  });
  const session = pb.session;
  const seriesShowId = session?.item.kind === 'episode' ? session.item.showId : null;
  const seriesSubs = useSeriesSubtitles(seriesShowId);
  const setSeries = useSetSeriesSubtitles(seriesShowId);
  // Subtitle timing (delay, and speed for a file timed for another frame rate). On this server
  // it's kept with the file, per subtitle, for every viewer and device; on a friend's server,
  // in this browser, per title.
  const ownServer = currentScope() === null;
  const [subOffset, setSubOffsetState] = useState(() => (ownServer ? 0 : readSubtitleOffset(itemId)));
  const [subSpeed, setSubSpeedState] = useState(() => (ownServer ? 1 : readSubtitleSpeed(itemId)));
  const timingRef = useRef({ offset: subOffset, speed: subSpeed });
  const savedTimings = useRef(new Map<string, { offset: number; speed: number }>());
  const pendingSave = useRef<{ timer: number; run: () => void } | null>(null);
  const flushTiming = () => {
    const p = pendingSave.current;
    pendingSave.current = null;
    if (p) {
      window.clearTimeout(p.timer);
      p.run();
    }
  };
  const applyTiming = (patch: { offset?: number; speed?: number }, source: 'manual' | 'auto' = 'manual') => {
    const next = {
      offset: patch.offset !== undefined ? Math.round(patch.offset * 10) / 10 : timingRef.current.offset,
      speed: patch.speed ?? timingRef.current.speed,
    };
    timingRef.current = next;
    setSubOffsetState(next.offset);
    setSubSpeedState(next.speed);
    if (!ownServer) {
      storeSubtitleOffset(itemId, next.offset);
      storeSubtitleSpeed(itemId, next.speed);
      return;
    }
    const streamId = pb.activeSubtitle;
    if (!session || streamId == null) return;
    savedTimings.current.set(`${session.fileId}:${streamId}`, next);
    const sid = session.sessionId;
    if (pendingSave.current) window.clearTimeout(pendingSave.current.timer);
    const run = () => {
      void api.put(`/api/playback/sessions/${encodeURIComponent(sid)}/subtitle-timing`, { streamId, offsetS: next.offset, speed: next.speed, source }).catch(() => undefined);
    };
    pendingSave.current = { timer: window.setTimeout(() => { pendingSave.current = null; run(); }, 700), run };
  };
  // Changing subtitle, or leaving: save what's pending first, then load the new one's timing.
  const timingKey = ownServer && session && pb.activeSubtitle != null ? `${session.fileId}:${pb.activeSubtitle}` : null;
  useEffect(() => {
    if (!timingKey || !session) return;
    const stored = session.subtitleTimings?.[String(pb.activeSubtitle)];
    const t = savedTimings.current.get(timingKey) ?? (stored ? { offset: Math.round(stored.offsetS * 10) / 10, speed: stored.speed } : { offset: 0, speed: 1 });
    timingRef.current = t;
    setSubOffsetState(t.offset);
    setSubSpeedState(t.speed);
    return flushTiming;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the file and subtitle
  }, [timingKey]);
  nativeSubtitlesRef.current = { delayS: subOffset, speed: subSpeed, style: nativeSubtitleStyle(prefs.subtitleStyle) };
  // mpv renders ASS itself (libass), so the in-page renderer is only for the browser.
  const { isStyled } = useStyledSubtitles(videoRef, session, pb.activeSubtitle, prefs.styledSubtitles && !native, pb.refreshSubtitle, subOffset);
  useEffect(() => native?.setSubtitleDelay(subOffset), [native, subOffset]);
  useEffect(() => native?.setSubtitleSpeed?.(subSpeed), [native, subSpeed]);
  // subStyle, not the saved prefs: mpv follows a slider while it is dragged, like the browser does.
  useEffect(() => native?.setSubtitleStyle(nativeSubtitleStyle(subStyle)), [native, subStyle]);
  // Subtitle delay: shift every cue from its original time; new cues arrive as chunks load.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const originals = cueOriginals.current;
    const apply = () => {
      for (const t of Array.from(v.textTracks)) if (t.cues && t.mode !== 'disabled') shiftCues(Array.from(t.cues) as VTTCue[], subOffset, originals, subSpeed);
    };
    apply();
    const timer = setInterval(apply, 1000);
    return () => clearInterval(timer);
  }, [subOffset, subSpeed, session, pb.activeSubtitle]);
  styledRef.current = isStyled;
  useProgressReporter(videoRef, session, search.playlist);

  // ── video state ──
  const [playing, setPlaying] = useState(false);
  // Whole seconds: enough for credits, Up Next, chapters and skip-intro, and it re-renders the
  // player once a second. The scrubber and clocks follow the video themselves (LiveTime).
  const [current, setCurrent] = useState(0);
  const [waiting, setWaiting] = useState(true);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [ended, setEnded] = useState(false);
  const [htmlFullscreen, setFullscreen] = useState(false);
  // In the desktop app the whole window goes full screen (the picture is mpv's window behind it).
  const desktopFs = useDesktopFullScreen();
  const fullscreen = htmlFullscreen || desktopFs?.fullScreen === true;
  const duration = session?.durationS || 0;

  // ── UI state ──
  const [controlsVisible, setControlsVisible] = useState(true);
  const [tracksOpen, setTracksOpen] = useState(false);
  const [quickTracksOpen, setQuickTracksOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  // Watch together: this server's player in the browser (the desktop app's mpv isn't driven).
  const partyAllowed = !native && ownServer;
  const party = useParty(videoRef, search.party, partyAllowed);
  const [partyOpen, setPartyOpen] = useState(false);
  const [streamOpen, setStreamOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [ripple, setRipple] = useState<{ side: 'left' | 'right'; key: number; label: string } | null>(null);
  const [upNextDismissed, setUpNextDismissed] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [airplay, setAirplay] = useState(false);
  // Picture mode (fit / crop bars / fill), per device; the player box and video frame sizes it needs.
  const [pictureMode, setPictureMode] = useState<PictureMode>(readPictureMode);
  const [boxSize, setBoxSize] = useState({ w: 0, h: 0 });
  const [videoSize, setVideoSize] = useState({ w: 0, h: 0 });
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The bottom control bar's height, so subtitles can sit above it while it shows.
  const [barH, setBarH] = useState(0);
  const barObserver = useRef<ResizeObserver | null>(null);
  const bottomBarRef = useCallback((bar: HTMLDivElement | null) => {
    barObserver.current?.disconnect();
    barObserver.current = null;
    if (!bar) return;
    const ro = new ResizeObserver(() => setBarH(bar.offsetHeight));
    ro.observe(bar);
    barObserver.current = ro;
  }, []);
  useEffect(() => () => barObserver.current?.disconnect(), []);

  // ── playlist queue ──
  const queueQ = usePlaylistQueue(search.playlist ?? null);
  const queueItems = useMemo(() => {
    const items = queueQ.data?.items ?? [];
    return search.shuffle ? seededShuffle(items, search.shuffle) : items;
  }, [queueQ.data, search.shuffle]);
  const queueIndex = useMemo(() => {
    if (!queueItems.length) return -1;
    if (search.index != null && queueItems[search.index]?.item.id === itemId) return search.index;
    const found = queueItems.findIndex((q) => q.item.id === itemId);
    return found >= 0 ? found : (search.index ?? -1);
  }, [queueItems, search.index, itemId]);
  const inPlaylist = !!search.playlist && queueIndex >= 0;
  const nextItem: ItemSummary | null = inPlaylist ? (queueItems[queueIndex + 1]?.item ?? null) : (session?.next ?? null);
  const prevItem: ItemSummary | null = inPlaylist ? (queueItems[queueIndex - 1]?.item ?? null) : null;

  useEffect(() => {
    if (!search.playlist || queueIndex < 0) return;
    const entry = queueItems[queueIndex];
    if (entry) void putPlaylistResume(search.playlist, entry.entryId, entry.item.id).catch(() => undefined);
  }, [search.playlist, queueIndex, queueItems]);

  const goTo = useCallback(
    (item: ItemSummary, index?: number) => {
      const next: WatchSearch = search.playlist ? { playlist: search.playlist, index, shuffle: search.shuffle } : {};
      markContinued(item.id);
      if (mini) return miniPlayerStore.set({ itemId: item.id, search: next });
      void navigate({ to: '/watch/$itemId', params: { itemId: String(item.id) }, search: next, replace: true });
    },
    [navigate, search.playlist, search.shuffle, mini],
  );
  const goNext = useCallback(() => {
    if (nextItem) goTo(nextItem, inPlaylist ? queueIndex + 1 : undefined);
  }, [nextItem, goTo, inPlaylist, queueIndex]);
  const goPrev = useCallback(() => {
    if (prevItem) goTo(prevItem, queueIndex - 1);
  }, [prevItem, goTo, queueIndex]);

  const leavePage = useCallback(() => {
    markContinued(null);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    // canGoBack() is true only for entries this app pushed: a deep link (or a fresh
    // PWA launch) straight into /watch must not history.back() out of opex.
    if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/' });
  }, [router, navigate]);
  const close = useCallback(() => {
    miniPlayerStore.set(null);
    if (!mini) leavePage();
  }, [mini, leavePage]);
  // ── mini player ──
  // Not for a friend's server. In the desktop app mpv's window moves into the mini player's
  // box (lib/nativeMiniHole.ts), which needs a desktop build that can do that.
  const canMinimise = hosted && currentScope() === null && (!native || typeof native.setVideoRect === 'function');
  const minimise = useCallback(() => {
    miniPlayerStore.set({ itemId, search });
    leavePage();
  }, [itemId, search, leavePage]);
  const expand = useCallback(() => {
    miniPlayerStore.set((s) => (s?.popped ? { ...s, popped: false } : s));
    void navigate({ to: '/watch/$itemId', params: { itemId: String(itemId) }, search: { playlist: search.playlist, index: search.index, shuffle: search.shuffle } });
  }, [navigate, itemId, search.playlist, search.index, search.shuffle]);
  // ── pop-out player (desktop app) ──
  // The picture moves into a small window on top of other apps, and opex can be browsed (or
  // left) meanwhile. The page keeps playing it as a hidden mini player.
  const canPopOut = hosted && currentScope() === null && typeof native?.popOut === 'function';
  const popOut = useCallback(() => {
    miniPlayerStore.set({ itemId, search, popped: true });
    if (!mini) leavePage();
  }, [itemId, search, mini, leavePage]);
  const popActions = useLatest({ expand, close });
  useEffect(() => {
    if (!poppedOut || !native?.popOut) return;
    const off = native.onPopOut?.((a) => (a === 'close' ? popActions.current.close() : popActions.current.expand()));
    document.documentElement.classList.add('opex-native-popped');
    return () => {
      off?.();
      document.documentElement.classList.remove('opex-native-popped');
      native.popOut?.(null);
    };
  }, [poppedOut, native, popActions]);
  const [miniWidth, setMiniWidth] = useState(readMiniWidth);
  // Where it was dragged to (null: its default corner).
  const [miniPos, setMiniPos] = useState<MiniPos | null>(readMiniPos);
  const [, setViewport] = useState(0);
  useEffect(() => {
    if (!mini) return;
    // Panels belong to the full-size player, and so does a browser's full screen (it fills the
    // screen with the player itself). The app's full screen is the whole window: it stays.
    setTracksOpen(false);
    setQueueOpen(false);
    setStatsOpen(false);
    setStreamOpen(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [mini]);

  // ── video element wiring ──
  const pbRef = useLatest(pb);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const pb = pbRef.current;
    const onTime = () => setCurrent(Math.floor(v.currentTime));
    const onPlay = () => {
      setPlaying(true);
      setEnded(false);
    };
    const onPause = () => setPlaying(false);
    const onWaiting = () => {
      setWaiting(true);
      pbRef.current.onStall();
    };
    const onPlaying = () => setWaiting(false);
    const onCanPlay = () => setWaiting(false);
    const onVolume = () => {
      setMuted(v.muted);
      setVolume(v.volume);
    };
    const onEnded = () => {
      setEnded(true);
      setPlaying(false);
    };
    const onError = () => {
      // hls.js reports its own fatal errors; the element error covers direct play + native HLS.
      if (v.error && !pb.hlsRef.current) pbRef.current.markError(v.error.message || 'This video couldn’t be played.');
    };
    const onSeeking = () => pbRef.current.onSeeking();
    const onAddTrack = () => pbRef.current.applySubtitle(pbRef.current.activeSubtitle);
    const list: [string, EventListener][] = [
      ['timeupdate', onTime],
      ['play', onPlay],
      ['pause', onPause],
      ['waiting', onWaiting],
      ['playing', onPlaying],
      ['canplay', onCanPlay],
      ['volumechange', onVolume],
      ['ended', onEnded],
      ['error', onError],
      ['seeking', onSeeking],
    ];
    for (const [e, fn] of list) v.addEventListener(e, fn);
    v.textTracks.addEventListener?.('addtrack', onAddTrack);
    return () => {
      for (const [e, fn] of list) v.removeEventListener(e, fn);
      v.textTracks.removeEventListener?.('addtrack', onAddTrack);
    };
  }, [pbRef]);

  // "Crop bars": zoom past black bars baked into the video. Cues are kept inside what's visible.
  const crop = pictureMode === 'crop' ? cropTransform(boxSize, videoSize, session?.pictureArea) : null;
  const cueView = useMemo(() => {
    if (!crop || !boxSize.h) return undefined;
    const centre = boxSize.h / 2 - crop.y / crop.scale;
    const half = boxSize.h / (2 * crop.scale);
    return { top: ((centre - half) / boxSize.h) * 100, bottom: ((centre + half) / boxSize.h) * 100 };
  }, [crop?.scale, crop?.y, boxSize.h]); // eslint-disable-line react-hooks/exhaustive-deps
  const cyclePicture = useCallback(() => {
    const next = PICTURE_MODES[(PICTURE_MODES.indexOf(pictureMode) + 1) % PICTURE_MODES.length]!;
    setPictureMode(next);
    storePictureMode(next);
    setNotice(pictureModeLabel(next, videoSize, session?.pictureArea));
  }, [pictureMode, videoSize, session?.pictureArea]);

  // Subtitle size follows the rendered video height; "raised" lifts cues above the controls.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    // A cue on screen keeps the box it was first laid out in: after the picture changes size
    // (the mini player grown or shrunk, full size again) the line wrapped to the old width, so
    // a short line could take three. Redraw what's showing once the size settles.
    let relayout: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      setBoxSize({ w: v.clientWidth, h: v.clientHeight });
      clearTimeout(relayout);
      relayout = setTimeout(() => {
        for (const t of Array.from(v.textTracks)) {
          if (t.mode !== 'showing' || !t.activeCues?.length) continue;
          t.mode = 'hidden';
          t.mode = 'showing';
        }
      }, 150);
    });
    ro.observe(v);
    const onMeta = () => setVideoSize({ w: v.videoWidth, h: v.videoHeight });
    v.addEventListener('loadedmetadata', onMeta);
    v.addEventListener('resize', onMeta);
    return () => {
      ro.disconnect();
      clearTimeout(relayout);
      v.removeEventListener('loadedmetadata', onMeta);
      v.removeEventListener('resize', onMeta);
    };
  }, []);
  // While the controls show, bottom subtitles are lifted clear of the control bar. Not while
  // the subtitle panel is open or a slider is being dragged: the height being set must show.
  const chromeUp = controlsVisible || !playing || pb.status !== 'ready';
  const styling = tracksOpen || stylePreview != null;
  const barLift = chromeUp && !styling && boxSize.h > 0 && subStyle.position !== 'top' ? Math.ceil(((mini ? 0 : barH) / boxSize.h) * 100) - 3 : 0;
  const shiftCaptions = useMemo(canShiftCaptions, []);
  const placeStyle = !shiftCaptions && barLift > cueLift(subStyle) ? { ...subStyle, lift: barLift } : subStyle;
  const captionShiftPx = shiftCaptions && barLift > cueLift(subStyle) ? ((barLift - cueLift(subStyle)) / 100) * boxSize.h : 0;
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const place = cuePlacement(placeStyle, cueView);
    /** Pad and place cues; true if any changed. */
    const placeCues = (cues: TextTrackCueList | null | undefined) => {
      let changed = false;
      for (const cue of Array.from(cues ?? [])) {
        const c = cue as VTTCue;
        const text = typeof c.text === 'string' ? padCueText(c.text) : c.text;
        if (text !== c.text) {
          c.text = text;
          changed = true;
        }
        if (c.snapToLines === place.snapToLines && c.lineAlign === place.lineAlign && c.line === place.line) continue;
        c.snapToLines = place.snapToLines;
        c.lineAlign = place.lineAlign;
        c.line = place.line;
        changed = true;
      }
      return changed;
    };
    // Move the line already on screen too, not just the next one. Browsers lay a showing cue
    // out once, so a cue that moved is redrawn by flipping its track off and on.
    const apply = () => {
      for (const t of Array.from(v.textTracks)) {
        if (t.mode !== 'showing') continue;
        const onScreenMoved = placeCues(t.activeCues);
        placeCues(t.cues);
        if (onScreenMoved) {
          t.mode = 'hidden';
          t.mode = 'showing';
        }
      }
    };
    // Cues arrive after this runs: the subtitle file loads after playback starts, HLS adds
    // them chunk by chunk, and a track can be added late. Each is placed as it appears (and
    // the 1 s sweep catches anything an event missed), so the height applies from the first
    // line rather than only after the setting is touched.
    const watched = new Set<TextTrack>();
    const watch = () => {
      for (const t of Array.from(v.textTracks)) {
        if (watched.has(t)) continue;
        watched.add(t);
        t.addEventListener('cuechange', apply);
      }
      apply();
    };
    watch();
    v.textTracks.addEventListener('addtrack', watch);
    v.textTracks.addEventListener('change', apply);
    const trackEls = Array.from(v.querySelectorAll('track'));
    for (const el of trackEls) el.addEventListener('load', apply);
    const timer = setInterval(apply, 1000);
    return () => {
      clearInterval(timer);
      for (const t of watched) t.removeEventListener('cuechange', apply);
      v.textTracks.removeEventListener('addtrack', watch);
      v.textTracks.removeEventListener('change', apply);
      for (const el of trackEls) el.removeEventListener('load', apply);
    };
  }, [placeStyle.position, placeStyle.lift, session, pb.activeSubtitle, cueView]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fullscreen state.
  useEffect(() => {
    const on = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  // AirPlay / Remote Playback availability.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if ('WebKitPlaybackTargetAvailabilityEvent' in window) {
      const on = (e: Event) => setAirplay((e as Event & { availability?: string }).availability === 'available');
      v.addEventListener('webkitplaybacktargetavailabilitychanged', on);
      return () => v.removeEventListener('webkitplaybacktargetavailabilitychanged', on);
    }
    if (v.remote) {
      let id: number | undefined;
      v.remote
        .watchAvailability((a) => setAirplay(a))
        .then((x) => (id = x))
        .catch(() => undefined);
      return () => {
        void v.remote?.cancelWatchAvailability(id).catch(() => undefined);
      };
    }
  }, []);

  // ── controls auto-hide ──
  const anyPanel = tracksOpen || quickTracksOpen || queueOpen || streamOpen || menuOpen || scrubbing || partyOpen;
  const poke = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setControlsVisible(false), 3000);
  }, []);
  useEffect(() => {
    if (!playing || anyPanel) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      setControlsVisible(true);
    } else poke();
  }, [playing, anyPanel, poke]);
  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  // ── actions ──
  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) void v.play().catch(() => undefined);
    else v.pause();
  }, []);
  const seekTo = useCallback(
    (t: number) => {
      const v = videoRef.current;
      if (!v) return;
      v.currentTime = Math.max(0, Math.min(t, (duration || v.duration || 0) - 0.5));
      setCurrent(Math.floor(v.currentTime));
    },
    [duration],
  );
  const seekBy = useCallback((d: number) => seekTo((videoRef.current?.currentTime ?? 0) + d), [seekTo]);
  const skip = useCallback(
    (dir: 1 | -1) => {
      const amount = dir > 0 ? prefs.skipForwardS : prefs.skipBackS;
      seekBy(dir * amount);
      setRipple({ side: dir > 0 ? 'right' : 'left', key: Date.now(), label: `${dir > 0 ? '+' : '−'}${amount}s` });
    },
    [prefs.skipForwardS, prefs.skipBackS, seekBy],
  );
  // Home Screen app on an iPhone: opex already fills the screen, and iOS's own player adds a
  // Dynamic Island activity over the film, so there's no full-screen button there.
  const showFullscreen = useMemo(() => !fullscreenIsRedundant(), []);
  const toggleFullscreen = useCallback(() => {
    const v = videoRef.current;
    const root = rootRef.current;
    if (desktopFs) return desktopFs.toggle();
    if (!showFullscreen) return;
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => undefined);
    if (root?.requestFullscreen) return void root.requestFullscreen().catch(() => v?.webkitEnterFullscreen?.());
    v?.webkitEnterFullscreen?.(); // iPhone: native player (subtitles come from the HLS manifest)
  }, [desktopFs, showFullscreen]);
  // Home Screen app on an iPhone: the full-screen button is gone, but iOS's own player is
  // still offered as a choice (Apple's controls, AirPlay, plain subtitles from the manifest).
  const [nativePlayer, setNativePlayer] = useState(false);
  const showNativePlayer = !showFullscreen && !desktopFs;
  const openNativePlayer = useCallback(() => videoRef.current?.webkitEnterFullscreen?.(), []);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !showNativePlayer) return;
    const begin = () => setNativePlayer(true);
    const end = () => setNativePlayer(false);
    v.addEventListener('webkitbeginfullscreen', begin);
    v.addEventListener('webkitendfullscreen', end);
    return () => {
      v.removeEventListener('webkitbeginfullscreen', begin);
      v.removeEventListener('webkitendfullscreen', end);
    };
  }, [showNativePlayer, session]);
  const togglePip = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (document.pictureInPictureElement) return void document.exitPictureInPicture().catch(() => undefined);
    if (document.pictureInPictureEnabled && v.requestPictureInPicture) return void v.requestPictureInPicture().catch(() => undefined);
    if (v.webkitSupportsPresentationMode?.('picture-in-picture')) v.webkitSetPresentationMode?.('picture-in-picture');
  }, []);
  const showAirplay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.webkitShowPlaybackTargetPicker) v.webkitShowPlaybackTargetPicker();
    else void v.remote?.prompt().catch(() => undefined);
  }, []);
  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (v) v.muted = !v.muted;
  }, []);
  const lastSub = useRef<number | null>(null);
  const toggleSubtitles = useCallback(() => {
    if (!session) return;
    if (pb.activeSubtitle != null) {
      lastSub.current = pb.activeSubtitle;
      pb.setSubtitle(null);
    } else {
      const pick = lastSub.current ?? session.subtitleTracks.find((t) => !t.isForced && !t.imageBased)?.streamId ?? session.subtitleTracks[0]?.streamId ?? null;
      if (pick != null) pb.setSubtitle(pick);
    }
  }, [session, pb]);

  // ── keyboard (desktop) ──
  const keyHandler = useLatest((e: KeyboardEvent) => {
    if (mini) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey || e.altKey) return;
    // A sheet or menu already used this key: Radix preventDefaults the Escape that
    // dismisses it, and its state update lands before this bubble-phase listener.
    if (e.defaultPrevented) return;
    if (tracksOpen || queueOpen || streamOpen) return; // dialogs own the keyboard
    const v = videoRef.current;
    const k = e.key;
    let handled = true;
    if (k === ' ' || k === 'k' || k === 'K') {
      if (k === ' ' && (e.target as HTMLElement)?.tagName === 'BUTTON') return;
      togglePlay();
    } else if (k === 'ArrowLeft') seekBy(-10);
    else if (k === 'ArrowRight') seekBy(10);
    else if (k === 'j' || k === 'J') skip(-1);
    else if (k === 'l' || k === 'L') skip(1);
    else if (k === 'f' || k === 'F') toggleFullscreen();
    else if (k === 'z' || k === 'Z') cyclePicture();
    else if (k === 'm' || k === 'M') toggleMute();
    else if (k === 'c' || k === 'C') toggleSubtitles();
    else if (k === 'i' || k === 'I') setStatsOpen((s) => !s);
    else if (k === 'ArrowUp' && v) v.volume = Math.min(1, v.volume + 0.1);
    else if (k === 'ArrowDown' && v) v.volume = Math.max(0, v.volume - 0.1);
    else if (k === 'Escape') {
      if (statsOpen) setStatsOpen(false);
      else if (desktopFs?.fullScreen) desktopFs.leave();
      else if (!document.fullscreenElement) close();
      else handled = false;
    } else if (k === 'N' && e.shiftKey) goNext();
    else if ((k === 'x' || k === 'X') && canMinimise) minimise();
    else handled = false;
    if (handled) {
      e.preventDefault();
      poke();
    }
  });
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [keyHandler]);

  // ── Media Session ──
  useEffect(() => {
    if (!session) return;
    return setMediaSession(session.item, {
      play: () => void videoRef.current?.play(),
      pause: () => videoRef.current?.pause(),
      seekBy,
      seekTo,
      previous: prevItem ? goPrev : null,
      next: nextItem ? goNext : null,
      skipBackS: prefs.skipBackS,
      skipForwardS: prefs.skipForwardS,
    });
  }, [session, seekBy, seekTo, prevItem, nextItem, goPrev, goNext, prefs.skipBackS, prefs.skipForwardS]);
  useEffect(() => {
    if (!session) return;
    const t = setInterval(() => {
      const v = videoRef.current;
      if (v) setPositionState(duration, v.currentTime, v.playbackRate);
    }, 5000);
    return () => clearInterval(t);
  }, [session, duration]);
  useEffect(() => {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }, [playing]);
  // Desktop app: hardware media keys (and the tray) arrive through the bridge.
  const mediaKey = useLatest((k: 'playpause' | 'next' | 'previous' | 'stop') => {
    if (k === 'playpause') togglePlay();
    else if (k === 'next') goNext();
    else if (k === 'previous') {
      if (prevItem && current < 5) goPrev();
      else seekTo(0);
    } else close();
  });
  useEffect(() => native?.onMediaKey((k) => mediaKey.current(k)), [native, mediaKey]);

  // ── Intro ──
  // "Skip automatically": only when playing on from the episode before, so a sitting starts with
  // the intro. A button brings it back for a few seconds.
  const [introSkipped, setIntroSkipped] = useState<{ itemId: number; to: number } | null>(null);
  const autoSkipped = useRef<number | null>(null);
  useEffect(() => {
    const intro = session?.intro;
    if (!intro || prefs.skipIntro !== 'auto' || autoSkipped.current === itemId || !wasContinued(itemId)) return;
    if (!showSkipIntro(intro, current)) return;
    autoSkipped.current = itemId;
    setIntroSkipped({ itemId, to: intro.start });
    seekTo(intro.end);
  }, [session?.intro, prefs.skipIntro, itemId, current, seekTo]);
  useEffect(() => {
    if (!introSkipped) return;
    const t = setTimeout(() => setIntroSkipped(null), 8000);
    return () => clearTimeout(t);
  }, [introSkipped]);

  // ── Up Next ──
  // With scenes in the credits (Marvel-style), Up Next waits until the last one has played.
  const upNextAt = session ? upNextStart(session.credits, session.creditsStartS, duration) : Infinity;
  const skipCredits = session ? creditsSkip(session.credits, current, duration) : null;
  const showUpNext = !!nextItem && !upNextDismissed && duration > 60 && (current >= upNextAt || ended);
  // Episodes and playlists play on; the next film in a collection is only offered.
  const autoplay = prefs.autoplayNext && (inPlaylist || nextItem?.kind === 'episode');
  useEffect(() => {
    if (!showUpNext || !autoplay) {
      setCountdown(null);
      return;
    }
    setCountdown(10);
    const t = setInterval(() => setCountdown((c) => (c == null ? null : Math.max(0, c - 1))), 1000);
    return () => clearInterval(t);
  }, [showUpNext, autoplay]);
  useEffect(() => {
    if (countdown === 0) goNext();
  }, [countdown, goNext]);
  useEffect(() => {
    if (ended && nextItem && autoplay && !upNextDismissed) goNext();
  }, [ended, nextItem, autoplay, upNextDismissed, goNext]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // ── gestures ──
  const tapRef = useRef<{ t: number; x: number; timer: ReturnType<typeof setTimeout> | null }>({ t: 0, x: 0, timer: null });
  const downRef = useRef<{ x: number; y: number; type: string } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    downRef.current = { x: e.clientX, y: e.clientY, type: e.pointerType };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const down = downRef.current;
    downRef.current = null;
    if (!down) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    if (down.type !== 'mouse' && dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.5) return canMinimise ? minimise() : close(); // swipe down
    if (Math.abs(dx) > 12 || Math.abs(dy) > 12) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const rel = (e.clientX - rect.left) / rect.width;
    if (down.type === 'mouse') {
      // Desktop: click = play/pause, double-click = fullscreen.
      const now = Date.now();
      if (now - tapRef.current.t < 280) {
        if (tapRef.current.timer) clearTimeout(tapRef.current.timer);
        tapRef.current.t = 0;
        toggleFullscreen();
        return;
      }
      tapRef.current.t = now;
      tapRef.current.timer = setTimeout(() => {
        togglePlay();
        poke();
      }, 220);
      return;
    }
    const now = Date.now();
    const last = tapRef.current;
    if (now - last.t < 300 && Math.abs(e.clientX - last.x) < 60) {
      if (last.timer) clearTimeout(last.timer);
      last.t = 0;
      if (rel < 0.4) skip(-1);
      else if (rel > 0.6) skip(1);
      else togglePlay();
      return;
    }
    last.t = now;
    last.x = e.clientX;
    last.timer = setTimeout(() => {
      setControlsVisible((v) => {
        if (!v) poke();
        return !v;
      });
    }, 260);
  };
  useEffect(() => () => {
    if (tapRef.current.timer) clearTimeout(tapRef.current.timer);
  }, []);

  // ── render ──
  const item = session?.item;
  const titleTop = item ? (item.kind === 'episode' ? item.showTitle : item.title) : '';
  const titleSub = item?.kind === 'episode' ? [episodeCode(item.seasonNumber, item.episodeNumber, item.episodeEnd), item.title].filter(Boolean).join(' · ') : item?.year ? String(item.year) : '';
  useDocumentTitle(mini ? null : titleTop ? (titleSub && item?.kind === 'episode' ? `${titleTop} · ${titleSub}` : titleTop) : 'Player');
  // Stream window: a clean copy of this player in its own window (for Discord).
  const streamSettings = useStreamSettings();
  const streamWindow = useStreamWindowState();
  // HDR reaches the browser unless the server tone-maps it (a transcode can keep HDR).
  const deliveredHdr = !!session?.decision.video && !session.decision.video.toneMap && (session.decision.video.hdr || (!!session.item.hdr && session.item.hdr.toLowerCase() !== 'sdr'));
  useStreamFeed(videoRef, session && prefs.streamWindow ? { pictureArea: session.pictureArea, subtitleStyle: subStyle, title: titleTop ?? '', hdr: deliveredHdr } : null);
  useStreamSound(videoRef, streamSettings.sound, streamWindow.open);
  const qualityLabel = session
    ? pb.choice.quality === 'auto'
      ? `Auto · ${session.resolvedQuality === 'original' ? 'Original' : `${session.resolvedQuality} Mbps`}`
      : (QUALITY_OPTIONS.find((q) => q.id === pb.choice.quality)?.label ?? '')
    : '';
  const currentChapter = session?.chapters.find((c) => current >= c.start && current < c.end);
  // Auto sync: the server listens to the speech around here and returns the delay that fits.
  const [syncing, setSyncing] = useState(false);
  const syncTrack = session?.subtitleTracks.find((t) => t.streamId === pb.activeSubtitle);
  const autoSync = session && syncTrack && !syncTrack.imageBased
    ? {
        busy: syncing,
        run: () => {
          setSyncing(true);
          api
            .post<SubtitleSyncResult>(`/api/playback/sessions/${encodeURIComponent(session.sessionId)}/subtitle-sync`, { streamId: syncTrack.streamId, positionS: current })
            .then((r) => {
              if (r.matched) {
                const speed = r.speed ?? 1;
                applyTiming({ offset: r.offsetS, speed }, 'auto');
                const s = Math.abs(Math.round(r.offsetS * 10) / 10);
                setNotice(
                  speed !== 1
                    ? 'Subtitles synced: they were timed for a different frame rate, so their speed is corrected too.'
                    : s === 0
                      ? 'Subtitles are in sync with the speech.'
                      : `Subtitles synced: ${s.toFixed(1)} s ${r.offsetS > 0 ? 'later' : 'earlier'}.`,
                );
              } else {
                setNotice(
                  r.reason === 'no_cues'
                    ? 'No subtitles around this point to sync.'
                    : 'Couldn’t find a clear match with the speech here. Try again during a scene with dialogue.',
                );
              }
            })
            .catch((err: unknown) => setNotice(`Auto sync didn’t work: ${errorMessage(err)}`))
            .finally(() => setSyncing(false));
        },
      }
    : null;
  // Find subtitles online (admins, on their own server). Once one is saved next to the file,
  // the session reopens where it is so the new track is listed, and it's switched on.
  const me = useMe();
  const addedSub = useRef<{ language: string; known: Set<number>; sessionId: string } | null>(null);
  const findOnline =
    session && me.data?.isAdmin && currentScope() === null
      ? {
          itemId,
          onAdded: (language: string) => {
            addedSub.current = { language, known: new Set(session.subtitleTracks.map((t) => t.streamId)), sessionId: session.sessionId };
            pb.retry();
          },
        }
      : null;
  const pickSubtitle = pb.setSubtitle;
  useEffect(() => {
    const want = addedSub.current;
    if (!want || !session || session.sessionId === want.sessionId) return;
    addedSub.current = null;
    const fresh = session.subtitleTracks.filter((t) => !want.known.has(t.streamId));
    const pick = fresh.find((t) => t.language && normalizeLang(t.language) === normalizeLang(want.language)) ?? fresh[0];
    if (pick) pickSubtitle(pick.streamId);
  }, [session, pickSubtitle]);
  // Zoomed cues are drawn inside the scaled element: shrink them back to the chosen size.
  // Subtitle size follows the picture's height (all the way down in the mini player).
  const cueSize = boxSize.h ? Math.max(mini ? 8 : 14, Math.round(boxSize.h * 0.045)) : 20;
  const cueStyles = [
    cueCss('#opex-video', (cueSize * cueScale(subStyle)) / (crop?.scale ?? 1), subStyle),
    shiftCaptions ? captionShiftCss('#opex-video', captionShiftPx / (crop?.scale ?? 1)) : '',
  ].join('\n');
  const showChrome = controlsVisible || !playing || pb.status !== 'ready';
  const ctl = 'grid size-11 place-items-center rounded-pill text-white hover:bg-white/15 transition-colors [&_svg]:size-[1.35rem]';
  useNativeMiniHole(rootEl, native, mini && !poppedOut);
  useEffect(() => {
    if (poppedOut) native?.popOut?.({ title: [titleTop, titleSub].filter(Boolean).join(' · '), playing });
  }, [poppedOut, native, titleTop, titleSub, playing]);
  // The mini window: its width, and its corner once dragged (kept on screen as the window resizes).
  const miniW = clampMiniWidth(miniWidth);
  const miniAt = mini && miniPos ? clampMiniPos(miniPos, miniW, (miniW * 9) / 16) : null;
  const miniStyle = miniAt ? { width: miniW, left: miniAt.x, top: miniAt.y, right: 'auto', bottom: 'auto' } : { width: miniW };

  return (
    <div
      ref={(el) => {
        rootRef.current = el;
        setRootEl(el);
      }}
      data-mini={mini || undefined}
      className={cn(
        'opex-player-root bg-black text-white select-none',
        mini
          ? 'fixed right-3 bottom-[calc(5.5rem+var(--safe-bottom))] z-[45] aspect-video overflow-hidden rounded-xl shadow-pop ring-1 ring-white/15 lg:right-6 lg:bottom-6'
          : 'fixed inset-0 z-[55]',
        !showChrome && 'cursor-none',
        poppedOut && 'hidden',
      )}
      style={mini ? miniStyle : undefined}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse') poke();
      }}
      onPointerDown={mini ? () => poke() : undefined}
    >
      <style>{cueStyles}</style>
      <h1 className="sr-only">{item ? `Playing ${titleTop}${titleSub ? `, ${titleSub}` : ''}` : 'Player'}</h1>
      <video
        id="opex-video"
        ref={videoRef}
        data-testid="video-player"
        className={cn('absolute inset-0 size-full bg-black transition-transform duration-[var(--dur-base)]', pictureMode === 'fill' ? 'object-cover' : 'object-contain')}
        style={crop ? { transform: `translate(${crop.x}px, ${crop.y}px) scale(${crop.scale})` } : undefined}
        playsInline
        preload="auto"
        x-webkit-airplay="allow"
        aria-label={titleTop ?? 'Video'}
      >
        {session?.streamType === 'direct' && !native
          ? session.subtitles
              .filter((s) => s.vttUrl)
              .map((s) => <track key={s.streamId} kind="subtitles" src={s.vttUrl!} label={s.label} srcLang={s.language} default={s.streamId === pb.activeSubtitle} />)
          : null}
      </video>

      {mini ? (
        <MiniPlayerControls
          title={titleTop ?? ''}
          playing={playing}
          shown={showChrome}
          current={current}
          duration={duration}
          error={pb.status === 'error'}
          getRect={() => rootRef.current?.getBoundingClientRect() ?? null}
          onTogglePlay={togglePlay}
          onPopOut={canPopOut ? popOut : undefined}
          onExpand={expand}
          onClose={close}
          onMove={(p) => setMiniPos(p)}
          onResize={setMiniWidth}
          onGestureEnd={() => {
            const r = rootRef.current?.getBoundingClientRect();
            if (!r) return;
            storeMiniWidth(r.width);
            storeMiniPos({ x: r.left, y: r.top });
          }}
        />
      ) : (
        /* gesture layer */
        <div className="absolute inset-0" onPointerDown={onPointerDown} onPointerUp={onPointerUp} aria-hidden />
      )}

      {ripple ? (
        <div
          key={ripple.key}
          className={cn('pointer-events-none absolute inset-y-0 flex w-2/5 items-center justify-center', ripple.side === 'left' ? 'left-0 rounded-r-[50%]' : 'right-0 rounded-l-[50%]')}
          style={{ animation: 'opex-ripple 600ms var(--ease-out) forwards', background: 'radial-gradient(circle, rgba(255,255,255,0.18), transparent 70%)' }}
          onAnimationEnd={() => setRipple(null)}
        >
          <span className="flex flex-col items-center gap-1 text-sm font-semibold">
            {ripple.side === 'left' ? <RotateCcw className="size-7" /> : <RotateCw className="size-7" />}
            {ripple.label}
          </span>
          <style>{'@keyframes opex-ripple{0%{opacity:0}20%{opacity:1}100%{opacity:0}}'}</style>
        </div>
      ) : null}

      {(waiting || pb.status === 'loading') && pb.status !== 'error' ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center" role="status" aria-label="Loading">
          <Spinner className={cn('text-white/90', mini ? 'size-8' : 'size-12')} />
        </div>
      ) : null}

      {mini ? null : (
      <>
      {pb.status === 'error' ? (
        <div className="absolute inset-0 z-20 grid place-items-center bg-black/70 p-6" role="alert">
          <div className="max-w-sm text-center">
            <p className="text-lg font-semibold">This video didn’t play</p>
            <p className="mt-1 text-sm text-white/70">{pb.error}</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={pb.retry} icon={<RotateCw className="size-4" />}>
                Retry
              </Button>
              <Button variant="glass" onClick={() => pb.lowerQuality()} icon={<Gauge className="size-4" />}>
                Try a lower quality
              </Button>
              <Button variant="ghost" onClick={close} className="text-white/80">
                Close
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* controls overlay */}
      <div
        data-testid="player-controls"
        className={cn(
          'pointer-events-none absolute inset-0 flex flex-col justify-between transition-opacity duration-[var(--dur-base)]',
          showChrome ? 'opacity-100' : 'opacity-0',
        )}
        aria-hidden={!showChrome}
      >
        <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,0.65),transparent_22%,transparent_62%,rgba(0,0,0,0.8))]" />
        {/* top bar */}
        <div className={cn('opex-titlebar relative flex items-start gap-2 px-[max(0.75rem,var(--safe-left))] pt-[max(0.75rem,var(--safe-top))] pr-[max(0.75rem,var(--safe-right))]', showChrome && 'pointer-events-auto')}>
          <button type="button" className={ctl} onClick={close} aria-label="Close player" title="Back (Esc)">
            <ArrowLeft />
          </button>
          <div className="min-w-0 flex-1 pt-1.5">
            <p className="truncate text-base font-semibold">{titleTop}</p>
            {titleSub ? <p className="truncate text-sm text-white/75">{titleSub}</p> : null}
          </div>
          {/* Moves down out of the way of the desktop app's window buttons while they show.
              Phones and tablets: no mini player or add-to-playlist buttons, to keep the bar clear. */}
          <div data-caption-dodge className="flex items-start gap-2">
          {canMinimise ? (
            <button type="button" data-testid="player-minimise" className={cn(ctl, '[@media(pointer:coarse)]:hidden')} onClick={minimise} aria-label="Mini player" title="Mini player: keep watching while you browse (X)">
              <Minimize2 />
            </button>
          ) : null}
          {inPlaylist ? (
            <button type="button" className={ctl} onClick={() => setQueueOpen(true)} aria-label="Playlist queue" title="Playlist queue">
              <ListVideo />
            </button>
          ) : null}
          {item && currentScope() === null ? (
            <button type="button" className={cn(ctl, '[@media(pointer:coarse)]:hidden')} onClick={() => openAddToPlaylist({ itemIds: [item.id], label: item.title, kind: item.kind })} aria-label="Add to playlist" title="Add to playlist">
              <ListPlus />
            </button>
          ) : null}
          {partyAllowed && item ? (
            <button
              type="button"
              data-testid="player-party"
              className={cn(ctl, 'relative', party.state && 'bg-white/20')}
              onClick={() => setPartyOpen(true)}
              aria-label={party.state ? `Watch together: ${party.state.members.length} watching` : 'Watch together'}
              title="Watch together"
            >
              <Users />
              {party.state ? <span className="absolute -top-0.5 -right-0.5 grid size-4 place-items-center rounded-full bg-accent text-[10px] font-semibold text-white">{party.state.members.length}</span> : null}
            </button>
          ) : null}
          <button type="button" data-testid="player-stats-toggle" className={cn(ctl, statsOpen && 'bg-white/20')} onClick={() => setStatsOpen((s) => !s)} aria-label="Stats for nerds" title="Stats for nerds (I)" aria-pressed={statsOpen}>
            <Info />
          </button>
          </div>
        </div>

        {/* center transport */}
        <div className={cn('relative flex items-center justify-center gap-8 sm:gap-14', showChrome && pb.status === 'ready' ? 'pointer-events-auto' : 'invisible')}>
          <button type="button" className="grid size-14 place-items-center rounded-pill hover:bg-white/15" onClick={() => skip(-1)} aria-label={`Back ${prefs.skipBackS} seconds`}>
            <span className="relative grid place-items-center">
              <RotateCcw className="size-8" />
              <span className="absolute text-[10px] font-bold">{prefs.skipBackS}</span>
            </span>
          </button>
          <button
            type="button"
            data-testid="player-play-pause"
            className="grid size-[4.5rem] place-items-center rounded-pill bg-white/15 backdrop-blur hover:bg-white/25"
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
          >
            {playing ? <Pause className="size-9 fill-white" /> : <Play className="size-9 translate-x-0.5 fill-white" />}
          </button>
          <button type="button" className="grid size-14 place-items-center rounded-pill hover:bg-white/15" onClick={() => skip(1)} aria-label={`Forward ${prefs.skipForwardS} seconds`}>
            <span className="relative grid place-items-center">
              <RotateCw className="size-8" />
              <span className="absolute text-[10px] font-bold">{prefs.skipForwardS}</span>
            </span>
          </button>
        </div>

        {/* bottom bar */}
        <div ref={bottomBarRef} className={cn('relative px-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))] pb-[max(0.75rem,var(--safe-bottom))]', showChrome && 'pointer-events-auto')}>
          {currentChapter?.title ? <p className="mb-1 truncate text-xs text-white/70">{currentChapter.title}</p> : null}
          <LiveScrubber
            videoRef={videoRef}
            duration={duration}
            chapters={session?.chapters ?? []}
            trickplay={session?.trickplay ?? null}
            onSeek={seekTo}
            onScrubbing={setScrubbing}
            skipBackS={prefs.skipBackS}
            skipForwardS={prefs.skipForwardS}
          />
          <div className="mt-1 flex items-center gap-1">
            <button type="button" className={cn(ctl, '[@media(pointer:coarse)]:hidden')} onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (K)' : 'Play (K)'}>
              {playing ? <Pause className="fill-white" /> : <Play className="fill-white" />}
            </button>
            <span className="tabular min-w-[4.5rem] text-xs text-white/85">
              <LiveClock videoRef={videoRef} duration={duration} />
              <span className="text-white/55 [@media(pointer:coarse)]:hidden"> / {formatClock(duration)}</span>
            </span>
            <div className="flex-1" />
            {session ? (
              <>
                <TracksPopover
                  open={quickTracksOpen}
                  onOpenChange={setQuickTracksOpen}
                  session={session}
                  activeSubtitle={pb.activeSubtitle}
                  onAudio={(id) => {
                    setQuickTracksOpen(false);
                    if (id !== session.selectedAudioId) pb.setAudio(id);
                  }}
                  onSubtitle={(id) => {
                    pb.setSubtitle(id);
                    if (seriesShowId && seriesSubs.data) setSeries.mutate(seriesPrefFromPick(session.subtitleTracks.find((t) => t.streamId === id) ?? null));
                  }}
                  autoSync={autoSync}
                  onMore={() => {
                    setQuickTracksOpen(false);
                    setTracksOpen(true);
                  }}
                  container={rootEl}
                >
                  <button type="button" data-testid="player-tracks" className={ctl} aria-label="Audio and subtitles" title="Audio and subtitles (C toggles subtitles)">
                    <Captions />
                  </button>
                </TracksPopover>
                <DropdownMenu onOpenChange={setMenuOpen}>
                  <DropdownTrigger asChild>
                    <button type="button" data-testid="player-quality" className={cn(ctl, 'w-auto gap-1.5 px-3 text-xs font-semibold')} aria-label={`Quality: ${qualityLabel}`} title="Quality">
                      {/* Phones: just the icon. Wider: just the label (the button stacks its children). */}
                      <Gauge className="sm:hidden" />
                      <span className="max-sm:hidden">{qualityLabel}</span>
                    </button>
                  </DropdownTrigger>
                  <DropdownContent container={rootEl} side="top">
                    <DropdownLabel>Quality</DropdownLabel>
                    <DropdownRadioGroup value={pb.choice.quality} onValueChange={(v) => pb.setQuality(v as QualityId)}>
                      {QUALITY_OPTIONS.map((q) => (
                        <DropdownRadioItem key={q.id} value={q.id}>
                          {q.id === 'auto' && pb.choice.quality === 'auto' ? qualityLabel : q.label}
                        </DropdownRadioItem>
                      ))}
                    </DropdownRadioGroup>
                  </DropdownContent>
                </DropdownMenu>
                {session.chapters.length > 1 ? (
                  <DropdownMenu onOpenChange={setMenuOpen}>
                    <DropdownTrigger asChild>
                      <button type="button" className={ctl} aria-label="Chapters" title="Chapters">
                        <ListOrdered />
                      </button>
                    </DropdownTrigger>
                    <DropdownContent container={rootEl} side="top" className="max-h-[60vh] overflow-y-auto">
                      <DropdownLabel>Chapters</DropdownLabel>
                      <DropdownRadioGroup value={currentChapter ? String(currentChapter.start) : ''} onValueChange={(v) => seekTo(Number(v))}>
                        {session.chapters.map((c, i) => (
                          <DropdownRadioItem key={c.start} value={String(c.start)}>
                            <span className="tabular mr-2 text-fg-2">{formatClock(c.start)}</span>
                            {c.title ?? `Chapter ${i + 1}`}
                          </DropdownRadioItem>
                        ))}
                      </DropdownRadioGroup>
                    </DropdownContent>
                  </DropdownMenu>
                ) : null}
              </>
            ) : null}
            {nextItem ? (
              <button type="button" className={ctl} onClick={goNext} aria-label={nextItem ? `Next: ${nextItem.title}` : 'Next'} title={`Next: ${nextItem.title} (Shift+N)`}>
                <SkipForward />
              </button>
            ) : null}
            {/* Mouse and trackpad only, at any window width: phones and tablets use their own volume. */}
            <div className="group/vol flex items-center [@media(pointer:coarse)]:hidden">
              <button type="button" className={ctl} onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} title={muted ? 'Unmute (M)' : 'Mute (M)'}>
                {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const v = videoRef.current;
                  if (v) {
                    v.volume = Number(e.target.value);
                    v.muted = v.volume === 0;
                  }
                }}
                aria-label="Volume"
                className="w-20 accent-[var(--accent)]"
              />
            </div>
            {airplay ? (
              <button type="button" className={ctl} onClick={showAirplay} aria-label="AirPlay and casting" title="AirPlay and casting">
                <Airplay />
              </button>
            ) : null}
            {native ? null : (
              <>
              <button
                type="button"
                data-testid="picture-mode"
                className={cn(ctl, pictureMode !== 'fit' && 'text-accent-text')}
                onClick={cyclePicture}
                aria-label={`Picture: ${pictureModeLabel(pictureMode, videoSize, session?.pictureArea)} (Z to change)`}
                title="Picture: fit / crop black bars (21:9) / fill — Z"
              >
                <Crop />
              </button>
              {prefs.streamWindow ? (
                <button
                  type="button"
                  data-testid="stream-window"
                  className={cn(ctl, '[@media(pointer:coarse)]:hidden', streamWindow.open && 'text-accent-text')}
                  onClick={() => setStreamOpen(true)}
                  aria-label={streamWindow.open ? 'Stream window (open)' : 'Stream window'}
                  title="Stream window (experimental): a clean copy for Discord"
                >
                  <ScreenShare />
                </button>
              ) : null}
              <button type="button" className={ctl} onClick={togglePip} aria-label="Picture in picture" title="Picture in picture">
                <PictureInPicture2 />
              </button>
              </>
            )}
            {canPopOut ? (
              <button type="button" data-testid="pop-out" className={ctl} onClick={popOut} aria-label="Pop out the player" title="Pop out: a small player on top of other windows">
                <PictureInPicture2 />
              </button>
            ) : null}
            {showNativePlayer ? (
              <button
                type="button"
                data-testid="player-native"
                className={ctl}
                onClick={openNativePlayer}
                aria-label="Open in the iPhone player"
                aria-pressed={nativePlayer}
                title="iPhone player: Apple's controls, with plain subtitles"
              >
                <Maximize />
              </button>
            ) : null}
            {showFullscreen ? (
              <button type="button" className={ctl} onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit full screen' : 'Full screen'} title={fullscreen ? 'Exit full screen (F)' : 'Full screen (F)'}>
                {fullscreen ? <Minimize /> : <Maximize />}
              </button>
            ) : null}
            <span className="tabular min-w-[4.5rem] text-right text-xs text-white/85">
              <LiveClock videoRef={videoRef} duration={duration} remaining />
            </span>
          </div>
        </div>
      </div>

      {notice ? (
        <div className="glass pointer-events-none absolute top-[calc(var(--safe-top)+4.5rem)] left-1/2 z-30 -translate-x-1/2 rounded-pill border border-white/15 bg-black/70 px-4 py-2 text-sm" role="status">
          {notice}
        </div>
      ) : null}

      {statsOpen && session ? <StatsPanel session={session} videoRef={videoRef} measuredBps={pb.measuredBps} onClose={() => setStatsOpen(false)} /> : null}

      {introSkipped?.itemId === itemId && !showUpNext ? (
        <Button
          variant="glass"
          data-testid="watch-intro"
          onClick={(e) => {
            e.stopPropagation();
            seekTo(introSkipped.to);
            setIntroSkipped(null);
          }}
          className="absolute right-4 bottom-[calc(var(--safe-bottom)+7.5rem)] z-30 text-sm lg:right-8"
        >
          <RotateCcw className="size-4" /> Watch intro
        </Button>
      ) : session && prefs.skipIntro !== 'off' && showSkipIntro(session.intro, current) && !showUpNext ? (
        <Button
          variant="glass"
          data-testid="skip-intro"
          onClick={(e) => {
            e.stopPropagation();
            if (session.intro) seekTo(session.intro.end);
          }}
          className="absolute right-4 bottom-[calc(var(--safe-bottom)+7.5rem)] z-30 text-sm lg:right-8"
        >
          Skip intro <SkipForward className="size-4" />
        </Button>
      ) : null}

      {skipCredits && !(skipCredits.to === null && (showUpNext || nextItem)) ? (
        <Button
          variant="glass"
          data-testid="skip-credits"
          onClick={(e) => {
            e.stopPropagation();
            if (skipCredits.to !== null) seekTo(skipCredits.to);
            else seekTo(Math.max(0, duration - 0.5));
          }}
          className="absolute right-4 bottom-[calc(var(--safe-bottom)+7.5rem)] z-30 text-sm lg:right-8"
        >
          {skipCredits.label} <SkipForward className="size-4" />
        </Button>
      ) : null}

      {showUpNext && nextItem ? (
        <UpNextCard
          next={nextItem}
          countdown={countdown}
          onPlay={goNext}
          onCancel={() => {
            setUpNextDismissed(true);
            setCountdown(null);
          }}
        />
      ) : null}

      <WatchTogetherSheet
        open={partyOpen}
        onOpenChange={setPartyOpen}
        container={rootEl}
        party={party.state}
        meId={me.data?.id ?? null}
        isAdmin={me.data?.isAdmin ?? false}
        onStart={() => party.start(itemId)}
        onLeave={() => {
          party.leave();
          setPartyOpen(false);
        }}
        onWaitForAll={party.setWaitForAll}
      />
      {session ? (
        <TracksSheet
          open={tracksOpen}
          onOpenChange={setTracksOpen}
          session={session}
          activeSubtitle={pb.activeSubtitle}
          onAudio={(id) => {
            setTracksOpen(false);
            if (id !== session.selectedAudioId) pb.setAudio(id);
          }}
          onSubtitle={(id) => {
            pb.setSubtitle(id);
            // While "every episode" is on, a new pick updates the series choice.
            if (seriesShowId && seriesSubs.data) setSeries.mutate(seriesPrefFromPick(session.subtitleTracks.find((t) => t.streamId === id) ?? null));
          }}
          container={rootEl}
          style={subStyle}
          onStylePreview={setStylePreview}
          onStyle={(patch) => {
            setStylePreview(null);
            updatePrefs.mutate({ subtitleStyle: { ...prefs.subtitleStyle, ...patch } });
          }}
          offset={subOffset}
          speed={subSpeed}
          onOffset={(v) => {
            // Reset puts the track back exactly as timed.
            applyTiming(v === 0 ? { offset: 0, speed: 1 } : { offset: v });
          }}
          onSpeed={(v) => applyTiming({ speed: v })}
          autoSync={autoSync}
          findOnline={findOnline}
          series={
            seriesShowId
              ? {
                  title: session.item.showTitle ?? 'this series',
                  on: !!seriesSubs.data,
                  onChange: (on) =>
                    setSeries.mutate(on ? seriesPrefFromPick(session.subtitleTracks.find((t) => t.streamId === pb.activeSubtitle) ?? null) : null),
                }
              : null
          }
        />
      ) : null}
      <StreamPanel open={streamOpen} onOpenChange={setStreamOpen} settings={streamSettings} windowState={streamWindow} hdr={deliveredHdr} container={rootEl} />
      {inPlaylist && queueQ.data ? (
        <QueueSheet
          open={queueOpen}
          onOpenChange={setQueueOpen}
          name={queueQ.data.name}
          items={queueItems}
          index={queueIndex}
          onJump={(i) => {
            setQueueOpen(false);
            const target = queueItems[i];
            if (target) goTo(target.item, i);
          }}
          container={rootEl}
        />
      ) : null}
      </>
      )}
    </div>
  );
}
