/**
 * First-run wizard: admin → TMDB → libraries → transcoding → first scan → done.
 * Each step posts to /api/setup/*; the scan step follows SSE `scan` events.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Film, History, KeyRound, PartyPopper, Plus, ScanLine, Settings2, Tv, UserRound, X } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { QUALITY_OPTIONS, type Library, type ScanStatus, type ServerSettings, type SetupStatus } from '@opex/shared';
import { api, errorMessage, isApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useDocumentTitle } from '@/lib/hooks';
import { qk } from '@/lib/queryKeys';
import { restartServerEvents, subscribeServerEvents } from '@/lib/sse';
import { useMe, useSetupStatus } from '@/queries/auth';
import { useBenchmark, useHwInfo } from '@/queries/admin';
import { Button, IconButton } from '@/components/ui/Button';
import { Field, Select, SettingRow, Switch } from '@/components/ui/Controls';
import { ErrorState } from '@/components/ui/States';
import { FolderList } from '@/components/LibraryForm';
import { HwPanel } from '@/components/HwPanel';
import { Logo } from '@/components/shell/Logo';
import { ImportHistory } from '@/components/ImportHistory';

type Step = SetupStatus['step'] | 'import';
const STEPS: { id: Step; label: string; icon: ReactNode }[] = [
  { id: 'admin', label: 'Account', icon: <UserRound /> },
  { id: 'tmdb', label: 'Metadata', icon: <KeyRound /> },
  { id: 'libraries', label: 'Libraries', icon: <Film /> },
  { id: 'transcoding', label: 'Playback', icon: <Settings2 /> },
  { id: 'scan', label: 'Scan', icon: <ScanLine /> },
  { id: 'import', label: 'Import', icon: <History /> },
  { id: 'done', label: 'Done', icon: <PartyPopper /> },
];

export function SetupPage() {
  useDocumentTitle('Set up');
  const status = useSetupStatus();
  const [step, setStep] = useState<Step | null>(null);
  const current = step ?? status.data?.step ?? 'admin';
  const idx = STEPS.findIndex((s) => s.id === current);
  const next = () => setStep(STEPS[Math.min(STEPS.length - 1, idx + 1)]!.id);
  const navigate = useNavigate();
  const needsSession = !!status.data?.hasAdmin && current !== 'admin';
  const me = useMe();
  useEffect(() => {
    // Resuming setup after the admin exists: the remaining steps need a session.
    if (needsSession && me.isError && isApiError(me.error) && me.error.status === 401) {
      void navigate({ to: '/login', search: { redirect: '/setup' } });
    }
  }, [needsSession, me.isError, me.error, navigate]);

  return (
    <div data-testid="setup-wizard" className="mx-auto flex min-h-dvh max-w-2xl flex-col px-5 pt-[max(2rem,var(--safe-top))] pb-[max(2rem,var(--safe-bottom))]">
      <Logo className="mb-8" />
      <ol className="mb-8 flex items-center gap-1.5" aria-label="Setup progress">
        {STEPS.map((s, i) => (
          <li key={s.id} className="flex flex-1 flex-col gap-1.5" aria-current={i === idx ? 'step' : undefined}>
            <span className={cn('h-1 rounded-pill', i <= idx ? 'bg-accent' : 'bg-bg-3')} />
            <span className={cn('hidden text-xs sm:block', i === idx ? 'font-semibold text-fg-0' : 'text-fg-2')}>{s.label}</span>
          </li>
        ))}
      </ol>
      {status.isError ? <ErrorState error={status.error} onRetry={() => void status.refetch()} /> : null}
      {status.data ? (
        <>
          {current === 'admin' && <AdminStep onDone={next} codeRequired={!!status.data.setupCodeRequired} />}
          {current === 'tmdb' && <TmdbStep onDone={next} />}
          {current === 'libraries' && <LibrariesStep onDone={next} />}
          {current === 'transcoding' && <TranscodingStep onDone={next} />}
          {current === 'scan' && <ScanStep onDone={next} />}
          {current === 'import' && <ImportStep onDone={next} />}
          {current === 'done' && <DoneStep />}
        </>
      ) : null}
    </div>
  );
}

function StepFrame({ id, title, lead, children }: { id: Step; title: string; lead: ReactNode; children: ReactNode }) {
  return (
    <section data-testid={`setup-step-${id}`} className="animate-fade-in">
      <h1 className="text-2xl font-bold sm:text-3xl">{title}</h1>
      <p className="mt-2 mb-6 text-base text-fg-2">{lead}</p>
      {children}
    </section>
  );
}

function AdminStep({ onDone, codeRequired }: { onDone: () => void; codeRequired: boolean }) {
  const [setupCode, setSetupCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < 8) return setError('Use at least 8 characters for the password.');
    if (password !== confirm) return setError('The passwords don’t match.');
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/setup/admin', { username: username.trim(), password, ...(codeRequired ? { setupCode: setupCode.trim() } : {}) });
      // Sign in so the remaining steps (and SSE) are authenticated.
      try {
        const me = await api.post('/api/auth/login', { username: username.trim(), password }, { silent401: true });
        qc.setQueryData(qk.me, me);
        restartServerEvents();
      } catch {
        /* the server may have already set the session cookie */
      }
      void qc.invalidateQueries({ queryKey: qk.setupStatus });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepFrame id="admin" title="Create your account" lead="This is the admin account for your opex server. You’ll use it to sign in on every device.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {codeRequired ? (
          <Field
            label="Setup code"
            htmlFor="s-code"
            hint="You’re setting up from another device, so opex needs the code it printed in its log when it started. It’s also saved as setup-code.txt in its data folder (/var/lib/opex on Linux, your data volume in Docker)."
          >
            <input id="s-code" className="field font-mono uppercase" autoComplete="off" autoCapitalize="characters" spellCheck={false} required maxLength={64} placeholder="XXXX-XXXX-XXXX" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} data-testid="setup-code" />
          </Field>
        ) : null}
        <Field label="Username" htmlFor="s-user">
          <input id="s-user" className="field" autoComplete="username" autoCapitalize="none" required minLength={2} maxLength={64} value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label="Password" htmlFor="s-pass" hint="At least 8 characters.">
          <input id="s-pass" type="password" className="field" autoComplete="new-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Confirm password" htmlFor="s-pass2">
          <input id="s-pass2" type="password" className="field" autoComplete="new-password" required aria-invalid={mismatch} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={username.trim().length < 2 || !password || (codeRequired && !setupCode.trim())}>
            Create account
          </Button>
        </div>
      </form>
    </StepFrame>
  );
}

function TmdbStep({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<'validate' | 'skip' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = async (skip: boolean) => {
    setBusy(skip ? 'skip' : 'validate');
    setError(null);
    try {
      await api.post('/api/setup/tmdb', skip ? { apiKey: key.trim(), skipValidation: true } : { apiKey: key.trim() });
      onDone();
    } catch (err) {
      setError(isApiError(err) && err.status === 400 ? 'TMDB didn’t accept that key. Check it and try again, or skip for now.' : errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <StepFrame
      id="tmdb"
      title="Connect TMDB"
      lead="opex uses The Movie Database for posters, cast and episode info. Paste a free API key (v3 key or v4 read token) from themoviedb.org."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
        className="flex flex-col gap-4"
      >
        <Field label="TMDB API key" htmlFor="tmdb-key">
          <input id="tmdb-key" className="field font-mono text-sm" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => void save(true)} loading={busy === 'skip'} disabled={busy !== null}>
            Skip for now
          </Button>
          <Button type="submit" variant="primary" size="lg" loading={busy === 'validate'} disabled={!key.trim() || busy !== null}>
            Validate & continue
          </Button>
        </div>
      </form>
    </StepFrame>
  );
}

interface DraftLibrary {
  key: number;
  type: 'movies' | 'shows';
  name: string;
  paths: string[];
}

const TYPE_LABEL = { movies: 'Films', shows: 'TV shows' } as const;

/** One library being set up: its kind, name and folders. */
function LibraryCard({ lib, onChange, onRemove, chooseType }: { lib: DraftLibrary; onChange: (l: DraftLibrary) => void; onRemove?: () => void; chooseType?: boolean }) {
  const Icon = lib.type === 'movies' ? Film : Tv;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line-2 bg-bg-1 p-4" data-testid={`setup-lib-${lib.type}-${lib.key}`} aria-label={`${TYPE_LABEL[lib.type]} library`}>
      <div className="flex items-center gap-2">
        <Icon className="size-5 text-accent-text" />
        {chooseType ? (
          <Select uiSize="sm" aria-label="What’s in it" value={lib.type} onChange={(e) => onChange({ ...lib, type: e.target.value as DraftLibrary['type'] })} className="w-36">
            <option value="movies">Films</option>
            <option value="shows">TV shows</option>
          </Select>
        ) : (
          <h3 className="font-semibold">{TYPE_LABEL[lib.type]}</h3>
        )}
        {onRemove ? (
          <IconButton label="Remove this library" size="sm" className="ml-auto" onClick={onRemove}>
            <X className="size-4" />
          </IconButton>
        ) : null}
      </div>
      <Field label="Name" htmlFor={`lib-name-${lib.key}`}>
        <input id={`lib-name-${lib.key}`} className="field" value={lib.name} maxLength={100} onChange={(e) => onChange({ ...lib, name: e.target.value })} />
      </Field>
      <Field label={lib.type === 'movies' ? 'Folders with films' : 'Folders with TV shows'}>
        <FolderList paths={lib.paths} onChange={(paths) => onChange({ ...lib, paths })} label={`${TYPE_LABEL[lib.type]} folder path`} />
      </Field>
    </section>
  );
}

function LibrariesStep({ onDone }: { onDone: () => void }) {
  const status = useSetupStatus();
  const [drafts, setDrafts] = useState<DraftLibrary[]>([
    { key: 1, type: 'movies', name: 'Films', paths: [] },
    { key: 2, type: 'shows', name: 'TV shows', paths: [] },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const ready = drafts.filter((d) => d.paths.length > 0);
  const already = status.data?.libraryCount ?? 0;

  const update = (l: DraftLibrary) => setDrafts((ds) => ds.map((d) => (d.key === l.key ? l : d)));
  const addAnother = () => setDrafts((ds) => [...ds, { key: Math.max(...ds.map((d) => d.key)) + 1, type: 'movies', name: '', paths: [] }]);

  const finish = async () => {
    if (!ready.length) return onDone();
    setBusy(true);
    setError(null);
    try {
      await api.post<Library[]>(
        '/api/setup/libraries',
        ready.map((d) => ({ name: d.name.trim() || TYPE_LABEL[d.type], type: d.type, paths: d.paths })),
      );
      void status.refetch();
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepFrame id="libraries" title="Add your libraries" lead="Put film folders under Films and TV folders under TV shows. Each can have several folders. Names like “Film (2019)” and “Show/Season 1/Show - S01E01” give the best matches.">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {drafts.slice(0, 2).map((d) => (
          <LibraryCard key={d.key} lib={d} onChange={update} />
        ))}
      </div>
      {drafts.length > 2 ? (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          {drafts.slice(2).map((d) => (
            <LibraryCard key={d.key} lib={d} onChange={update} chooseType onRemove={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))} />
          ))}
        </div>
      ) : null}
      <Button className="mt-4" variant="ghost" icon={<Plus className="size-4" />} onClick={addAnother}>
        Add another library
      </Button>
      <p className="mt-2 text-sm text-fg-2">opex only reads these folders; it never changes your files.</p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {errorMessage(error)}
        </p>
      ) : null}
      <div className="mt-6 flex items-center justify-between gap-3">
        <p className="text-sm text-fg-2">
          {ready.length
            ? ready.map((d) => `${d.name.trim() || TYPE_LABEL[d.type]}: ${d.paths.length} ${d.paths.length === 1 ? 'folder' : 'folders'}`).join(' · ')
            : already
              ? `${already} ${already === 1 ? 'library' : 'libraries'} already added`
              : 'You can add libraries later in Admin.'}
        </p>
        <Button variant={ready.length || already ? 'primary' : 'secondary'} size="lg" loading={busy} onClick={() => void finish()} data-testid="setup-libraries-continue">
          {ready.length || already ? 'Continue' : 'Skip'}
        </Button>
      </div>
    </StepFrame>
  );
}

function TranscodingStep({ onDone }: { onDone: () => void }) {
  const hw = useHwInfo('/api/setup/hw');
  const bench = useBenchmark('/api/setup/benchmark');
  const [settings, setSettings] = useState<Pick<ServerSettings, 'hardwareAcceleration' | 'maxTranscodes' | 'toneMapping' | 'defaultRemoteQuality'>>({
    hardwareAcceleration: true,
    maxTranscodes: 3,
    toneMapping: 'bt2390',
    defaultRemoteQuality: 'auto',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const hasNvenc = !!hw.data && (hw.data.nvenc.h264 || hw.data.nvenc.hevc);

  useEffect(() => {
    if (hw.data && !hasNvenc) setSettings((s) => ({ ...s, hardwareAcceleration: false }));
  }, [hw.data, hasNvenc]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/setup/transcoding', settings);
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepFrame id="transcoding" title="Playback & transcoding" lead="opex plays files directly when it can, and converts them on your GPU when a device can’t. You can change all of this later.">
      <HwPanel
        hw={hw.data}
        loading={hw.isPending}
        error={hw.error}
        onRetry={() => void hw.refetch()}
        benchmark={bench.data}
        onBenchmark={() => bench.mutate()}
        benchmarking={bench.isPending}
        benchmarkError={bench.error}
      />
      <div className="mt-4 divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1 px-4">
        <SettingRow title="Hardware acceleration" description={hasNvenc ? 'Use NVENC/NVDEC, with automatic CPU fallback.' : 'No NVENC encoder detected, so opex will use the CPU.'}>
          <Switch label="Hardware acceleration" checked={settings.hardwareAcceleration} onCheckedChange={(v) => setSettings((s) => ({ ...s, hardwareAcceleration: v }))} />
        </SettingRow>
        <SettingRow title="Max simultaneous transcodes" description="GeForce cards limit NVENC sessions." htmlFor="max-tx">
          <input
            id="max-tx"
            type="number"
            min={1}
            max={16}
            className="field w-20 text-center"
            value={settings.maxTranscodes}
            onChange={(e) => setSettings((s) => ({ ...s, maxTranscodes: Math.max(1, Math.min(16, Number(e.target.value) || 1)) }))}
          />
        </SettingRow>
        <SettingRow title="HDR tone mapping" description="For HDR files on SDR screens." htmlFor="tonemap">
          <Select id="tonemap" value={settings.toneMapping} onChange={(e) => setSettings((s) => ({ ...s, toneMapping: e.target.value as ServerSettings['toneMapping'] }))} className="w-36">
            <option value="bt2390">BT.2390</option>
            <option value="hable">Hable</option>
            <option value="mobius">Möbius</option>
            <option value="reinhard">Reinhard</option>
            <option value="linear">Linear</option>
            <option value="gamma">Gamma</option>
            <option value="clip">Clip</option>
          </Select>
        </SettingRow>
        <SettingRow title="Default remote quality" description="Auto measures your connection." htmlFor="def-q">
          <Select id="def-q" value={settings.defaultRemoteQuality} onChange={(e) => setSettings((s) => ({ ...s, defaultRemoteQuality: e.target.value as ServerSettings['defaultRemoteQuality'] }))} className="w-36">
            {QUALITY_OPTIONS.map((q) => (
              <option key={q.id} value={q.id}>
                {q.label}
              </option>
            ))}
          </Select>
        </SettingRow>
      </div>
      {error ? <p role="alert" className="mt-3 text-sm text-danger">{errorMessage(error)}</p> : null}
      <div className="mt-6 flex justify-end">
        <Button variant="primary" size="lg" loading={busy} onClick={() => void save()}>
          Save & continue
        </Button>
      </div>
    </StepFrame>
  );
}

function ScanStep({ onDone }: { onDone: () => void }) {
  const [started, setStarted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [scans, setScans] = useState<Record<number, ScanStatus>>({});
  const qc = useQueryClient();

  useEffect(() => {
    return subscribeServerEvents((e) => {
      if (e.type === 'scan') setScans((prev) => ({ ...prev, [e.status.libraryId]: e.status }));
    });
  }, []);

  const list = useMemo(() => Object.values(scans), [scans]);
  const allIdle = started && list.length > 0 && list.every((s) => s.state === 'idle' || s.state === 'error');

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/setup/complete');
      setStarted(true);
      void qc.invalidateQueries({ queryKey: qk.setupStatus });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepFrame id="scan" title="Scan your library" lead="opex will read every file, match it with TMDB and fetch artwork. Big libraries take a while, and you can start watching as items appear.">
      {!started ? (
        <Button variant="primary" size="lg" loading={busy} onClick={() => void start()} icon={<ScanLine className="size-5" />}>
          Start first scan
        </Button>
      ) : (
        <div className="flex flex-col gap-3" aria-live="polite">
          {list.length === 0 ? <p className="text-fg-2">Scan queued. Waiting for progress…</p> : null}
          {list.map((s) => (
            <div key={s.libraryId} className="rounded-md border border-line-2 bg-bg-1 p-4">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium capitalize">{s.state === 'idle' ? 'Finished' : s.state}</span>
                <span className="tabular text-fg-2">
                  {s.filesSeen}
                  {s.filesTotal ? ` / ${s.filesTotal}` : ''} files
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-pill bg-bg-3">
                <div
                  className={cn('h-full rounded-pill bg-accent transition-[width] duration-[var(--dur-slow)]', s.progress == null && s.state !== 'idle' && 'w-1/3 animate-pulse')}
                  style={s.progress != null || s.state === 'idle' ? { width: `${Math.round((s.state === 'idle' ? 1 : (s.progress ?? 0)) * 100)}%` } : undefined}
                />
              </div>
              {s.message ? <p className="mt-2 truncate text-xs text-fg-2">{s.message}</p> : null}
            </div>
          ))}
        </div>
      )}
      {error ? <p role="alert" className="mt-3 text-sm text-danger">{errorMessage(error)}</p> : null}
      {started ? (
        <div className="mt-6 flex justify-end">
          <Button variant={allIdle ? 'primary' : 'secondary'} size="lg" onClick={onDone}>
            {allIdle ? 'Continue' : 'Continue in the background'}
          </Button>
        </div>
      ) : null}
    </StepFrame>
  );
}

function ImportStep({ onDone }: { onDone: () => void }) {
  return (
    <StepFrame
      id="import"
      title="Coming from another app?"
      lead="Bring over what you’ve watched and where you left off from Plex, Jellyfin, Emby or Kodi, or from a file. Titles are matched as opex finishes scanning, so you can do this now. Optional."
    >
      <ImportHistory />
      <div className="mt-6 flex justify-end">
        <Button variant="secondary" size="lg" onClick={onDone} data-testid="setup-import-continue">
          Continue
        </Button>
      </div>
    </StepFrame>
  );
}

function DoneStep() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return (
    <StepFrame id="done" title="You’re all set" lead="Install opex on your iPhone: open this page in Safari, tap Share, then Add to Home Screen.">
      <Button
        variant="primary"
        size="lg"
        onClick={async () => {
          await qc.invalidateQueries({ queryKey: qk.setupStatus });
          void navigate({ to: '/' });
        }}
      >
        Go to opex
      </Button>
    </StepFrame>
  );
}
