import { useEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { formatClock } from '@/lib/format';
import { Scrubber } from './Scrubber';

const EVENTS = ['timeupdate', 'progress', 'seeking', 'seeked', 'loadedmetadata', 'emptied'] as const;

/**
 * The video's position and how far ahead of it is buffered, read from the element on its own
 * events (timeupdate ~4/s, progress, seeks). Only the component using it re-renders, so the
 * scrubber and clocks stay smooth without re-rendering the whole player several times a second.
 */
export function useVideoTime(videoRef: RefObject<HTMLVideoElement | null>): { current: number; buffered: number } {
  const [time, setTime] = useState({ current: 0, buffered: 0 });
  const last = useRef(time);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const read = () => {
      const current = v.currentTime || 0;
      let buffered = 0;
      const ranges = v.buffered;
      for (let i = 0; i < (ranges?.length ?? 0); i++) {
        if (ranges.start(i) <= current + 0.5) buffered = Math.max(buffered, ranges.end(i));
      }
      // progress events often repeat the same values: don't even schedule a render for those.
      if (last.current.current === current && last.current.buffered === buffered) return;
      last.current = { current, buffered };
      setTime(last.current);
    };
    read();
    for (const e of EVENTS) v.addEventListener(e, read);
    return () => {
      for (const e of EVENTS) v.removeEventListener(e, read);
    };
  }, [videoRef]);
  return time;
}

type ScrubberProps = ComponentProps<typeof Scrubber>;

/** The scrubber, following the video element itself (see useVideoTime). */
export function LiveScrubber({ videoRef, ...rest }: Omit<ScrubberProps, 'current' | 'buffered'> & { videoRef: RefObject<HTMLVideoElement | null> }) {
  const { current, buffered } = useVideoTime(videoRef);
  return <Scrubber current={current} buffered={buffered} {...rest} />;
}

/** "12:34" elapsed, or "−1:02:03" remaining, following the video element itself. */
export function LiveClock({ videoRef, duration, remaining = false }: { videoRef: RefObject<HTMLVideoElement | null>; duration: number; remaining?: boolean }) {
  const { current } = useVideoTime(videoRef);
  return <>{remaining ? `−${formatClock(Math.max(0, duration - current))}` : formatClock(current)}</>;
}
