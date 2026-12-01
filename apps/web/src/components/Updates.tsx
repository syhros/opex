/**
 * New versions of opex: the Settings → Overview "Updates" section, and the banner admins see
 * anywhere in the app when one is out. On Windows, Install update downloads it, checks it and
 * runs the installer silently; opex restarts and open pages reload. Linux and Docker installs
 * get the commands to run.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { ArrowUpCircle, Check, Copy, Download, ExternalLink, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { UpdateInfo } from '@opex/shared';
import { api, errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useMe } from '@/queries/auth';
import { Button, IconButton } from '@/components/ui/Button';
import { SettingRow, Switch } from '@/components/ui/Controls';
import { SettingCells, SettingsSection } from '@/components/ui/Settings';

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
  const state = info?.install.state;
  const from = info?.current;
  useEffect(() => {
    if (state !== 'installing' || !from) return;
    const t = window.setInterval(() => {
      fetch('/api/health', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((h: { version?: string } | null) => {
          if (h?.version && h.version !== from) window.location.reload();
        })
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(t);
  }, [state, from]);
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
  if (info.kind === 'windows')
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<Download className="size-4" />} loading={busy || install.isPending} onClick={() => install.mutate()} data-testid="update-install">
            {info.install.state === 'installing' ? 'Installing…' : info.install.state === 'downloading' ? 'Downloading…' : 'Install update'}
          </Button>
          {info.setupUrl ? (
            <a href={info.setupUrl} className="text-sm text-fg-2 hover:text-fg-0 hover:underline">
              Or download the installer
            </a>
          ) : null}
        </div>
        <p className="text-xs text-fg-2">
          {info.install.state === 'installing'
            ? 'opex closes, updates and starts again; this page reloads by itself.'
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
    <a href={info.notesUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-accent-text hover:underline">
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
              <a href={info.notesUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-normal text-accent-text hover:underline">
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
          <SettingRow title="Install updates automatically" description="When nobody is watching. opex restarts on the new version.">
            <Switch label="Install updates automatically" checked={autoOn} disabled={!checkOn} onCheckedChange={onAuto} />
          </SettingRow>
        ) : null}
      </SettingCells>
    </SettingsSection>
  );
}

const dismissedKey = (v: string) => `opex.update-dismissed.${v}`;

/** Admins, anywhere but Settings and the player: "opex X is out" until opened or dismissed. */
export function UpdateBanner() {
  const me = useMe();
  const admin = !!me.data?.isAdmin;
  const q = useUpdateInfo(admin);
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const info = q.data;
  if (!admin || !info?.available || !info.latest) return null;
  if (path.startsWith('/settings') || path.includes('/watch/')) return null;
  if (dismissed === info.latest || localStorage.getItem(dismissedKey(info.latest))) return null;
  const close = () => {
    localStorage.setItem(dismissedKey(info.latest!), '1');
    setDismissed(info.latest);
  };
  return (
    <div
      role="region"
      aria-label="Update available"
      data-testid="update-banner"
      className="fixed inset-x-3 bottom-[calc(var(--tabbar-h)+max(0.5rem,var(--safe-bottom))+0.75rem)] z-40 mx-auto max-w-md animate-sheet-up lg:right-6 lg:bottom-6 lg:left-auto lg:mx-0"
    >
      <div className="glass flex items-center gap-3 rounded-xl border border-line-2 bg-glass-strong py-3 pr-2 pl-4 shadow-pop">
        <ArrowUpCircle className="size-6 shrink-0 text-accent-text" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">opex {info.latest} is out</p>
          <p className="text-xs text-fg-2">{info.kind === 'windows' ? 'Install it from Settings in one click.' : 'See Settings for how to update.'}</p>
        </div>
        <Button
          size="sm"
          variant="primary"
          onClick={() => {
            close();
            void navigate({ to: '/settings', search: { section: 'overview' } });
          }}
        >
          View
        </Button>
        <IconButton label="Not now" size="sm" onClick={close}>
          <X className="size-4" />
        </IconButton>
      </div>
    </div>
  );
}
