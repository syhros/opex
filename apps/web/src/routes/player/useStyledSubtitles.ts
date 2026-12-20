/**
 * Styled ASS/SSA rendering with JASSUB (libass in WebAssembly): the script's own fonts,
 * colours, positioning and effects instead of the plain WebVTT conversion. Fonts embedded
 * in the file (MKV attachments) are loaded too. Falls back to the WebVTT track when the
 * browser lacks OffscreenCanvas/WebAssembly or the renderer fails.
 */
import type { PlaybackSession } from '@opex/shared';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '@/lib/api';

export function styledSubtitlesSupported(): boolean {
  return typeof OffscreenCanvas !== 'undefined' && typeof WebAssembly === 'object' && typeof Worker !== 'undefined' && 'transferControlToOffscreen' in HTMLCanvasElement.prototype;
}

/**
 * `isStyled(streamId)` says whether a stream is drawn by JASSUB (so the native/hls.js track
 * must stay hidden). `onChange` runs when that answer changes (e.g. after a failure).
 */
export function useStyledSubtitles(
  videoRef: RefObject<HTMLVideoElement | null>,
  session: PlaybackSession | null,
  activeSubtitle: number | null,
  enabled: boolean,
  onChange: () => void,
  /** Subtitle delay in seconds (positive = later). */
  offsetS = 0,
) {
  const instanceRef = useRef<{ timeOffset: number } | null>(null);
  const offsetRef = useRef(offsetS);
  offsetRef.current = offsetS;
  useEffect(() => {
    // JASSUB draws at mediaTime + timeOffset, so a delay is a negative offset.
    if (instanceRef.current) instanceRef.current.timeOffset = -offsetS;
  }, [offsetS]);
  const [failed, setFailed] = useState<ReadonlySet<number>>(() => new Set());
  // The stream JASSUB has loaded and is drawing. Until then the plain track stays on: an embedded
  // script is copied out of the whole file first, which takes half a minute on a big film.
  const [drawing, setDrawing] = useState<number | null>(null);
  const supported = useRef<boolean | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const wantsStyled = useCallback(
    (streamId: number | null) => {
      if (streamId == null || !enabled || !session || failed.has(streamId)) return false;
      supported.current ??= styledSubtitlesSupported();
      return supported.current && !!session.subtitles.find((s) => s.streamId === streamId)?.assUrl;
    },
    [enabled, session, failed],
  );
  const isStyled = useCallback((streamId: number | null) => streamId != null && streamId === drawing && wantsStyled(streamId), [drawing, wantsStyled]);

  // Re-apply native track visibility whenever the styled decision changes.
  useEffect(() => {
    onChangeRef.current();
  }, [isStyled]);

  useEffect(() => {
    const video = videoRef.current;
    const sub = session?.subtitles.find((s) => s.streamId === activeSubtitle);
    if (!video || !session || !sub?.assUrl || !wantsStyled(sub.streamId)) return;
    let cancelled = false;
    let instance: { destroy(): Promise<void>; ready: Promise<void>; timeOffset: number } | null = null;
    const abs = (u: string) => new URL(u, window.location.origin).href;
    void (async () => {
      const [{ default: JASSUB }, fonts] = await Promise.all([import('jassub'), api.get<string[]>(session.fontsUrl).catch(() => [] as string[])]);
      if (cancelled) return;
      instance = new JASSUB({ video, subUrl: abs(sub.assUrl!), fonts: fonts.map(abs), timeOffset: -offsetRef.current });
      instanceRef.current = instance;
      await instance.ready;
      if (!cancelled) setDrawing(sub.streamId);
    })().catch((err: unknown) => {
      if (cancelled) return;
      console.warn('Styled subtitles failed, using plain text', err);
      setFailed((f) => new Set(f).add(sub.streamId));
    });
    return () => {
      cancelled = true;
      setDrawing(null);
      if (instanceRef.current === instance) instanceRef.current = null;
      void instance?.destroy().catch(() => undefined);
    };
  }, [videoRef, session, activeSubtitle, wantsStyled]);

  return { isStyled };
}
