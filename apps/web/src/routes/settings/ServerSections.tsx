/**
 * The server sections of Settings (admins only). Loaded on demand, so members never download
 * the admin panels. The settings forms here share one draft (serverDraft.tsx) and its save bar.
 */
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { QUALITY_OPTIONS, addressReach, type ServerSettings } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { Button } from '@/components/ui/Button';
import { Select, SettingRow, Switch } from '@/components/ui/Controls';
import { SecretStatus, SettingCells, SettingsSection, SplitRow } from '@/components/ui/Settings';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { MissingSubtitlesPanel } from '@/components/subtitles/MissingSubtitlesPanel';
import { Attention, Dashboard, Libraries, Logs, ImportHistorySection, useRunAdminAction } from '@/routes/admin/AdminPanels';
import { DownloadsPanel } from '@/routes/admin/DownloadsPanel';
import { RemoteAccess } from '@/routes/admin/RemoteAccess';
import { SharingPanel } from '@/routes/admin/SharingPanel';
import { StorageSection } from '@/routes/admin/StorageSection';
import { UsersPanel } from '@/routes/admin/UsersPanel';
import { UpdatesSection } from '@/components/Updates';
import { BackupsSection } from '@/routes/admin/BackupsSection';
import { UsageSection } from '@/routes/admin/UsageSection';
import { IntrosSection } from '@/routes/admin/IntrosSection';
import { useServerDraft, type ServerDraft } from './serverDraft';
import type { ServerSectionId } from './sections';

export function ServerSection({ id }: { id: ServerSectionId }) {
  switch (id) {
    case 'overview':
      return (
        <>
          <WithDraft
            render={(d) => (
              <UpdatesSection
                checkOn={d.s.updateCheck}
                autoOn={d.s.autoUpdate}
                onCheck={(v) => d.set('updateCheck', v)}
                onAuto={(v) => d.set('autoUpdate', v)}
              />
            )}
          />
          <Dashboard />
        </>
      );
    case 'libraries':
      return (
        <>
          <Libraries />
          <WithDraft render={(d) => <LibraryMetadata d={d} />} />
          <ImportHistorySection />
        </>
      );
    case 'users':
      return <UsersPanel />;
    case 'sharing':
      return <SharingPanel />;
    case 'attention':
      return <Attention />;
    case 'downloads':
      return <DownloadsPanel />;
    case 'transcoding':
      return <WithDraft render={(d) => <Transcoding d={d} />} />;
    case 'intros':
      return <IntrosSection />;
    case 'opensubtitles':
      return <WithDraft render={(d) => <OpenSubtitles d={d} />} />;
    case 'remote':
      return <WithDraft render={(d) => <RemoteSecurity d={d} />} />;
    case 'backups':
      return <WithDraft render={(d) => <BackupsSection d={d} />} />;
    case 'usage':
      return <UsageSection />;
    case 'logs':
      return (
        <SettingsSection title="Server log" description="Newest at the bottom. Pick a level to see less, or filter by any word." bare>
          <Logs />
        </SettingsSection>
      );
  }
}

function WithDraft({ render }: { render: (d: ServerDraft) => React.ReactNode }) {
  const { query, draft } = useServerDraft();
  if (draft) return <>{render(draft)}</>;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <Skeleton className="h-96" />;
}

function Transcoding({ d }: { d: ServerDraft }) {
  const { s, set, num } = d;
  return (
    <>
      <SettingsSection
        title="Encoding"
        description="How opex converts a video when a device can’t play the file as it is."
      >
        <SettingCells>
          <SettingRow title="Hardware acceleration" description="Uses the graphics card (NVENC/NVDEC), falling back to the CPU.">
            <Switch
              label="Hardware acceleration"
              checked={s.hardwareAcceleration}
              onCheckedChange={(v) => set('hardwareAcceleration', v)}
            />
          </SettingRow>
          <SettingRow title="Encoder preset" description="Speed or quality." htmlFor="st-preset">
            <Select
              id="st-preset"
              value={s.encoderPreset}
              onChange={(e) => set('encoderPreset', e.target.value as ServerSettings['encoderPreset'])}
              className="w-36"
            >
              <option value="fast">Fast</option>
              <option value="balanced">Balanced</option>
              <option value="quality">Quality</option>
            </Select>
          </SettingRow>
        </SettingCells>
        <SettingCells>
          <SettingRow
            title="Enable HDR tone mapping"
            description={
              s.hdrToneMapping
                ? 'Converts HDR to SDR for screens that can’t show HDR, so colours and brightness look right.'
                : 'Off: HDR is sent as it is. Right on HDR screens, washed out on normal ones. Downloads are still converted.'
            }
            htmlFor="st-hdr-tm"
          >
            <Switch id="st-hdr-tm" label="Enable HDR tone mapping" checked={s.hdrToneMapping} onCheckedChange={(v) => set('hdrToneMapping', v)} />
          </SettingRow>
          <SettingRow title="Tone-mapping algorithm" description="How bright HDR is squeezed into SDR. BT.2390 suits most films." htmlFor="st-tm">
            <Select
              id="st-tm"
              value={s.toneMapping}
              disabled={!s.hdrToneMapping}
              onChange={(e) => set('toneMapping', e.target.value as ServerSettings['toneMapping'])}
              className="w-36"
            >
              <option value="bt2390">BT.2390</option>
              <option value="hable">Hable</option>
              <option value="mobius">Möbius</option>
              <option value="reinhard">Reinhard</option>
              <option value="linear">Linear</option>
              <option value="gamma">Gamma</option>
              <option value="clip">Clip</option>
            </Select>
          </SettingRow>
        </SettingCells>
      </SettingsSection>

      <SettingsSection title="Streams" description="How many people can watch a converted stream at once, and what quality viewers away from home start at.">
        <SettingCells>
          <SettingRow title="Max simultaneous transcodes" htmlFor="st-max">
            <input id="st-max" {...num('maxTranscodes', 1, 16)} />
          </SettingRow>
          <SettingRow title="Default remote quality" htmlFor="st-q">
            <Select
              id="st-q"
              value={s.defaultRemoteQuality}
              onChange={(e) =>
                set('defaultRemoteQuality', e.target.value as ServerSettings['defaultRemoteQuality'])
              }
              className="w-36"
            >
              {QUALITY_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </Select>
          </SettingRow>
        </SettingCells>
      </SettingsSection>

      <SettingsSection title="Background work" description="Jobs that run after a scan, reading each new file once.">
        <SettingCells>
          <SettingRow title="Trickplay thumbnails" description="Previews on the seek bar.">
            <Switch label="Trickplay thumbnails" checked={s.trickplay} onCheckedChange={(v) => set('trickplay', v)} />
          </SettingRow>
          <SettingRow title="Thumbnail every (seconds)" htmlFor="st-ti">
            <input id="st-ti" {...num('trickplayIntervalS', 2, 60)} />
          </SettingRow>
        </SettingCells>
        <SettingRow
          title="Find TV intros"
          description={
            <>
              For “Skip intro” and “Skip credits”: uses intro chapters, or the sound and picture neighbouring episodes share. See what was found, and fix it, in{' '}
              <Link to="/settings" search={{ section: 'intros' }} className="text-accent hover:underline">
                Intros &amp; credits
              </Link>
              .
            </>
          }
        >
          <Switch label="Find TV intros" checked={s.introDetection} onCheckedChange={(v) => set('introDetection', v)} />
        </SettingRow>
        <SettingRow
          title="Find intros and credits by"
          htmlFor="st-ik"
          description="What neighbouring episodes are compared on. One alone reads less of each file; both find the most. Markers already found are kept."
        >
          <Select
            id="st-ik"
            className="w-44"
            disabled={!s.introDetection}
            value={introKinds(s)}
            onChange={(e) => {
              const v = e.target.value as IntroKinds;
              set('introSound', v !== 'picture');
              set('introPicture', v !== 'sound');
            }}
          >
            <option value="both">Sound + picture</option>
            <option value="sound">Sound only</option>
            <option value="picture">Picture only</option>
          </Select>
        </SettingRow>
        <SettingRow
          title="Check subtitle timing"
          description="Lines subtitle files up with the speech in the background. Ones that are out of time show in Needs attention, with the fix ready to apply."
        >
          <Switch label="Check subtitle timing" checked={s.subtitleCheck} onCheckedChange={(v) => set('subtitleCheck', v)} />
        </SettingRow>
        <SettingRow
          title="Check files"
          description="Looks for damaged video files: blank stretches from a download that didn’t finish, and pictures that are black or won’t decode (one checked a minute). Slow and gentle: a few files at a time, paused while anyone watches. What it finds shows in Needs attention."
        >
          <Switch label="Check files" checked={s.fileCheck} onCheckedChange={(v) => set('fileCheck', v)} />
        </SettingRow>
        <SettingRow
          title="Background jobs at once"
          htmlFor="st-bj"
          description="Thumbnails, intros and credits each read whole files. More at once finishes sooner when your media is on several drives or an SSD; one drive gets busier."
        >
          <input id="st-bj" {...num('backgroundJobs', 1, 8)} />
        </SettingRow>
      </SettingsSection>
    </>
  );
}

function LibraryMetadata({ d }: { d: ServerDraft }) {
  const { s, set, num, initial } = d;
  return (
    <>
      <SettingsSection title="Scanning" description="When opex looks for new and changed files.">
        <SettingCells>
          <SettingRow title="Nightly scan time" htmlFor="st-scan">
            <input
              id="st-scan"
              type="time"
              className="field w-32"
              value={s.scanTime}
              onChange={(e) => set('scanTime', e.target.value)}
            />
          </SettingRow>
          <SettingRow title="Watch folders for changes" description="Pick up new files straight away.">
            <Switch label="Watch folders" checked={s.watchFilesystem} onCheckedChange={(v) => set('watchFilesystem', v)} />
          </SettingRow>
        </SettingCells>
      </SettingsSection>

      <SettingsSection title="Watched" description="For everyone on this server.">
        <SettingRow
          title="Mark watched at (%)"
          description="How far into a film or episode it counts as watched and leaves Continue watching."
          htmlFor="st-mw"
        >
          <input id="st-mw" {...num('markWatchedPercent', 50, 100)} />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Metadata" description="Titles, artwork and descriptions come from TMDB.">
        <SettingCells>
          <SettingRow title="Language" description="e.g. en-GB" htmlFor="st-ml">
            <input
              id="st-ml"
              className="field w-28"
              value={s.metadataLanguage}
              onChange={(e) => set('metadataLanguage', e.target.value)}
            />
          </SettingRow>
          <SettingRow title="Region" description="Used for certifications." htmlFor="st-mr">
            <input
              id="st-mr"
              className="field w-20 uppercase"
              maxLength={2}
              value={s.metadataRegion}
              onChange={(e) => set('metadataRegion', e.target.value.toUpperCase())}
            />
          </SettingRow>
        </SettingCells>
        <SplitRow
          title="TMDB API key"
          description={
            <SecretStatus set={initial.tmdbApiKeySet} setText="A key is set." unsetText="No key set: matching is off." />
          }
          htmlFor="st-tmdb"
        >
          <input
            id="st-tmdb"
            className="field w-full font-mono text-xs"
            type="password"
            autoComplete="off"
            value={d.tmdbKey}
            onChange={(e) => d.setTmdbKey(e.target.value)}
            placeholder={initial.tmdbApiKeySet ? '••••••••' : ''}
          />
        </SplitRow>
        <SettingRow
          title="Anime from AniList"
          description="Finds anime TMDB doesn't know by name (romaji titles, a season in parts) and puts episode numbers that TMDB counts differently right, like “Show - 112”. Uses AniList and the anime-lists ID mapping, both free."
        >
          <Switch label="Anime from AniList" checked={s.animeMetadata} onCheckedChange={(v) => set('animeMetadata', v)} />
        </SettingRow>
      </SettingsSection>

      <StorageSection>
        <SettingRow
          title="Cache limit (GB)"
          description="Room for converted streams. Past it, the ones nobody is watching are cleared, oldest first."
          htmlFor="st-cache"
        >
          <input id="st-cache" {...d.num('cacheLimitGb', 1, 2000)} />
        </SettingRow>
      </StorageSection>
    </>
  );
}

function OpenSubtitles({ d }: { d: ServerDraft }) {
  const { s, set, initial, os, setOs } = d;
  const { action, run } = useRunAdminAction();
  const [missingOpen, setMissingOpen] = useState(false);
  const testOs = useMutation({
    mutationFn: () => api.post<{ ok: true; remaining: number | null }>('/api/admin/opensubtitles/test'),
  });
  const ready = initial.openSubtitlesApiKeySet;
  return (
    <>
      <SettingsSection
        title="Account"
        description="A free API key from opensubtitles.com (API consumers). An account is optional: it raises the daily downloads from about 5 to 20."
      >
        <SplitRow
          title="API key"
          description={<SecretStatus set={ready} setText="A key is set." unsetText="No key set: subtitle downloads are off." />}
          htmlFor="st-os-key"
        >
          <input
            id="st-os-key"
            className="field w-full font-mono text-xs"
            type="password"
            autoComplete="off"
            value={os.apiKey}
            onChange={(e) => setOs({ ...os, apiKey: e.target.value })}
            placeholder={ready ? '••••••••' : ''}
          />
        </SplitRow>
        <SettingCells>
          <SettingRow title="Username" description="Optional." htmlFor="st-os-user">
            <input
              id="st-os-user"
              className="field w-40"
              autoComplete="off"
              value={os.username}
              onChange={(e) => setOs({ ...os, username: e.target.value })}
            />
          </SettingRow>
          <SettingRow
            title="Password"
            description={
              <SecretStatus set={initial.openSubtitlesPasswordSet} setText="A password is set." unsetText="Optional." />
            }
            htmlFor="st-os-pass"
          >
            <input
              id="st-os-pass"
              className="field w-40"
              type="password"
              autoComplete="new-password"
              placeholder={initial.openSubtitlesPasswordSet ? '••••••••' : ''}
              value={os.password}
              onChange={(e) => setOs({ ...os, password: e.target.value })}
            />
          </SettingRow>
        </SettingCells>
      </SettingsSection>

      <SettingsSection title="What to fetch" description="Which subtitles opex picks when it downloads them.">
        <SettingRow title="Languages" description="Two-letter codes, in order of preference, e.g. en,fr" htmlFor="st-os-langs">
          <input
            id="st-os-langs"
            className="field w-32"
            value={s.subtitleLanguages}
            onChange={(e) => set('subtitleLanguages', e.target.value)}
          />
        </SettingRow>
        <SettingCells>
          <SettingRow title="Format" htmlFor="st-os-fmt">
            <Select
              id="st-os-fmt"
              value={s.subtitleFormat}
              onChange={(e) => set('subtitleFormat', e.target.value as ServerSettings['subtitleFormat'])}
              className="w-36"
            >
              <option value="srt">SRT</option>
              <option value="webvtt">WebVTT</option>
            </Select>
          </SettingRow>
          <SettingRow title="Hearing impaired (SDH)" htmlFor="st-os-hi">
            <Select
              id="st-os-hi"
              value={s.subtitleHearingImpaired}
              onChange={(e) =>
                set('subtitleHearingImpaired', e.target.value as ServerSettings['subtitleHearingImpaired'])
              }
              className="w-36"
            >
              <option value="include">Allow</option>
              <option value="exclude">Avoid</option>
              <option value="only">Only SDH</option>
            </Select>
          </SettingRow>
        </SettingCells>
        <SettingRow title="Download for new files" description="Fetch missing subtitles automatically when files are added.">
          <Switch
            label="Download subtitles for new files"
            checked={s.subtitleAutoDownload}
            onCheckedChange={(v) => set('subtitleAutoDownload', v)}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Missing subtitles"
        description={
          <>
            Find missing lists what OpenSubtitles has so you pick; Download all takes the most downloaded of each.
            <span className="mt-1 block">
              {d.changes > 0 ? 'Save your changes first.' : ready ? 'Uses the saved key.' : 'Add an API key first.'}
            </span>
          </>
        }
        bare
      >
        {/* Just the buttons, no card around them. */}
        <div className="flex flex-wrap items-center gap-2 xl:pt-2">
            <Button
              size="sm"
              disabled={!ready}
              loading={testOs.isPending}
              onClick={() =>
                testOs.mutate(undefined, {
                  onSuccess: (r) =>
                    toast({
                      title: 'OpenSubtitles works',
                      description: r.remaining != null ? `${r.remaining} downloads left today` : 'Signed in without an account',
                      variant: 'success',
                    }),
                  onError: (e) => toast({ title: 'OpenSubtitles failed', description: errorMessage(e), variant: 'error' }),
                })
              }
            >
              Test
            </Button>
            <Button
              size="sm"
              disabled={!ready}
              loading={action.isPending}
              onClick={() => run('post', '/api/admin/subtitles/download-missing', 'Queued', 'subtitle downloads')}
            >
              Download all missing
            </Button>
            <Button
              size="sm"
              variant="primary"
              data-testid="find-missing-subtitles"
              disabled={!ready}
              onClick={() => setMissingOpen(true)}
            >
              Find missing…
            </Button>
        </div>
        <MissingSubtitlesPanel open={missingOpen} onOpenChange={setMissingOpen} />
      </SettingsSection>
    </>
  );
}

/** What the address field will do: used, ignored (only works here), or not an address. */
function PublicUrlHint({ value }: { value: string }) {
  if (!value) return <>Empty: the Tailscale address above, when it’s on (people on your Tailscale network).</>;
  const reach = addressReach(value);
  if (!reach) return <span className="text-danger">Start with https:// (or http://).</span>;
  if (reach === 'local') return <span className="text-warning">That address only works on this computer or its network, so links won’t use it.</span>;
  if (reach === 'tailnet') return <>A Tailscale address: only people on your Tailscale network can open links to it.</>;
  return <>Links opex hands out use this address.</>;
}

function RemoteSecurity({ d }: { d: ServerDraft }) {
  const { s, set } = d;
  return (
    <>
      <SettingsSection
        title="Reach opex from anywhere"
        description="Tailscale gives this server a private https address that only your own devices can open."
        bare
      >
        <RemoteAccess />
      </SettingsSection>
      <SettingsSection
        title="Friends on other networks"
        description="Links opex hands out, such as Watch together rooms, need an address the other person can open. The address you use at home (127.0.0.1, 192.168…) only works here."
      >
        <SplitRow title="Your own address" htmlFor="st-public-url" description={<PublicUrlHint value={s.publicUrl} />}>
          <input
            id="st-public-url"
            type="url"
            inputMode="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://opex.example.com"
            className="field w-full"
            value={s.publicUrl}
            onChange={(e) => set('publicUrl', e.target.value.trim())}
          />
        </SplitRow>
        <div className="py-3 text-sm text-fg-2" data-testid="remote-options">
          <p className="font-medium text-fg-1">Three ways to give friends an address</p>
          <ul className="mt-1.5 flex list-disc flex-col gap-1.5 pl-5">
            <li>
              <span className="text-fg-1">Tailscale sharing:</span> share this computer with them in Tailscale. They install Tailscale and open your private
              address above. Nothing is public; leave this field empty.
            </li>
            <li>
              <span className="text-fg-1">Tailscale Funnel:</span> a public https address, no app for them to install. Anyone with the address reaches your
              sign-in page, so give everyone a strong password. Turn Funnel on in Tailscale, then enter its address here.
            </li>
            <li>
              <span className="text-fg-1">Your own domain:</span> a reverse proxy (Caddy, nginx, a Cloudflare Tunnel) in front of opex. Enter its address here.
            </li>
          </ul>
        </div>
      </SettingsSection>
      <SettingsSection title="Sign-in" description="How people prove who they are.">
        <SettingRow
          title="Trust Tailscale identity headers"
          description="Passwordless sign-in through tailscale serve. The account’s username must be the person’s whole Tailscale login (e.g. alex@github). Off by default."
        >
          <Switch
            label="Trust Tailscale headers"
            checked={s.trustTailscaleHeaders}
            onCheckedChange={(v) => set('trustTailscaleHeaders', v)}
          />
        </SettingRow>
      </SettingsSection>
    </>
  );
}

type IntroKinds = 'both' | 'sound' | 'picture';
/** The two intro switches as one choice: one of them always stays on. */
function introKinds(s: Pick<ServerSettings, 'introSound' | 'introPicture'>): IntroKinds {
  if (s.introSound && !s.introPicture) return 'sound';
  if (s.introPicture && !s.introSound) return 'picture';
  return 'both';
}
