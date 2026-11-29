/**
 * Import from Plex: sign in with Plex (its own approval page), pick the server, and bring the
 * watch history and watchlist over. Used in the setup wizard and in Admin → Libraries.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, LogIn } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Controls';

interface PlexImportStatus {
  state: 'idle' | 'running' | 'done' | 'error';
  error: string | null;
  found: { watched: number; inProgress: number; watchlist: number };
  applied: { history: number; watchlist: number };
  waiting: number;
  watchlistError?: string | null;
}
interface PlexState {
  signedIn: boolean;
  import: PlexImportStatus;
}
interface PlexServer {
  name: string;
  urls: string[];
  owned: boolean;
}

const KEY = ['admin', 'plex'] as const;

export function PlexImport() {
  const qc = useQueryClient();
  const st = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<PlexState>('/api/plex'),
    refetchInterval: (q) => (q.state.data?.import.state === 'running' ? 1500 : false),
  });
  const servers = useQuery({ queryKey: [...KEY, 'servers'], queryFn: () => api.get<PlexServer[]>('/api/plex/servers'), enabled: !!st.data?.signedIn, retry: false });
  const [pin, setPin] = useState<{ id: number; authUrl: string } | null>(null);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });

  // While the Plex approval page is open, check every couple of seconds.
  useEffect(() => {
    if (!pin) return;
    const t = setInterval(() => {
      api
        .get<{ done: boolean }>(`/api/plex/pin/${pin.id}`)
        .then((r) => {
          if (r.done) {
            setPin(null);
            refresh();
          }
        })
        .catch((e: unknown) => setError(errorMessage(e)));
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  useEffect(() => {
    const first = servers.data?.find((s) => s.owned) ?? servers.data?.[0];
    if (!url && first?.urls[0]) setUrl(first.urls[0]);
  }, [servers.data, url]);

  const signIn = useMutation({
    mutationFn: () => api.post<{ id: number; authUrl: string }>('/api/plex/pin'),
    onSuccess: (p) => {
      setError(null);
      setPin(p);
      window.open(p.authUrl, '_blank', 'noopener');
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const saveToken = useMutation({ mutationFn: () => api.put('/api/plex/token', { token: token.trim() }), onSuccess: () => (setToken(''), refresh()), onError: (e) => setError(errorMessage(e)) });
  const signOut = useMutation({ mutationFn: () => api.del('/api/plex/token'), onSuccess: refresh });
  const start = useMutation({ mutationFn: () => api.post<PlexImportStatus>('/api/plex/import', { serverUrl: url.trim() }), onSuccess: refresh, onError: (e) => setError(errorMessage(e)) });

  const imp = st.data?.import;
  const running = imp?.state === 'running' || start.isPending;

  if (!st.data) return null;
  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="plex-import">
      {!st.data.signedIn ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button icon={<LogIn className="size-4" />} loading={signIn.isPending} onClick={() => signIn.mutate()}>
              Sign in with Plex
            </Button>
            <button type="button" className="text-fg-2 hover:text-fg-0 hover:underline" onClick={() => setShowToken((v) => !v)}>
              Use a Plex token instead
            </button>
          </div>
          {pin ? (
            <p className="text-fg-2">
              Approve opex on the Plex page that opened, then come back.{' '}
              <a href={pin.authUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
                Open it again <ExternalLink className="size-3.5" />
              </a>
            </p>
          ) : null}
          {showToken ? (
            <div className="flex flex-wrap gap-2">
              <input className="field w-72 font-mono text-xs" type="password" autoComplete="off" aria-label="Plex token" placeholder="X-Plex-Token" value={token} onChange={(e) => setToken(e.target.value)} />
              <Button disabled={token.trim().length < 8} loading={saveToken.isPending} onClick={() => saveToken.mutate()}>
                Save
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <p className="flex items-center gap-2 text-fg-1">
            <CheckCircle2 className="size-4 text-success" /> Signed in to Plex.
            <button type="button" className="text-fg-2 hover:text-fg-0 hover:underline" onClick={() => signOut.mutate()}>
              Sign out
            </button>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {servers.data?.length ? (
              <Select aria-label="Plex server" value={url} onChange={(e) => setUrl(e.target.value)} className="w-72">
                {servers.data.flatMap((s) =>
                  s.urls.map((u) => (
                    <option key={`${s.name}-${u}`} value={u}>
                      {s.name} · {u}
                    </option>
                  )),
                )}
              </Select>
            ) : (
              <input className="field w-72" aria-label="Plex server address" placeholder="http://127.0.0.1:32400" value={url} onChange={(e) => setUrl(e.target.value)} />
            )}
            <Button variant="primary" loading={running} disabled={!url.trim()} onClick={() => start.mutate()} data-testid="plex-import-start">
              Import watch history and watchlist
            </Button>
          </div>
        </>
      )}
      {imp && imp.state !== 'idle' ? (
        <p className={imp.state === 'error' ? 'text-danger' : 'text-fg-2'} aria-live="polite">
          {imp.state === 'running'
            ? 'Reading your Plex library…'
            : imp.state === 'error'
              ? imp.error
              : `From Plex: ${imp.found.watched} watched, ${imp.found.inProgress} part-watched, ${imp.found.watchlist} on your watchlist. ${imp.applied.history} applied so far${imp.waiting ? `; ${imp.waiting} more as opex finishes matching your library` : ''}.${imp.watchlistError ? ` Your watchlist couldn’t be read from plex.tv (${imp.watchlistError}): try again later.` : ''}`}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
