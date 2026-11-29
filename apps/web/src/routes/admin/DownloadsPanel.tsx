/** Admin → Downloads: search (Prowlarr / Jackett), torrent client, where files go, and every download. */
import { useState } from 'react';
import type {
  DownloadSettingsPatch,
  DownloadSettingsResponse,
  DownloadTestResult,
} from '@opex/shared';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, XCircle } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import {
  useDownloads,
  useDownloadSettings,
  useTestDownloads,
  useUpdateDownloadSettings,
} from '@/queries/downloads';
import { DownloadCard } from '@/components/downloads/DownloadStatus';
import { Button } from '@/components/ui/Button';
import { Select, SettingRow, Switch } from '@/components/ui/Controls';
import { SEARCH_PROVIDERS, TORRENT_CLIENTS } from '@opex/shared';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';

export function DownloadsPanel() {
  const q = useDownloadSettings();
  return (
    <div className="flex flex-col gap-8 pb-24">
      <DownloadList />
      {q.isPending ? (
        <Skeleton className="h-96" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <DownloadSettingsForm key={JSON.stringify(q.data)} initial={q.data} />
      )}
    </div>
  );
}

function DownloadList() {
  const q = useDownloads();
  const h = 'mb-2 text-sm font-semibold uppercase tracking-wide text-fg-2';
  return (
    <section>
      <h2 className={h}>Downloads</h2>
      {q.isPending ? (
        <Skeleton className="h-24" />
      ) : !q.data?.length ? (
        <EmptyState title="Nothing downloading">
          Open a film or show (or search for one) and use “Search for” to pick a release.
        </EmptyState>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="admin-downloads">
          {q.data.map((d) => (
            <li key={d.id}>
              <p className="mb-1 text-sm font-medium">
                {d.itemId ? (
                  <Link
                    to={d.kind === 'show' ? '/show/$id' : '/movie/$id'}
                    params={{ id: String(d.itemId) }}
                    className="hover:underline"
                  >
                    {d.title}
                  </Link>
                ) : (
                  <Link
                    to="/title/$kind/$tmdbId"
                    params={{ kind: d.kind, tmdbId: String(d.tmdbId) }}
                    className="hover:underline"
                  >
                    {d.title}
                  </Link>
                )}
                {d.year ? <span className="text-fg-2"> ({d.year})</span> : null}
              </p>
              <DownloadCard d={d} isAdmin compact />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function TestLine({ ok, message }: { ok: boolean; message: string }) {
  return (
    <p className="flex items-center gap-2 text-sm">
      {ok ? (
        <CheckCircle2 className="size-4 shrink-0 text-success" />
      ) : (
        <XCircle className="size-4 shrink-0 text-danger" />
      )}
      <span className={ok ? 'text-fg-1' : 'text-danger'}>{message}</span>
    </p>
  );
}

function DownloadSettingsForm({ initial }: { initial: DownloadSettingsResponse }) {
  const save = useUpdateDownloadSettings();
  const test = useTestDownloads();
  const [result, setResult] = useState<DownloadTestResult | null>(null);
  const [s, setS] = useState({
    searchProvider: initial.searchProvider,
    prowlarrUrl: initial.prowlarrUrl,
    jackettUrl: initial.jackettUrl,
    torrentClient: initial.torrentClient,
    organize: initial.organize,
    qbitUrl: initial.qbitUrl,
    qbitUsername: initial.qbitUsername,
    qbitCategory: initial.qbitCategory,
    moviesPath: initial.moviesPath,
    showsPath: initial.showsPath,
    remotePathPrefix: initial.remotePathPrefix,
    localPathPrefix: initial.localPathPrefix,
  });
  const [searchKey, setSearchKey] = useState('');
  const [qbitPassword, setQbitPassword] = useState('');
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => setS((p) => ({ ...p, [k]: v }));
  const group = 'mb-6 divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1 px-4';
  const h = 'mb-2 text-sm font-semibold uppercase tracking-wide text-fg-2';
  const provider = SEARCH_PROVIDERS.find((x) => x.id === s.searchProvider) ?? SEARCH_PROVIDERS[0]!;
  const client = TORRENT_CLIENTS.find((x) => x.id === s.torrentClient) ?? TORRENT_CLIENTS[0]!;
  const jackett = s.searchProvider === 'jackett';
  const keySet = jackett ? initial.jackettApiKeySet : initial.prowlarrApiKeySet;
  const leaves = s.organize === 'leave' || !client.canOrganize;

  const patch = (): DownloadSettingsPatch => ({
    ...s,
    ...(searchKey.trim() ? (jackett ? { jackettApiKey: searchKey.trim() } : { prowlarrApiKey: searchKey.trim() }) : {}),
    ...(qbitPassword ? { qbitPassword } : {}),
  });

  const submit = (then?: () => void) =>
    save.mutate(patch(), {
      onSuccess: () => {
        setSearchKey('');
        setQbitPassword('');
        if (then) then();
        else toast({ title: 'Download settings saved', variant: 'success' });
      },
      onError: (err) =>
        toast({ title: 'Couldn’t save', description: errorMessage(err), variant: 'error' }),
    });

  const runTest = () =>
    submit(() =>
      test.mutate(undefined, {
        onSuccess: setResult,
        onError: (err) =>
          toast({ title: 'Couldn’t test', description: errorMessage(err), variant: 'error' }),
      }),
    );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h2 className={h}>Search</h2>
      <div className={group}>
        <SettingRow title="Search with" description="Finds releases across your indexers." htmlFor="dl-provider">
          <Select id="dl-provider" value={s.searchProvider} onChange={(e) => set('searchProvider', e.target.value as typeof s.searchProvider)} className="w-64">
            {SEARCH_PROVIDERS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow
          title="Address"
          description={`Where ${provider.label}’s web page opens, e.g. http://127.0.0.1:${provider.port}`}
          htmlFor="dl-prowlarr-url"
        >
          <input
            id="dl-prowlarr-url"
            className="field w-64"
            value={jackett ? s.jackettUrl : s.prowlarrUrl}
            onChange={(e) => set(jackett ? 'jackettUrl' : 'prowlarrUrl', e.target.value)}
            placeholder={`http://127.0.0.1:${provider.port}`}
          />
        </SettingRow>
        <SettingRow
          title="API key"
          description={
            keySet
              ? 'A key is set. Enter a new one to replace it.'
              : jackett
                ? 'Jackett’s dashboard, top right: API Key.'
                : 'Prowlarr → Settings → General → API Key.'
          }
          htmlFor="dl-prowlarr-key"
        >
          <input
            id="dl-prowlarr-key"
            className="field w-64 font-mono text-xs"
            type="password"
            autoComplete="off"
            value={searchKey}
            onChange={(e) => setSearchKey(e.target.value)}
            placeholder={keySet ? '••••••••' : ''}
          />
        </SettingRow>
      </div>

      <h2 className={h}>Torrent client</h2>
      <div className={group}>
        <SettingRow title="Download with" htmlFor="dl-client">
          <Select id="dl-client" value={s.torrentClient} onChange={(e) => set('torrentClient', e.target.value as typeof s.torrentClient)} className="w-64">
            {TORRENT_CLIENTS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow
          title="Web UI address"
          description={`${client.label}’s web interface (turn it on in its settings), e.g. http://127.0.0.1:${client.port}`}
          htmlFor="dl-qbit-url"
        >
          <input
            id="dl-qbit-url"
            className="field w-64"
            value={s.qbitUrl}
            onChange={(e) => set('qbitUrl', e.target.value)}
            placeholder={`http://127.0.0.1:${client.port}`}
          />
        </SettingRow>
        <SettingRow
          title="Sign-in"
          description={client.user ? `Leave empty if ${client.label} lets this computer in without a password.` : 'The web UI password.'}
          htmlFor={client.user ? 'dl-qbit-user' : 'dl-qbit-pass'}
        >
          <div className="flex flex-wrap gap-2">
            {client.user ? (
              <input
                id="dl-qbit-user"
                className="field w-36"
                autoComplete="off"
                placeholder="User name"
                value={s.qbitUsername}
                onChange={(e) => set('qbitUsername', e.target.value)}
              />
            ) : null}
            <input
              id="dl-qbit-pass"
              aria-label={`${client.label} password`}
              className="field w-36"
              type="password"
              autoComplete="new-password"
              placeholder={initial.qbitPasswordSet ? '••••••••' : 'Password'}
              value={qbitPassword}
              onChange={(e) => setQbitPassword(e.target.value)}
            />
          </div>
        </SettingRow>
        <SettingRow title="Category / label" description={`opex’s downloads get this ${s.torrentClient === 'qbittorrent' ? 'category' : 'label'}.`} htmlFor="dl-qbit-cat">
          <input
            id="dl-qbit-cat"
            className="field w-36"
            value={s.qbitCategory}
            onChange={(e) => set('qbitCategory', e.target.value)}
          />
        </SettingRow>
      </div>

      <h2 className={h}>Finished downloads</h2>
      <div className={group}>
        <SettingRow
          title="Rename and move into the library"
          description={
            client.canOrganize
              ? 'Recommended. opex names files “Title (Year)” and moves them into your library folders as they download. Off: they stay where the client saves them, which then has to be one of your library folders.'
              : `${client.label} can’t rename or move downloads, so they stay where it saves them. Make that folder one of your library folders.`
          }
        >
          <Switch
            label="Rename and move into the library"
            checked={!leaves}
            disabled={!client.canOrganize}
            onCheckedChange={(v) => set('organize', v ? 'rename' : 'leave')}
          />
        </SettingRow>
      </div>

      <h2 className={h}>Where downloads go</h2>
      <div className={group}>
        {leaves ? (
          <p className="py-3.5 text-sm text-fg-2">Downloads stay in {client.label}’s own download folder. Add that folder to a film or TV library so they show up.</p>
        ) : null}
        <SettingRow
          title="Films"
          description="New films get their own “Title (Year) {tmdb-id}” folder here."
          htmlFor="dl-movies"
        >
          <Select
            id="dl-movies"
            value={s.moviesPath}
            onChange={(e) => set('moviesPath', e.target.value)}
            className="w-64"
          >
            {initial.libraryPaths.movies.length ? null : (
              <option value="">Add a film library first</option>
            )}
            {initial.libraryPaths.movies.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow
          title="TV"
          description="New shows get a folder here; shows you already have keep theirs."
          htmlFor="dl-shows"
        >
          <Select
            id="dl-shows"
            value={s.showsPath}
            onChange={(e) => set('showsPath', e.target.value)}
            className="w-64"
          >
            {initial.libraryPaths.shows.length ? null : (
              <option value="">Add a TV library first</option>
            )}
            {initial.libraryPaths.shows.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow
          title="Path mapping"
          description="Only when qBittorrent sees the disk under another path than opex (opex in Docker, qBittorrent on the host). Leave empty otherwise."
          htmlFor="dl-remote"
        >
          <div className="flex flex-col gap-2">
            <input
              id="dl-remote"
              className="field w-64"
              placeholder="qBittorrent's path, e.g. F:\Media"
              value={s.remotePathPrefix}
              onChange={(e) => set('remotePathPrefix', e.target.value)}
            />
            <input
              aria-label="opex's path"
              className="field w-64"
              placeholder="opex's path, e.g. /media"
              value={s.localPathPrefix}
              onChange={(e) => set('localPathPrefix', e.target.value)}
            />
          </div>
        </SettingRow>
      </div>

      {result ? (
        <div
          className="mb-4 flex flex-col gap-1.5 rounded-lg border border-line-2 bg-bg-1 p-4"
          data-testid="download-test-result"
        >
          <TestLine {...result.prowlarr} />
          <TestLine {...result.qbit} />
        </div>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={runTest} loading={test.isPending} disabled={save.isPending}>
          Save and test
        </Button>
        <Button type="submit" variant="primary" loading={save.isPending && !test.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
