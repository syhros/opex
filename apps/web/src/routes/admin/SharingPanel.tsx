/**
 * Admin → Friends & sharing. "Servers you can watch": friends' servers linked to this one.
 * "People who can watch yours": invites you've made and the friends' servers using them.
 */
import { useState, type FormEvent } from 'react';
import type { CreatedInvite, Library, SharedLink } from '@opex/shared';
import { Check, Copy, Link2, Plus, Trash2, UserPlus } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { formatRelative, formatUntil } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useMe } from '@/queries/auth';
import { useLibraries } from '@/queries/items';
import {
  useAddFriendServer,
  useCreateInvite,
  useDeleteInvite,
  useFriendServers,
  useRemoveFriendServer,
  useRevokeLink,
  useSharing,
  useSharingSetup,
  useUpdateLink,
} from '@/queries/friends';
import { libraryAccessLabel } from './UsersPanel';
import { SharingSetup } from './SharingSetup';
import { SpeedTestButton } from '@/components/SpeedTest';
import { Button, IconButton } from '@/components/ui/Button';
import { Field } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';
import { Dialog } from '@/components/ui/Sheet';
import { ErrorState, Skeleton } from '@/components/ui/States';
import { QrCode } from '@/components/ui/QrCode';

export function SharingPanel() {
  return (
    <>
      <SharingSetup />
      <ShareSection />
      <WatchSection />
    </>
  );
}

function LibraryPicker({ libraries, picked, onChange }: { libraries: Library[]; picked: number[]; onChange: (ids: number[]) => void }) {
  return (
    <ul className="flex flex-col gap-1.5 rounded-md border border-line-1 p-3">
      {libraries.map((l) => (
        <li key={l.id}>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-[var(--accent)]"
              checked={picked.includes(l.id)}
              onChange={() => onChange(picked.includes(l.id) ? picked.filter((x) => x !== l.id) : [...picked, l.id])}
            />
            {l.name}
          </label>
        </li>
      ))}
    </ul>
  );
}

// ── Servers you can watch ────────────────────────────────────────────────────

function WatchSection() {
  const servers = useFriendServers();
  const add = useAddFriendServer();
  const remove = useRemoveFriendServer();
  const [invite, setInvite] = useState('');
  const [removing, setRemoving] = useState<{ id: number; name: string } | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate(
      { invite },
      {
        onSuccess: (s) => {
          setInvite('');
          toast({ title: `Linked to ${s.name}`, description: 'Everyone on this server can now watch what they share.', variant: 'success' });
        },
        onError: (err) => toast({ title: 'Couldn’t link that server', description: errorMessage(err), variant: 'error' }),
      },
    );
  };

  return (
    <SettingsSection
      title="Servers you can watch"
      description="Paste the invite a friend sent you. Their shared libraries appear under Profile → Friends for everyone on this server."
      bare
    >
      <form onSubmit={submit} className="mb-3 flex gap-2">
        <input
          className="field flex-1 font-mono text-sm"
          placeholder="opex:https://…#…"
          aria-label="Invite from a friend"
          value={invite}
          onChange={(e) => setInvite(e.target.value)}
          spellCheck={false}
          required
        />
        <Button type="submit" variant="primary" icon={<Link2 className="size-4" />} loading={add.isPending}>
          Link
        </Button>
      </form>
      {servers.isPending ? (
        <Skeleton className="h-16" />
      ) : servers.isError ? (
        <ErrorState error={servers.error} onRetry={() => void servers.refetch()} />
      ) : servers.data.length ? (
        <ul className="flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1" data-testid="watch-servers">
          {servers.data.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{s.name}</p>
                <p className="truncate text-sm text-fg-2">
                  {s.libraries.map((l) => l.name).join(', ') || 'Nothing shared'} · {s.lastError ? <span className="text-danger">{s.lastError}</span> : s.lastSeenAt ? `reached ${formatRelative(s.lastSeenAt)}` : s.url}
                  {s.version ? ` · opex ${s.version}` : ''}
                </p>
              </div>
              <SpeedTestButton serverId={s.id} />
              <IconButton label={`Remove ${s.name}`} onClick={() => setRemoving({ id: s.id, name: s.name })}>
                <Trash2 className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : null}
      <Dialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.name ?? 'this server'}?`}
        description="Nobody here can watch it any more, and their server is told to drop the link. Your watch history on their server stays there."
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setRemoving(null)}>Cancel</Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={() => removing && remove.mutate(removing.id, { onSuccess: () => setRemoving(null), onError: (err) => toast({ title: 'Couldn’t remove', description: errorMessage(err), variant: 'error' }) })}
            >
              Remove
            </Button>
          </div>
        }
      >
        {null}
      </Dialog>
    </SettingsSection>
  );
}

// ── People who can watch yours ───────────────────────────────────────────────

function ShareSection() {
  const sharing = useSharing();
  const libs = useLibraries();
  const del = useDeleteInvite();
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<SharedLink | null>(null);
  const [revoking, setRevoking] = useState<SharedLink | null>(null);
  const revoke = useRevokeLink();
  const libraries = libs.data ?? [];

  return (
    <SettingsSection
      title="People who can watch yours"
      description="Friends’ servers you’ve shared libraries with. They only get what you choose, and only to watch."
      action={
        <Button size="sm" variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setInviting(true)} data-testid="invite-friend">
          Invite a friend
        </Button>
      }
      bare
    >
      {sharing.isPending ? (
        <Skeleton className="h-24" />
      ) : sharing.isError ? (
        <ErrorState error={sharing.error} onRetry={() => void sharing.refetch()} />
      ) : (
        <>
          {sharing.data.links.length ? (
            <ul className="mb-4 flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1" data-testid="share-links">
              {sharing.data.links.map((l) => (
                <li key={l.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {l.name}
                      {l.remoteName ? <span className="font-normal text-fg-2"> · {l.remoteName}</span> : null}
                    </p>
                    <p className="text-sm text-fg-2">
                      {libraryAccessLabel(l.libraryIds, libraries)} · {l.lastSeenAt ? `active ${formatRelative(l.lastSeenAt)}` : 'not used yet'}
                    </p>
                    {l.people.length ? (
                      <p className="mt-1 text-sm text-fg-2">
                        Watching: {l.people.map((p) => p.displayName).join(', ')}
                      </p>
                    ) : null}
                  </div>
                  <Button size="sm" onClick={() => setEditing(l)}>
                    Libraries
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRevoking(l)}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {sharing.data.invites.length ? (
            <>
              <p className="mb-2 text-sm font-medium">Invites waiting to be used</p>
              <ul className="flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1">
                {sharing.data.invites.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="min-w-0 flex-1">
                      {i.name} · {libraryAccessLabel(i.libraryIds, libraries)} · expires {formatUntil(i.expiresAt)}
                    </span>
                    <IconButton label={`Cancel the invite for ${i.name}`} onClick={() => del.mutate(i.id)}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {!sharing.data.links.length && !sharing.data.invites.length ? (
            <p className="rounded-lg border border-line-2 bg-bg-1 px-4 py-6 text-center text-sm text-fg-2">You aren’t sharing with anyone yet.</p>
          ) : null}
        </>
      )}

      {inviting ? <InviteDialog libraries={libraries} onClose={() => setInviting(false)} /> : null}
      {editing ? <EditLinkDialog link={editing} libraries={libraries} onClose={() => setEditing(null)} /> : null}
      <Dialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={`Stop sharing with ${revoking?.name ?? 'this friend'}?`}
        description="Their server loses access straight away, and their people’s watch history on your server is deleted. You can invite them again later."
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setRevoking(null)}>Cancel</Button>
            <Button
              variant="danger"
              loading={revoke.isPending}
              onClick={() =>
                revoking &&
                revoke.mutate(revoking.id, {
                  onSuccess: () => {
                    toast({ title: `Stopped sharing with ${revoking.name}` });
                    setRevoking(null);
                  },
                  onError: (err) => toast({ title: 'Couldn’t revoke', description: errorMessage(err), variant: 'error' }),
                })
              }
            >
              Revoke
            </Button>
          </div>
        }
      >
        {null}
      </Dialog>
    </SettingsSection>
  );
}

function InviteDialog({ libraries, onClose }: { libraries: Library[]; onClose: () => void }) {
  const me = useMe();
  const create = useCreateInvite();
  const [name, setName] = useState('');
  const [sharerName, setSharerName] = useState(`${me.data?.username ?? 'My'}’s opex`);
  const setup = useSharingSetup();
  const shareUrl = setup.data?.publicUrl ?? null;
  const [url, setUrl] = useState<string>(shareUrl ?? '');
  const [picked, setPicked] = useState<number[]>(libraries.map((l) => l.id));
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    // The sharing address is filled in by the server (with the certificate fingerprint for router sharing).
    const custom = url.trim() && url.trim() !== shareUrl ? url.trim() : undefined;
    create.mutate({ name, sharerName, url: custom, libraryIds: picked }, { onSuccess: setCreated, onError: (err) => setError(errorMessage(err)) });
  };
  const copy = async () => {
    if (!created) return;
    await navigator.clipboard.writeText(created.invite).catch(() => undefined);
    setCopied(true);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={created ? `Invite for ${name}` : 'Invite a friend'}>
      {created ? (
        <div className="flex flex-col gap-4" data-testid="invite-created">
          <p className="text-sm text-fg-2">
            Send this to {name} privately. They paste it into their opex under Admin → Friends &amp; sharing. It works once and expires {formatUntil(created.expiresAt)}; it won’t be shown again.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <code className="block min-w-0 flex-1 break-all rounded-md border border-line-2 bg-bg-2 p-3 text-sm" data-testid="invite-text">
              {created.invite}
            </code>
            <figure className="flex flex-col items-center gap-1">
              <QrCode value={created.invite} label={`Invite for ${name} as a QR code`} className="size-32" />
              <figcaption className="text-2xs text-fg-2">Scan to copy it on a phone</figcaption>
            </figure>
          </div>
          <div className="flex justify-end gap-2">
            <Button icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />} onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <p className="text-sm text-fg-2">
            An invite links a friend’s opex server to this one. To watch on your own phone or laptop away from home, turn on Remote access instead: an invite to yourself won’t
            put opex on your phone.
          </p>
          <Field label="Friend’s name" htmlFor="inv-name">
            <input id="inv-name" className="field" value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} placeholder="Sam" />
          </Field>
          <Field label="Your server’s name, as they’ll see it" htmlFor="inv-sharer">
            <input id="inv-sharer" className="field" value={sharerName} onChange={(e) => setSharerName(e.target.value)} required maxLength={64} />
          </Field>
          <Field
            label="Address their server will use to reach yours"
            htmlFor="inv-url"
            hint={shareUrl ? 'Your sharing address (set up above). Change it only if you’ve set up your own.' : 'Set up how friends reach this server first (above), or enter an address their server can reach.'}
          >
            <input id="inv-url" className="field font-mono text-sm" value={url} onChange={(e) => setUrl(e.target.value)} required={!shareUrl} type="url" placeholder={shareUrl ?? 'https://…'} />
          </Field>
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">Libraries to share</legend>
            <LibraryPicker libraries={libraries} picked={picked} onChange={setPicked} />
          </fieldset>
          {error ? (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" icon={<Plus className="size-4" />} loading={create.isPending} disabled={!picked.length}>
              Create invite
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function EditLinkDialog({ link, libraries, onClose }: { link: SharedLink; libraries: Library[]; onClose: () => void }) {
  const update = useUpdateLink();
  const [picked, setPicked] = useState<number[]>(link.libraryIds);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Libraries shared with ${link.name}`}>
      <div className="flex flex-col gap-4">
        <LibraryPicker libraries={libraries} picked={picked} onChange={setPicked} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!picked.length}
            loading={update.isPending}
            onClick={() =>
              update.mutate(
                { id: link.id, libraryIds: picked },
                { onSuccess: () => onClose(), onError: (err) => toast({ title: 'Couldn’t save', description: errorMessage(err), variant: 'error' }) },
              )
            }
          >
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
