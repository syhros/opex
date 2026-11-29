/**
 * Settings → Downloads: every download, then release search (Prowlarr / Jackett), the torrent
 * client and where finished files go. Changes wait for the page's save bar (downloadsDraft).
 */
import { useState } from 'react';
import type { DownloadTestResult } from '@opex/shared';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, XCircle } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useDownloads, useDownloadSettings, useTestDownloads } from '@/queries/downloads';
import { DownloadCard } from '@/components/downloads/DownloadStatus';
import { Button } from '@/components/ui/Button';
import { Select, SettingRow, Switch } from '@/components/ui/Controls';
import { SettingCells, SettingsSection } from '@/components/ui/Settings';
import { SEARCH_PROVIDERS, TORRENT_CLIENTS } from '@opex/shared';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States';
import { useDownloadsDraft, type DownloadsDraft } from '@/routes/settings/downloadsDraft';

export function DownloadsPanel() {
  const q = useDownloadSettings();
  const d = useDownloadsDraft();
  return (
    <>
      <DownloadList />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : d ? (
        <DownloadSettingsForm d={d} />
      ) : (
        <Skeleton className="h-96" />
      )}
    </>
  );
}

function DownloadList() {
  const q = useDownloads();
  return (
    <SettingsSection title="Downloads" description="What opex has sent to the torrent client." bare>
      {q.isPending ? (
        <Skeleton className="h-24" />
      ) : !q.data?.length ? (
        <EmptyState title="Nothing downloading">
          Open a film or show (or search for one) and use “Search for” to pick a release.
        </EmptyState>
      ) : (
        // A grid that scrolls on its own, so a long history doesn't push the settings away.
        <ul
          className="grid max-h-[28rem] grid-cols-1 content-start gap-3 overflow-y-auto overscroll-contain pr-1 md:grid-cols-2 2xl:grid-cols-3"
          data-testid="admin-downloads"
        >
          {q.data.map((d) => (
            <li key={d.id} className="min-w-0">
              <p className="mb-1 truncate text-sm font-medium">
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
    </SettingsSection>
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

function DownloadSettingsForm({ d }: { d: DownloadsDraft }) {
  const { initial, s, set, searchKey, setSearchKey, qbitPassword, setQbitPassword } = d;
  const test = useTestDownloads();
  const [result, setResult] = useState<DownloadTestResult | null>(null);
  const provider = SEARCH_PROVIDERS.find((x) => x.id === s.searchProvider) ?? SEARCH_PROVIDERS[0]!;
  const client = TORRENT_CLIENTS.find((x) => x.id === s.torrentClient) ?? TORRENT_CLIENTS[0]!;
  const jackett = s.searchProvider === 'jackett';
  const keySet = jackett ? initial.jackettApiKeySet : initial.prowlarrApiKeySet;
  const leaves = s.organize === 'leave' || !client.canOrganize;
  const qbit = s.torrentClient === 'qbittorrent';

  const runTest = () =>
    d.save(() =>
      test.mutate(undefined, {
        onSuccess: setResult,
        onError: (err) =>
          toast({ title: 'Couldn’t test', description: errorMessage(err), variant: 'error' }),
      }),
    );

  const password = (
    <SettingRow
      title="Password"
      description={
        client.user
          ? `Leave empty if ${client.label} lets this computer in without one.`
          : 'The web UI password.'
      }
      htmlFor="dl-qbit-pass"
    >
      <input
        id="dl-qbit-pass"
        className="field w-40"
        type="password"
        autoComplete="new-password"
        placeholder={initial.qbitPasswordSet ? '••••••••' : ''}
        value={qbitPassword}
        onChange={(e) => setQbitPassword(e.target.value)}
      />
    </SettingRow>
  );

  return (
    <>
      <SettingsSection title="Search" description="Where opex looks for releases.">
        <SettingRow
          title="Search with"
          description="Finds releases across your indexers."
          htmlFor="dl-provider"
        >
          <Select
            id="dl-provider"
            value={s.searchProvider}
            onChange={(e) => set('searchProvider', e.target.value as typeof s.searchProvider)}
            className="w-48"
          >
            {SEARCH_PROVIDERS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingCells>
          <SettingRow
            title="Address"
            description={`Where ${provider.label}’s web page opens.`}
            htmlFor="dl-prowlarr-url"
          >
            <input
              id="dl-prowlarr-url"
              className="field w-56"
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
              className="field w-56 font-mono text-xs"
              type="password"
              autoComplete="off"
              value={searchKey}
              onChange={(e) => setSearchKey(e.target.value)}
              placeholder={keySet ? '••••••••' : ''}
            />
          </SettingRow>
        </SettingCells>
      </SettingsSection>

      <SettingsSection title="Torrent client" description="The app that downloads what you pick.">
        <SettingCells>
          <SettingRow title="Download with" htmlFor="dl-client">
            <Select
              id="dl-client"
              value={s.torrentClient}
              onChange={(e) => set('torrentClient', e.target.value as typeof s.torrentClient)}
              className="w-48"
            >
              {TORRENT_CLIENTS.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow
            title={qbit ? 'Category' : 'Label'}
            description={`opex’s downloads get this ${qbit ? 'category' : 'label'}.`}
            htmlFor="dl-qbit-cat"
          >
            <input
              id="dl-qbit-cat"
              className="field w-40"
              value={s.qbitCategory}
              onChange={(e) => set('qbitCategory', e.target.value)}
            />
          </SettingRow>
        </SettingCells>
        <SettingRow
          title="Web UI address"
          description={`${client.label}’s web interface; turn it on in its settings.`}
          htmlFor="dl-qbit-url"
        >
          <input
            id="dl-qbit-url"
            className="field w-56"
            value={s.qbitUrl}
            onChange={(e) => set('qbitUrl', e.target.value)}
            placeholder={`http://127.0.0.1:${client.port}`}
          />
        </SettingRow>
        {client.user ? (
          <SettingCells>
            <SettingRow title="User name" htmlFor="dl-qbit-user">
              <input
                id="dl-qbit-user"
                className="field w-40"
                autoComplete="off"
                value={s.qbitUsername}
                onChange={(e) => set('qbitUsername', e.target.value)}
              />
            </SettingRow>
            {password}
          </SettingCells>
        ) : (
          password
        )}
      </SettingsSection>

      <SettingsSection
        title="Finished downloads"
        description="What happens to a download once it’s done, and where it goes."
      >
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
        {leaves ? (
          <p className="py-3.5 text-sm text-fg-2">
            Downloads stay in {client.label}’s own download folder. Add that folder to a film or TV
            library so they show up.
          </p>
        ) : null}
        <SettingCells>
          <SettingRow
            title="Films"
            description="Each new film gets its own folder here."
            htmlFor="dl-movies"
          >
            <Select
              id="dl-movies"
              value={s.moviesPath}
              onChange={(e) => set('moviesPath', e.target.value)}
              className="w-56"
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
            description="New shows get a folder here; shows you have keep theirs."
            htmlFor="dl-shows"
          >
            <Select
              id="dl-shows"
              value={s.showsPath}
              onChange={(e) => set('showsPath', e.target.value)}
              className="w-56"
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
        </SettingCells>
        <SettingRow
          title="Path mapping"
          description={`Only when ${client.label} sees the disk under another path than opex (opex in Docker, ${client.label} on the host). Leave empty otherwise.`}
          htmlFor="dl-remote"
        >
          <div className="flex flex-wrap gap-2">
            <input
              id="dl-remote"
              className="field w-56"
              placeholder={`${client.label}’s path, e.g. D:\\Media`}
              value={s.remotePathPrefix}
              onChange={(e) => set('remotePathPrefix', e.target.value)}
            />
            <input
              aria-label="opex’s path"
              className="field w-56"
              placeholder="opex’s path, e.g. /media"
              value={s.localPathPrefix}
              onChange={(e) => set('localPathPrefix', e.target.value)}
            />
          </div>
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Check"
        description="Saves your changes, then checks opex can reach the search and the torrent client."
      >
        <div className="flex flex-col gap-3 py-3.5">
          <div>
            <Button size="sm" onClick={runTest} loading={d.saving || test.isPending}>
              Save and test
            </Button>
          </div>
          {result ? (
            <div className="flex flex-col gap-1.5" data-testid="download-test-result">
              <TestLine {...result.prowlarr} />
              <TestLine {...result.qbit} />
            </div>
          ) : null}
        </div>
      </SettingsSection>
    </>
  );
}
