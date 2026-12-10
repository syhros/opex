/**
 * Import watch history from another app: Plex (sign in with Plex, pick a server by name),
 * Jellyfin or Emby (address, user name, password), Kodi (its web server), or a JSON/CSV file
 * (previewed before anything changes). Used in the setup wizard and in Settings → Library &
 * storage. Nothing is ever marked unwatched, and what you've watched in opex isn't overwritten.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, FileUp, LogIn } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Field, Segmented, Select } from '@/components/ui/Controls';
import { safeHref } from '../lib/safeHref';

type Source = 'plex' | 'jellyfin' | 'emby' | 'kodi' | 'file';

const SOURCES: { value: Source; label: string }[] = [
  { value: 'plex', label: 'Plex' },
  { value: 'jellyfin', label: 'Jellyfin' },
  { value: 'emby', label: 'Emby' },
  { value: 'kodi', label: 'Kodi' },
  { value: 'file', label: 'File' },
];

export function ImportHistory() {
  const [source, setSource] = useState<Source>('plex');
  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="import-history">
      <div className="-mx-1 overflow-x-auto px-1">
        <Segmented label="Import from" value={source} options={SOURCES} onChange={setSource} />
      </div>
      {source === 'plex' ? <PlexSource /> : source === 'file' ? <FileSource /> : <ServerSource key={source} source={source} />}
    </div>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-danger">
      {error}
    </p>
  ) : null;
}

// ── Plex ─────────────────────────────────────────────────────────────────

interface PlexImportStatus {
  state: 'idle' | 'running' | 'done' | 'error';
  error: string | null;
  found: { watched: number; inProgress: number };
  applied: { history: number };
  waiting: number;
  server?: string | null;
}
interface PlexState {
  signedIn: boolean;
  import: PlexImportStatus;
}
interface PlexServer {
  name: string;
  owned: boolean;
}

const PLEX_KEY = ['admin', 'plex'] as const;

function PlexSource() {
  const qc = useQueryClient();
  const st = useQuery({
    queryKey: PLEX_KEY,
    queryFn: () => api.get<PlexState>('/api/plex'),
    refetchInterval: (q) => (q.state.data?.import.state === 'running' ? 1500 : false),
  });
  const servers = useQuery({ queryKey: [...PLEX_KEY, 'servers'], queryFn: () => api.get<PlexServer[]>('/api/plex/servers'), enabled: !!st.data?.signedIn, retry: false });
  const [pin, setPin] = useState<{ id: number; authUrl: string } | null>(null);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [server, setServer] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: PLEX_KEY });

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
    if (!server && servers.data?.[0]) setServer(servers.data[0].name);
  }, [servers.data, server]);

  const signIn = useMutation({
    mutationFn: () => api.post<{ id: number; authUrl: string }>('/api/plex/pin'),
    onSuccess: (p) => {
      setError(null);
      setPin(p);
      const authUrl = safeHref(p.authUrl);
      if (authUrl) window.open(authUrl, '_blank', 'noopener');
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const saveToken = useMutation({ mutationFn: () => api.put('/api/plex/token', { token: token.trim() }), onSuccess: () => (setToken(''), refresh()), onError: (e) => setError(errorMessage(e)) });
  const signOut = useMutation({ mutationFn: () => api.del('/api/plex/token'), onSuccess: refresh });
  const listed = !!servers.data?.length;
  const start = useMutation({
    mutationFn: () => api.post<PlexImportStatus>('/api/plex/import', listed ? { server } : { serverUrl: address.trim() }),
    onSuccess: () => (setError(null), refresh()),
    onError: (e) => setError(errorMessage(e)),
  });

  const imp = st.data?.import;
  const running = imp?.state === 'running' || start.isPending;

  if (!st.data) return null;
  return (
    <div className="flex flex-col gap-3" data-testid="plex-import">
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
              <a href={safeHref(pin.authUrl)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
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
            {listed ? (
              <Select aria-label="Plex server" value={server} onChange={(e) => setServer(e.target.value)} className="w-64" data-testid="plex-server">
                {servers.data!.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.owned ? s.name : `${s.name} (shared with you)`}
                  </option>
                ))}
              </Select>
            ) : (
              <input className="field w-64" aria-label="Plex server address" placeholder="http://127.0.0.1:32400" value={address} onChange={(e) => setAddress(e.target.value)} />
            )}
            <Button variant="primary" loading={running} disabled={listed ? !server : !address.trim()} onClick={() => start.mutate()} data-testid="plex-import-start">
              Import watch history
            </Button>
          </div>
        </>
      )}
      {imp && imp.state !== 'idle' ? (
        <p className={imp.state === 'error' ? 'text-danger' : 'text-fg-2'} aria-live="polite">
          {imp.state === 'running'
            ? `Reading ${imp.server ? `“${imp.server}”` : 'your Plex library'}…`
            : imp.state === 'error'
              ? imp.error
              : `From Plex: ${imp.found.watched} watched, ${imp.found.inProgress} part-watched. ${imp.applied?.history ?? 0} applied so far${imp.waiting ? `; ${imp.waiting} more as opex finishes matching your library` : ''}.`}
        </p>
      ) : null}
      <ErrorLine error={error} />
    </div>
  );
}

// ── Jellyfin, Emby, Kodi ─────────────────────────────────────────────────

interface ImportStatus {
  source: Source | null;
  state: 'idle' | 'running' | 'done' | 'error';
  error: string | null;
  found: { watched: number; inProgress: number };
  applied: number;
  keptNewer: number;
  waiting: number;
}

const IMPORT_KEY = ['admin', 'import'] as const;
const NAMES: Record<Source, string> = { plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby', kodi: 'Kodi', file: 'the file' };

function useImportStatus() {
  return useQuery({
    queryKey: IMPORT_KEY,
    queryFn: () => api.get<ImportStatus>('/api/admin/import'),
    refetchInterval: (q) => (q.state.data?.state === 'running' ? 1500 : false),
  });
}

function statusLine(s: ImportStatus): string {
  if (s.state === 'running') return `Reading ${NAMES[s.source ?? 'file']}…`;
  if (s.state === 'error') return s.error ?? 'The import failed.';
  const bits = [`From ${NAMES[s.source ?? 'file']}: ${s.found.watched} watched, ${s.found.inProgress} part-watched. ${s.applied} applied`];
  if (s.keptNewer) bits.push(`${s.keptNewer} kept as they are (opex has a newer play)`);
  if (s.waiting) bits.push(`${s.waiting} more as opex finds them in your library`);
  return `${bits.join('; ')}.`;
}

function ServerSource({ source }: { source: 'jellyfin' | 'emby' | 'kodi' }) {
  const qc = useQueryClient();
  const st = useImportStatus();
  const kodi = source === 'kodi';
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => api.post<ImportStatus>(`/api/admin/import/${source}`, { url: url.trim(), username: username.trim() || undefined, password: kodi ? password || undefined : password }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: IMPORT_KEY });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const s = st.data;
  const mine = s && s.source === source && s.state !== 'idle';
  const running = start.isPending || (s?.state === 'running' && s.source === source);
  const id = `import-${source}`;
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="server-import"
      onSubmit={(e) => {
        e.preventDefault();
        start.mutate();
      }}
    >
      <p className="text-fg-2">
        {kodi
          ? 'Turn on Settings → Services → Control → “Allow remote control via HTTP” in Kodi, then enter its address and port (8080 unless you changed it).'
          : `Sign in as the ${NAMES[source]} user whose history you want. opex uses the password once and doesn’t keep it.`}
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Address" htmlFor={`${id}-url`}>
          <input id={`${id}-url`} className="field" placeholder={kodi ? '192.168.1.20:8080' : '192.168.1.20:8096'} value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" />
        </Field>
        <Field label={kodi ? 'User name (if set)' : 'User name'} htmlFor={`${id}-user`}>
          <input id={`${id}-user`} className="field" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        </Field>
        <Field label={kodi ? 'Password (if set)' : 'Password'} htmlFor={`${id}-pw`}>
          <input id={`${id}-pw`} className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
        </Field>
      </div>
      <div>
        <Button type="submit" variant="primary" loading={running} disabled={!url.trim() || (!kodi && !username.trim())} data-testid="server-import-start">
          Import watch history
        </Button>
      </div>
      {mine ? (
        <p className={s.state === 'error' ? 'text-danger' : 'text-fg-2'} aria-live="polite">
          {statusLine(s)}
        </p>
      ) : null}
      <ErrorLine error={error} />
    </form>
  );
}

// ── A file ───────────────────────────────────────────────────────────────

interface FileResult {
  entries: number;
  skipped: number;
  matched: number;
  applied: number;
  keptNewer: number;
  unmatched: string[];
}

function FileSource() {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<FileResult | null>(null);
  const [done, setDone] = useState<FileResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (v: { name: string; text: string; dryRun: boolean }) => api.post<FileResult>('/api/admin/import-file', v),
    onSuccess: (r, v) => {
      setError(null);
      if (v.dryRun) setPreview(r);
      else {
        setDone(r);
        setPreview(null);
        void qc.invalidateQueries({ queryKey: IMPORT_KEY });
      }
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setDone(null);
    setPreview(null);
    const text = await f.text();
    setFile({ name: f.name, text });
    send.mutate({ name: f.name, text, dryRun: true });
  };
  return (
    <div className="flex flex-col gap-3" data-testid="file-import">
      <p className="text-fg-2">
        A JSON list in opex’s import format, or a CSV with a header row: <code className="text-xs">title, year, tmdbId, imdbId, watched, positionS, lastViewedAt</code>, plus{' '}
        <code className="text-xs">showTitle, season, episode</code> for episodes. You’ll see what matches before anything changes.
      </p>
      <input ref={input} type="file" accept=".json,.csv,application/json,text/csv" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} data-testid="file-import-input" />
      <div className="flex flex-wrap items-center gap-2">
        <Button icon={<FileUp className="size-4" />} onClick={() => input.current?.click()} loading={send.isPending && send.variables?.dryRun}>
          {file ? 'Choose another file' : 'Choose a file'}
        </Button>
        {file ? <span className="truncate text-fg-2">{file.name}</span> : null}
      </div>
      {preview ? (
        <div className="rounded-md border border-line-2 bg-bg-2 p-3" data-testid="file-import-preview">
          <p className="text-fg-1">
            {preview.entries} entries: {preview.matched} found in your library, {preview.applied} would be applied
            {preview.keptNewer ? `, ${preview.keptNewer} kept as they are (opex has a newer play)` : ''}
            {preview.skipped ? `. ${preview.skipped} rows couldn’t be read` : ''}.
          </p>
          {preview.unmatched.length ? (
            <p className="mt-1 text-fg-2">
              Not in your library yet (kept and applied when it is): {preview.unmatched.slice(0, 8).join(', ')}
              {preview.unmatched.length > 8 ? ` and ${preview.unmatched.length - 8} more` : ''}.
            </p>
          ) : null}
          <Button
            className="mt-3"
            variant="primary"
            loading={send.isPending && !send.variables?.dryRun}
            disabled={!preview.matched && !preview.unmatched.length}
            onClick={() => file && send.mutate({ ...file, dryRun: false })}
            data-testid="file-import-apply"
          >
            Import
          </Button>
        </div>
      ) : null}
      {done ? (
        <p className="text-fg-2" aria-live="polite">
          Imported {done.applied} of {done.entries}
          {done.unmatched.length ? `; ${done.unmatched.length} more as opex finds them in your library` : ''}.
        </p>
      ) : null}
      <ErrorLine error={error} />
    </div>
  );
}
