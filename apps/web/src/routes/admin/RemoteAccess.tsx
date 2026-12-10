/**
 * Settings → Remote access & security → "Reach opex from anywhere": Tailscale serve gives this
 * server a private https://<computer>.ts.net address that only devices signed in to your own
 * Tailscale account can open. Real HTTPS, so the app installs on phones.
 */
import { useState } from 'react';
import { CheckCircle2, ExternalLink, Lock, TriangleAlert } from 'lucide-react';
import { errorMessage, isApiError } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useRemoteAccess, useSetRemoteAccess } from '@/queries/friends';
import { Button } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Controls';
import { Dialog } from '@/components/ui/Sheet';
import { Skeleton } from '@/components/ui/States';
import { QrCode } from '@/components/ui/QrCode';
import { safeHref } from '../../lib/safeHref';

export function RemoteAccess() {
  const q = useRemoteAccess();
  const set = useSetRemoteAccess();
  const [confirmReplace, setConfirmReplace] = useState(false);

  if (q.isPending) return <Skeleton className="h-24" />;
  if (q.isError) return null;
  const st = q.data;

  const toggle = (enabled: boolean, replace = false) =>
    set.mutate(
      { enabled, replace },
      {
        onSuccess: (s) => {
          setConfirmReplace(false);
          if (s.on && s.url) toast({ title: 'Remote access is on', description: `Open ${s.url} on your phone or laptop (with Tailscale signed in).`, variant: 'success' });
        },
        onError: (err) => {
          if (isApiError(err) && err.status === 409 && st.elsewhere) setConfirmReplace(true);
          else toast({ title: 'Couldn’t change remote access', description: errorMessage(err), variant: 'error' });
        },
      },
    );

  return (
    <section data-testid="remote-access">
      <div className="rounded-lg border border-line-2 bg-bg-1 p-4 text-sm">
        {!st.installed ? (
          <p className="text-fg-2">
            Install{' '}
            <a href="https://tailscale.com/download" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
              Tailscale <ExternalLink className="size-3.5" />
            </a>{' '}
            on this computer and on your phone (same account) to open opex anywhere with a private, secure address.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="flex items-center justify-between gap-3">
              <span className="flex items-start gap-2">
                <Lock className="mt-0.5 size-4 shrink-0 text-accent-text" />
                <span>
                  <span className="block font-medium">Private address with Tailscale</span>
                  <span className="block text-fg-2">Only your own devices signed in to your Tailscale account can open it. Nothing is public.</span>
                </span>
              </span>
              <Switch checked={st.on} onCheckedChange={(v) => toggle(v)} label="Remote access with Tailscale" />
            </label>
            {st.on && st.url ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <p className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent-text" />
                  <span>
                    On your phone or laptop, open{' '}
                    <a href={safeHref(st.url)} target="_blank" rel="noreferrer" className="break-all font-medium text-accent-text hover:underline">
                      {st.url}
                    </a>
                    , or scan the code with your phone’s camera. The phone needs the Tailscale app, signed in to the same account. On an iPhone, use Share → Add to
                    Home Screen for the app.
                  </span>
                </p>
                <QrCode value={st.url} label={`QR code for ${st.url}`} className="size-32 self-center sm:self-start" />
              </div>
            ) : null}
            {!st.on && st.elsewhere ? (
              <p className="flex items-start gap-2 text-fg-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                Your Tailscale address currently points at {st.elsewhere} (another app, or an older opex). Turning this on switches it to this opex.
              </p>
            ) : null}
            {st.error ? <p className="text-danger">{st.error}</p> : null}
          </div>
        )}
      </div>
      <Dialog
        open={confirmReplace}
        onOpenChange={setConfirmReplace}
        title="Use your Tailscale address for this opex?"
        description={`It points at ${st.elsewhere ?? 'something else'} now. Afterwards it opens this opex instead; whatever was there won’t be reachable at that address.`}
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirmReplace(false)}>Cancel</Button>
            <Button variant="primary" loading={set.isPending} onClick={() => toggle(true, true)}>
              Use it for this opex
            </Button>
          </div>
        }
      >
        {null}
      </Dialog>
    </section>
  );
}
