import { useQuery } from '@tanstack/react-query';

/** The version of opex this server runs (anyone may ask: /api/health). */
export function useServerVersion(): string | null {
  const q = useQuery({
    queryKey: ['server-version'],
    queryFn: () =>
      fetch('/api/health', { cache: 'no-store' })
        .then((r) => (r.ok ? (r.json() as Promise<{ version?: string }>) : null))
        .then((h) => h?.version ?? null),
    staleTime: 5 * 60_000,
  });
  return q.data ?? null;
}
