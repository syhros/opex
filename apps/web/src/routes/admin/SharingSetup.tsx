/**
 * Admin → Friends & sharing → "How friends reach this server": Tailscale (set up for you, the
 * recommended way), your router (UPnP + a DuckDNS name), or off. When Tailscale is found and
 * nothing is set up yet, a one-time popup offers to do it, switched on by default.
 */
import { useState, type FormEvent } from 'react';
import type { SharingMode, SharingSetupStatus } from '@opex/shared';
import { CheckCircle2, ExternalLink, Globe, Router, ShieldCheck, TriangleAlert } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useSharingSetup, useUpdateSharingSetup } from '@/queries/friends';
import { Button } from '@/components/ui/Button';
import { Field, Segmented, Switch } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';
import { Dialog } from '@/components/ui/Sheet';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { safeHref } from '../../lib/safeHref';

export function SharingSetup() {
  const q = useSharingSetup();
  const update = useUpdateSharingSetup();
  // Picking a method only shows it; it's turned on with its own button (Off acts at once).
  const [view, setView] = useState<SharingMode | null>(null);

  if (q.isPending) return <Skeleton className="h-40" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const st = q.data;
  const shown = view ?? st.mode;
  const active = shown === st.mode;

  const choose = (mode: SharingMode, extra: Record<string, unknown> = {}) =>
    update.mutate(
      { mode, ...extra },
      {
        onSuccess: (s) => {
          if (s.publicUrl) toast({ title: 'Sharing is ready', description: `Friends reach this server at ${s.publicUrl}`, variant: 'success' });
        },
        onError: (err) => toast({ title: 'Couldn’t set that up', description: errorMessage(err), variant: 'error' }),
      },
    );

  return (
    <SettingsSection
      title="How friends reach this server"
      description="Friends’ servers connect to a separate sharing port that only answers them, with the invite you send. Your sign-in page and settings are never on it."
      testId="sharing-setup"
      bare
    >
      <Segmented
        label="Sharing method"
        value={shown}
        onChange={(m) => {
          if (m === 'off') {
            setView(null);
            if (st.mode !== 'off') choose('off');
          } else setView(m);
        }}
        options={[
          { value: 'tailscale', label: 'Tailscale (easiest)' },
          { value: 'router', label: 'My router' },
          { value: 'off', label: 'Off' },
        ]}
      />
      <div className="mt-4 rounded-lg border border-line-2 bg-bg-1 p-4">
        {shown === 'tailscale' ? <TailscaleDetails st={st} active={active} onRetry={() => choose('tailscale')} busy={update.isPending} /> : null}
        {shown === 'router' ? <RouterDetails st={st} active={active} busy={update.isPending} onSave={(extra) => choose('router', extra)} /> : null}
        {shown === 'off' ? (
          <p className="text-sm text-fg-2">Sharing is off. Friends can still link if you give them an address you’ve set up yourself.</p>
        ) : null}
        {st.error && active ? (
          <p className="mt-3 flex items-start gap-2 text-sm text-danger" role="alert">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {st.error}
          </p>
        ) : null}
      </div>
      {st.suggestTailscale ? <TailscaleOffer onAccept={() => choose('tailscale')} onDecline={() => choose('off', { dismissSuggestion: true })} /> : null}
    </SettingsSection>
  );
}

function Ready({ url }: { url: string }) {
  return (
    <p className="flex items-start gap-2 text-sm">
      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent-text" />
      <span>
        Ready. Invites you create now use <code className="break-all">{url}</code>.
      </span>
    </p>
  );
}

function TailscaleDetails({ st, active, onRetry, busy }: { st: SharingSetupStatus; active: boolean; onRetry: () => void; busy: boolean }) {
  const t = st.tailscale;
  if (!t.installed) {
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p>Tailscale isn’t installed on this computer. Install it, sign in, then come back here.</p>
        <a href="https://tailscale.com/download" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
          Get Tailscale <ExternalLink className="size-3.5" />
        </a>
        <p className="text-fg-2">
          Running opex in Docker or on another machine? Run this where Tailscale is installed instead: <code className="break-all">{t.manualCommand}</code>
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="flex items-center gap-2 text-fg-2">
        <ShieldCheck className="size-4 text-accent-text" />
        Tailscale {t.running ? `is signed in on ${t.dnsName ?? 'this computer'}` : 'isn’t signed in'}. opex publishes only the sharing port, as a private-by-invite address on port 8443.
      </p>
      {!active ? (
        <Button variant="primary" size="sm" className="self-start" onClick={onRetry} loading={busy} data-testid="tailscale-turn-on">
          Turn on Tailscale sharing
        </Button>
      ) : null}
      {active && t.approveUrl ? (
        <div className="rounded-md border border-line-2 bg-bg-2 p-3">
          <p className="mb-2">Tailscale needs you to allow this once (it turns on Funnel for this computer).</p>
          <div className="flex flex-wrap gap-2">
            <a href={safeHref(t.approveUrl)} target="_blank" rel="noreferrer">
              <Button variant="primary" size="sm" tabIndex={-1} icon={<ExternalLink className="size-4" />}>
                Allow in Tailscale
              </Button>
            </a>
            <Button size="sm" onClick={onRetry} loading={busy}>
              I’ve allowed it
            </Button>
          </div>
        </div>
      ) : null}
      {t.funnelPointsElsewhere ? <p className="text-danger">Port 8443 is already published for something else on this computer. Turn that off in Tailscale, then try again.</p> : null}
      {active && st.publicUrl ? <Ready url={st.publicUrl} /> : active && !t.approveUrl ? (
        <Button size="sm" className="self-start" onClick={onRetry} loading={busy}>
          Try again
        </Button>
      ) : null}
      <p className="text-xs text-fg-2">
        Tailscale relays this traffic and may limit its speed. Use “Test speed” on your friend’s side to see what quality it allows.
      </p>
    </div>
  );
}

function RouterDetails({ st, active, busy, onSave }: { st: SharingSetupStatus; active: boolean; busy: boolean; onSave: (extra: Record<string, unknown>) => void }) {
  const r = st.router;
  const [domain, setDomain] = useState(r.duckDomain ?? '');
  const [token, setToken] = useState('');
  const [port, setPort] = useState(String(r.externalPort));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({ duckDomain: domain, ...(token ? { duckToken: token } : {}), externalPort: Number(port) });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 text-sm">
      <p className="flex items-start gap-2 text-fg-2">
        <Router className="mt-0.5 size-4 shrink-0" />
        opex asks your router to forward one port to the sharing port (UPnP), uses its own certificate (your friend’s server checks it), and keeps a DuckDNS name pointing at your home so it still works when your address changes.
      </p>
      <Field label="DuckDNS name" htmlFor="duck-domain" hint={<>Free at <a className="text-accent-text hover:underline" href="https://www.duckdns.org" target="_blank" rel="noreferrer">duckdns.org</a>: sign in, add a name, copy your token.</>}>
        <div className="flex items-center gap-2">
          <input id="duck-domain" className="field flex-1" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourname" spellCheck={false} />
          <span className="text-fg-2">.duckdns.org</span>
        </div>
      </Field>
      <Field label="DuckDNS token" htmlFor="duck-token" hint={r.hasDuckToken ? 'Saved. Leave empty to keep it.' : undefined}>
        <input id="duck-token" className="field" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Port on your router" htmlFor="ext-port" hint="Any free port from 1024 to 65535.">
        <input id="ext-port" className="field w-32" type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
      </Field>
      <Button type="submit" variant="primary" size="sm" className="self-start" loading={busy}>
        {active ? 'Save and reconnect' : 'Turn on router sharing'}
      </Button>
      {active && r.gatewayFound === false ? <p className="text-danger">No router answered. Turn on UPnP in your router’s settings, or forward port {r.externalPort} to this computer by hand.</p> : null}
      {r.publicAddress ? (
        <p className="flex items-center gap-2 text-fg-2">
          <Globe className="size-4" /> Your internet address: {r.publicAddress}
        </p>
      ) : null}
      {active && st.publicUrl ? <Ready url={st.publicUrl} /> : null}
    </form>
  );
}

function TailscaleOffer({ onAccept, onDecline }: { onAccept: () => void; onDecline: () => void }) {
  const [useIt, setUseIt] = useState(true);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onDecline()}
      title="Share with friends the easy way"
      description="Tailscale is installed on this computer, so opex can set up sharing for you."
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onDecline}>Not now</Button>
          <Button variant="primary" onClick={() => (useIt ? onAccept() : onDecline())} data-testid="tailscale-offer-continue">
            Continue
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>
          With this on, opex gives your sharing port a secure web address through Tailscale. You send a friend an invite, they paste it into their opex, and it just works: they don’t need Tailscale or any setup.
        </p>
        <ul className="list-disc pl-5 text-fg-2">
          <li>Only friends you invite can use it, and only to watch the libraries you choose.</li>
          <li>Your sign-in page, settings and other libraries are never on it.</li>
          <li>You can turn it off here at any time.</li>
        </ul>
        <label className="flex items-center justify-between gap-3 rounded-md border border-line-2 p-3">
          <span>
            <span className="block font-medium">Set up sharing with Tailscale for me</span>
            <span className="block text-fg-2">Recommended</span>
          </span>
          <Switch checked={useIt} onCheckedChange={setUseIt} label="Set up sharing with Tailscale" />
        </label>
      </div>
    </Dialog>
  );
}
