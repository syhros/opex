import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAutoDismiss } from './autoDismiss';

describe('useAutoDismiss', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('closes after the time on screen', () => {
    const done = vi.fn();
    renderHook(() => useAutoDismiss(true, 120_000, done));
    act(() => void vi.advanceTimersByTime(119_000));
    expect(done).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1_000));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('waits while the pointer is over it, then runs on with what was left', () => {
    const done = vi.fn();
    const { result } = renderHook(() => useAutoDismiss(true, 120_000, done));
    act(() => void vi.advanceTimersByTime(100_000));
    act(() => result.current.onPointerEnter());
    act(() => void vi.advanceTimersByTime(300_000));
    expect(done).not.toHaveBeenCalled();
    act(() => result.current.onPointerLeave());
    act(() => void vi.advanceTimersByTime(19_000));
    expect(done).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1_000));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('does nothing while not shown', () => {
    const done = vi.fn();
    renderHook(() => useAutoDismiss(false, 1_000, done));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(done).not.toHaveBeenCalled();
  });
});
