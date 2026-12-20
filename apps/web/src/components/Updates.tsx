/**
 * New versions of opex: the Settings → Overview "Updates" section, and the card on Home when one
 * is ready. On Windows the server downloads and checks it in the background; Restart and update
 * runs the installer silently, opex restarts and open pages reload. Linux and Docker installs get
 * the commands to run. Inside the desktop app, the app updates itself (for everyone).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUpCircle, Check, Copy, Download, ExternalLink, RefreshCw, X } from 'lucide-react';
import { getUpdateBridge, useDesktopUpdate } from '@/lib/desktopUpdate';
import { useEffect, useState } from 'react';
import type { UpdateInfo } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useMe } from '@/queries/auth';
import { Button, IconButton } from '@/components/ui/Button';
import { SettingRow, Switch } from '@/components/ui/Controls';
import { SettingCells, SettingsSection } from '@/components/ui/Settings';
import { safeHref } from '../lib/safeHref';

const KEY = ['admin', 'update'] as const;

export function useUpdateInfo(enabled = true) {
  return useQuery({
    queryKey: KEY,
    queryFn: () => api.get<UpdateInfo>('/api/admin/update'),
    enabled,
    staleTime: 10 * 60_000,
    // While installing, keep asking: the request fails while opex restarts, then the page reloads.
    refetchInterval: (q) => (q.state.data?.install.state === 'downloading' || q.state.data?.install.state === 'installing' ? 2000 : false),
  });
}

function useUpdateActions() {
  const qc = useQueryClient();
  const set = (i: UpdateInfo) => qc.setQueryData(KEY, i);
  const check = useMutation({
    mutationFn: () => api.post<UpdateInfo>('/api/admin/update/check'),
    onSuccess: (i) => {
      set(i);
      toast({ title: i.error ? 'Couldn’t check for updates' : i.available ? `opex ${i.latest} is out` : 'opex is up to date', description: i.error ?? undefined, variant: i.error ? 'error' : 'success' });
    },
    onError: (e) => toast({ title: 'Couldn’t check for updates', description: errorMessage(e), variant: 'error' }),
  });
  const install = useMutation({
    mutationFn: () => api.post<UpdateInfo>('/api/admin/update/install'),
    onSuccess: set,
    onError: (e) => toast({ title: 'Couldn’t install the update', description: errorMessage(e), variant: 'error' }),
  });
  return { check, install };
}

/** Once the installer runs, the server goes away and comes back on the new version: reload then. */
function useReloadWhenBack(info: UpdateInfo | undefined) {
  // The version being replaced, kept from the moment it starts installing: the new server answers
  // "idle" with its own version, which mustn't stop the wait before /api/health has been seen.
  const [from, setFrom] = useState<string | null>(null);
  const installing = info?.install.state === 'installing' ? info.current : null;
  if (installing && from === null) setFrom(installing);
  useEffect(() => {
    if (!from) return;
    const started = Date.now();
    const t = window.setInterval(() => {
      if (Date.now() - started > 10 * 60_000) return setFrom(null); // it never came back as a new version
      fetch('/api/health', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((h: { version?: string } | null) => {
          if (h?.version && h.version !== from) window.location.reload();
        })
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(t);
  }, [from]);
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-md border border-line-2 bg-bg-2 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">{text}</code>
      <IconButton
        size="sm"
        label={copied ? 'Copied' : 'Copy'}
        onClick={() => {
          void navigator.clipboard.writeText(text).catch(() => undefined);
          setCopied(true);
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </IconButton>
    </div>
  );
}

/** What to do to update, for this kind of install. */
function HowToUpdate({ info }: { info: UpdateInfo }) {
  const { install } = useUpdateActions();
  const busy = info.install.state === 'downloading' || info.install.state === 'installing';
  const label = { installing: 'Installing…', downloading: 'Downloading…', ready: 'Restart and update', idle: 'Download and install', error: 'Try again' }[info.install.state];
  if (info.kind === 'windows')
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<Download className="size-4" />} loading={busy || install.isPending} onClick={() => install.mutate()} data-testid="update-install">
            {label}
          </Button>
          {info.setupUrl ? (
            <a href={safeHref(info.setupUrl)} className="text-sm text-fg-2 hover:text-fg-0 hover:underline">
              Or download the installer
            </a>
          ) : null}
        </div>
        <p className="text-xs text-fg-2">
          {info.install.state === 'installing'
            ? 'opex closes, updates and starts again; this page reloads by itself.'
            : info.install.state === 'ready'
              ? `Downloaded and checked. Streams playing now stop while opex restarts (about a minute)${info.watching ? `: ${info.watching} watching now` : ''}.`
              : 'Streams playing now stop while opex restarts (about a minute).'}
        </p>
        {info.install.state === 'error' ? <p className="text-sm text-danger">{info.install.error}</p> : null}
      </div>
    );
  if (info.kind === 'docker')
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-sm text-fg-2">In the folder with your compose file:</p>
        <CopyLine text="docker compose pull && docker compose up -d" />
      </div>
    );
  if (info.kind === 'linux')
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-sm text-fg-2">Download the new tarball from the release page, unpack it, and run its installer (your data stays):</p>
        <CopyLine text="sudo ./install.sh" />
      </div>
    );
  return info.notesUrl ? (
    <a href={safeHref(info.notesUrl)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-accent-text hover:underline">
      Get it from the release page <ExternalLink className="size-3.5" />
    </a>
  ) : null;
}

/** Settings → Overview: the version, the latest release, and how updates happen. */
export function UpdatesSection({ checkOn, autoOn, onCheck, onAuto }: { checkOn: boolean; autoOn: boolean; onCheck: (v: boolean) => void; onAuto: (v: boolean) => void }) {
  const q = useUpdateInfo();
  const { check } = useUpdateActions();
  const info = q.data;
  useReloadWhenBack(info);
  return (
    <SettingsSection
      title="Updates"
      testId="updates"
      description={info ? `This is opex ${info.current}.` : undefined}
      action={
        <Button size="sm" icon={<RefreshCw className="size-4" />} loading={check.isPending} onClick={() => check.mutate()} data-testid="update-check">
          Check now
        </Button>
      }
    >
      {info?.available ? (
        <div className="flex flex-col gap-3 py-4" data-testid="update-available">
          <p className="flex items-center gap-2 text-base font-medium">
            <ArrowUpCircle className="size-5 text-accent-text" aria-hidden /> opex {info.latest} is out
            {info.notesUrl ? (
              <a href={safeHref(info.notesUrl)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-normal text-accent-text hover:underline">
                What’s new <ExternalLink className="size-3.5" />
              </a>
            ) : null}
          </p>
          {info.notes ? <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md bg-bg-2 p-3 font-sans text-sm text-fg-1">{info.notes}</pre> : null}
          <HowToUpdate info={info} />
        </div>
      ) : info ? (
        <p className="py-3.5 text-sm text-fg-2">
          {info.error ? `The last check didn’t work: ${info.error}.` : info.checkedAt ? 'You have the latest version.' : 'Not checked yet.'}
          {info.checkedAt ? ` Checked ${new Date(info.checkedAt).toLocaleString()}.` : ''}
        </p>
      ) : null}
      <SettingCells>
        <SettingRow title="Check for updates" description="Asks GitHub once a day. Nothing about you or your library is sent.">
          <Switch label="Check for updates" checked={checkOn} onCheckedChange={onCheck} />
        </SettingRow>
        {info?.kind === 'windows' ? (
          <SettingRow title="Install updates automatically" description="New versions always download by themselves. With this on they also install at night (2–5am) when nobody is watching; otherwise you choose when, from Home.">
            <Switch label="Install updates automatically" checked={autoOn} disabled={!checkOn} onCheckedChange={onAuto} />
          </SettingRow>
        ) : null}
      </SettingCells>
    </SettingsSection>
  );
}

const laterKey = (v: string) => `opex.update-later.${v}`;
const LATER_MS = 3 * 24 * 60 * 60 * 1000;

function putOffRecently(version: string): boolean {
  try {
    const t = Number(localStorage.getItem(laterKey(version)));
    return !!t && Date.now() - t < LATER_MS;
  } catch {
    return false;
  }
}

/**
 * Home: "opex X is ready. Restart to update." Inside the desktop app it's the app's own update
 * (anyone: it closes opex, updates it and opens the Player again). Otherwise admins see the
 * server's: on Windows it's already downloaded and runs when they choose; Linux and Docker are
 * pointed at the instructions. Never in the player.
 */
export function HomeUpdateCard() {
  const me = useMe();
  const admin = !!me.data?.isAdmin;
  const desktop = useDesktopUpdate();
  const q = useUpdateInfo(admin);
  const { install, check } = useUpdateActions();
  const navigate = useNavigate();
  const [later, setLater] = useState<string | null>(null);
  const [desktopInstalling, setDesktopInstalling] = useState(false);
  const info = q.data;
  useReloadWhenBack(info);

  const desktopReady = desktop && (desktop.state === 'ready' || desktop.state === 'installing') && desktop.latest ? desktop : null;
  const server = !desktopReady && admin && info?.available && info.latest ? info : null;
  const version = desktopReady?.latest ?? server?.latest ?? null;
  if (!version) return null;
  if (server && server.kind === 'windows' && (server.install.state === 'downloading' || server.install.state === 'idle')) return null;
  const busy = desktopInstalling || desktopReady?.state === 'installing' || server?.install.state === 'installing';
  if (!busy && (later === version || putOffRecently(version))) return null;
  const notesUrl = desktopReady?.notesUrl ?? server?.notesUrl ?? null;
  const restartable = !!desktopReady || server?.kind === 'windows';
  const watching = server?.watching ?? 0;
  const failed = !busy && server?.install.state === 'error';

  const putOff = () => {
    try {
      localStorage.setItem(laterKey(version), String(Date.now()));
    } catch {
      /* shows again next visit */
    }
    setLater(version);
  };
  const restart = () => {
    if (desktopReady) {
      const bridge = getUpdateBridge();
      if (!bridge) return;
      setDesktopInstalling(true);
      bridge.install().catch((e: unknown) => {
        setDesktopInstalling(false);
        toast({ title: 'Couldn’t update', description: errorMessage(e), variant: 'error' });
      });
    } else if (failed) check.mutate(); // download it again; "Restart and update" comes back once it's ready
    else install.mutate();
  };

  return (
    <section className="page-x mb-6" aria-label="Update" data-testid="home-update">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-accent/30 bg-accent-soft px-4 py-3.5">
        <ArrowUpCircle className="size-6 shrink-0 text-accent-text" aria-hidden />
        {/* At least 12rem of text, so on a phone the buttons go under it rather than squeezing it. */}
        <div className="min-w-48 flex-1">
          <p className="text-sm font-semibold">{failed ? `opex ${version} couldn’t be downloaded` : restartable ? `opex ${version} is ready` : `opex ${version} is out`}</p>
          <p className="text-xs text-fg-1">
            {busy
              ? 'Updating: opex closes for a moment and opens again by itself.'
              : failed
                ? 'Nothing has changed: this version of opex keeps running.'
                : restartable
                ? watching > 0
                  ? `Restart to update. ${watching === 1 ? '1 person is' : `${watching} people are`} watching: their stream stops for about a minute.`
                  : 'Restart to update. opex closes for about a minute and opens again where you were.'
                : 'See Settings for how to update this install.'}
          </p>
          {server?.install.state === 'error' ? <p className="mt-1 text-xs text-danger">{server.install.error}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {notesUrl ? (
            <a href={safeHref(notesUrl)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 px-2 text-sm font-medium text-accent-text hover:underline">
              What’s new <ExternalLink className="size-3.5" />
            </a>
          ) : null}
          {restartable ? (
            <Button size="sm" variant="primary" icon={<RefreshCw className="size-4" />} loading={busy || install.isPending || check.isPending} onClick={restart} data-testid="update-restart">
              {failed ? 'Try again' : 'Restart and update'}
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={() => void navigate({ to: '/settings', search: { section: 'overview' } })}>
              How to update
            </Button>
          )}
          {busy ? null : (
            <IconButton label="Not now" size="sm" onClick={putOff}>
              <X className="size-4" />
            </IconButton>
          )}
        </div>
      </div>
    </section>
  );
}
