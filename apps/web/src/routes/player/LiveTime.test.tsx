import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LiveClock, useVideoTime } from './LiveTime';

/** Enough of an HTMLVideoElement: a position, buffered ranges and events. */
function fakeVideo() {
  const el = new EventTarget() as EventTarget & { currentTime: number; buffered: { length: number; start(i: number): number; end(i: number): number } };
  let ranges: [number, number][] = [];
  el.currentTime = 0;
  el.buffered = { get length() { return ranges.length; }, start: (i) => ranges[i]![0], end: (i) => ranges[i]![1] };
  return {
    el,
    ref: { current: el as unknown as HTMLVideoElement },
    at(t: number, buffered: [number, number][] = ranges, event = 'timeupdate') {
      el.currentTime = t;
      ranges = buffered;
      act(() => void el.dispatchEvent(new Event(event)));
    },
  };
}

describe('useVideoTime', () => {
  it('follows timeupdate, seeks and buffering', () => {
    const v = fakeVideo();
    const { result } = renderHook(() => useVideoTime(v.ref));
    v.at(12.5, [[0, 40]]);
    expect(result.current).toEqual({ current: 12.5, buffered: 40 });
    v.at(100, [[0, 40], [98, 130]], 'seeking');
    expect(result.current).toEqual({ current: 100, buffered: 130 });
  });

  it('does not re-render when nothing changed', () => {
    const v = fakeVideo();
    let renders = 0;
    renderHook(() => {
      renders++;
      return useVideoTime(v.ref);
    });
    v.at(5, [[0, 10]]);
    const after = renders;
    v.at(5, [[0, 10]], 'progress');
    v.at(5, [[0, 10]], 'progress');
    expect(renders).toBe(after);
  });
});

describe('LiveClock', () => {
  it('shows elapsed and remaining time as the video plays', () => {
    const v = fakeVideo();
    render(
      <>
        <span data-testid="elapsed"><LiveClock videoRef={v.ref} duration={600} /></span>
        <span data-testid="left"><LiveClock videoRef={v.ref} duration={600} remaining /></span>
      </>,
    );
    v.at(75);
    expect(screen.getByTestId('elapsed').textContent).toBe('1:15');
    expect(screen.getByTestId('left').textContent).toBe('−8:45');
  });
});
