import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_CACHE } from '@/lib/userCache';
import { useLogin, useLogout } from './auth';

vi.mock('@/lib/sse', () => ({ restartServerEvents: vi.fn() }));

describe('signing in and out clears cached API responses', () => {
  const del = vi.fn().mockResolvedValue(true);
  let qc: QueryClient;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    del.mockClear();
    vi.stubGlobal('caches', { delete: del });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, id: 2, username: 'b', isAdmin: false, prefs: {} }), { status: 200, headers: { 'content-type': 'application/json' } })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('on sign-out', async () => {
    qc.setQueryData(['home'], { rows: ['someone else'] });
    const { result } = renderHook(() => useLogout(), { wrapper });
    await act(() => result.current.mutateAsync());
    expect(del).toHaveBeenCalledWith(API_CACHE);
    expect(qc.getQueryData(['home'])).toBeUndefined();
  });

  it('on sign-in', async () => {
    const { result } = renderHook(() => useLogin(), { wrapper });
    await act(() => result.current.mutateAsync({ username: 'b', password: 'pw' }));
    expect(del).toHaveBeenCalledWith(API_CACHE);
  });
});
