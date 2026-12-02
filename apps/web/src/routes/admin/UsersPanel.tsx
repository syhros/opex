/** Admin → Users: the people who can sign in, what they can see, and their passwords. */
import { useState, type FormEvent } from 'react';
import { AGE_LIMITS, ageLimitLabel, type AdminUser, type Library } from '@opex/shared';
import { Pencil, Plus, Shield, Trash2 } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useMe } from '@/queries/auth';
import { useLibraries } from '@/queries/items';
import { useCreateUser, useDeleteUser, useUpdateUser, useUsers } from '@/queries/users';
import { Button, IconButton } from '@/components/ui/Button';
import { DeviceList } from '@/components/DeviceList';
import { Field, Select, Switch } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';
import { Dialog } from '@/components/ui/Sheet';
import { ErrorState, Skeleton } from '@/components/ui/States';

export function libraryAccessLabel(ids: number[] | null, libs: Library[]): string {
  if (ids === null) return 'All libraries';
  if (!ids.length) return 'No libraries';
  const names = libs.filter((l) => ids.includes(l.id)).map((l) => l.name);
  return names.length ? names.join(', ') : 'No libraries';
}

export function UsersPanel() {
  const users = useUsers();
  const libs = useLibraries();
  const me = useMe();
  const [editing, setEditing] = useState<AdminUser | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const del = useDeleteUser();
  const libraries = libs.data ?? [];

  return (
    <SettingsSection
      title="People"
      description="Everyone who can sign in to this server. Choose which libraries each person sees."
      action={
        <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="add-user">
          Add user
        </Button>
      }
      bare
    >
      {users.isPending ? (
        <Skeleton className="h-40" />
      ) : users.isError ? (
        <ErrorState error={users.error} onRetry={() => void users.refetch()} />
      ) : (
        <ul className="flex flex-col divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1" data-testid="user-list">
          {users.data.map((u) => (
            <li key={u.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 font-medium">
                  {u.username}
                  {u.isAdmin ? (
                    <span className="inline-flex items-center gap-1 rounded-pill bg-accent-soft px-2 py-0.5 text-xs text-accent-text">
                      <Shield className="size-3" /> Admin
                    </span>
                  ) : null}
                  {u.id === me.data?.id ? <span className="text-xs text-fg-2">(you)</span> : null}
                </p>
                <p className="truncate text-sm text-fg-2">
                  {libraryAccessLabel(u.libraryIds, libraries)}
                  {u.maxAge !== null ? ` · ${ageLimitLabel(u.maxAge)}` : ''} · {u.lastSeenAt ? `active ${formatRelative(u.lastSeenAt)}` : 'never signed in'}
                </p>
              </div>
              <IconButton label={`Edit ${u.username}`} onClick={() => setEditing(u)}>
                <Pencil className="size-4" />
              </IconButton>
              <IconButton label={`Delete ${u.username}`} onClick={() => setDeleting(u)} disabled={u.id === me.data?.id}>
                <Trash2 className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <UserDialog key={editing === 'new' ? 'new' : editing.id} user={editing === 'new' ? null : editing} libraries={libraries} isSelf={editing !== 'new' && editing.id === me.data?.id} onClose={() => setEditing(null)} />
      ) : null}

      <Dialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={`Delete ${deleting?.username ?? 'this user'}?`}
        description="Their sign-ins, watch history, playlists and watchlist are deleted too. This can’t be undone. Your media isn’t affected."
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button
              variant="danger"
              loading={del.isPending}
              onClick={() =>
                deleting &&
                del.mutate(deleting.id, {
                  onSuccess: () => {
                    toast({ title: `${deleting.username} deleted` });
                    setDeleting(null);
                  },
                  onError: (err) => toast({ title: 'Couldn’t delete', description: errorMessage(err), variant: 'error' }),
                })
              }
            >
              Delete
            </Button>
          </div>
        }
      >
        {null}
      </Dialog>
    </SettingsSection>
  );
}

function UserDialog({ user, libraries, isSelf, onClose }: { user: AdminUser | null; libraries: Library[]; isSelf: boolean; onClose: () => void }) {
  const create = useCreateUser();
  const update = useUpdateUser();
  const [username, setUsername] = useState(user?.username ?? '');
  const [password, setPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(user?.isAdmin ?? false);
  const [allLibraries, setAllLibraries] = useState(user ? user.libraryIds === null : true);
  const [picked, setPicked] = useState<number[]>(user?.libraryIds ?? libraries.map((l) => l.id));
  const [maxAge, setMaxAge] = useState<number | null>(user?.maxAge ?? null);
  const [hideUnrated, setHideUnrated] = useState(user?.hideUnrated ?? false);
  const [error, setError] = useState<string | null>(null);
  const busy = create.isPending || update.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const libraryIds = isAdmin || allLibraries ? null : picked;
    const done = {
      onSuccess: () => {
        toast({ title: user ? 'Saved' : `${username.trim()} can now sign in`, variant: 'success' });
        onClose();
      },
      onError: (err: unknown) => setError(errorMessage(err)),
    };
    if (!user) {
      create.mutate({ username, password, isAdmin, libraryIds, maxAge: isAdmin ? null : maxAge, hideUnrated }, done);
      return;
    }
    update.mutate(
      {
        id: user.id,
        patch: {
          ...(username.trim() !== user.username ? { username } : {}),
          ...(password ? { password } : {}),
          ...(isAdmin !== user.isAdmin ? { isAdmin } : {}),
          libraryIds,
          ...(isAdmin ? {} : { maxAge, hideUnrated }),
        },
      },
      done,
    );
  };

  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={user ? `Edit ${user.username}` : 'Add a user'}>
      <form onSubmit={submit} className="flex flex-col gap-4" data-testid="user-form">
        <Field label="Username" htmlFor="u-name">
          <input id="u-name" className="field" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" required minLength={2} maxLength={64} />
        </Field>
        <Field label={user ? 'New password' : 'Password'} htmlFor="u-pass" hint={user ? 'Leave empty to keep the current one. A new password signs them out everywhere else.' : 'At least 8 characters. They can’t change it themselves yet, so share it privately.'}>
          <input id="u-pass" type="password" className="field" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required={!user} minLength={8} maxLength={256} />
        </Field>
        <label className="flex items-center justify-between gap-3">
          <span>
            <span className="block font-medium">Admin</span>
            <span className="block text-sm text-fg-2">Can manage libraries, users and server settings.</span>
          </span>
          <Switch checked={isAdmin} onCheckedChange={setIsAdmin} label="Admin" />
        </label>
        {isSelf && user?.isAdmin && !isAdmin ? <p className="text-sm text-danger">You can’t remove your own admin rights.</p> : null}
        {!isAdmin ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">Libraries</legend>
            <label className="flex items-center justify-between gap-3">
              <span className="text-sm">All libraries, including ones added later</span>
              <Switch checked={allLibraries} onCheckedChange={setAllLibraries} label="All libraries" />
            </label>
            {!allLibraries ? (
              libraries.length ? (
                <ul className="flex flex-col gap-1.5 rounded-md border border-line-1 p-3">
                  {libraries.map((l) => (
                    <li key={l.id}>
                      <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={picked.includes(l.id)} onChange={() => toggle(l.id)} />
                        {l.name}
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-fg-2">There are no libraries yet.</p>
              )
            ) : null}
          </fieldset>
        ) : null}
        {!isAdmin ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">Age rating</legend>
            <Field label="Can watch" htmlFor="u-age" hint="Uses each title’s age rating. Films and shows above it are hidden from them everywhere, and can’t be played.">
              <Select id="u-age" data-testid="user-age-limit" value={maxAge === null ? '' : String(maxAge)} onChange={(e) => setMaxAge(e.target.value === '' ? null : Number(e.target.value))}>
                <option value="">Anything (no limit)</option>
                {AGE_LIMITS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </Select>
            </Field>
            {maxAge !== null ? (
              <label className="flex items-center justify-between gap-3">
                <span>
                  <span className="block text-sm">Also hide titles with no rating</span>
                  <span className="block text-xs text-fg-2">Home videos and anything TMDB has no rating for.</span>
                </span>
                <Switch checked={hideUnrated} onCheckedChange={setHideUnrated} label="Hide unrated titles" />
              </label>
            ) : null}
          </fieldset>
        ) : null}
        {user ? (
          <section className="flex flex-col gap-2">
            <h3 className="font-medium">Signed-in devices</h3>
            <DeviceList userId={user.id} compact />
          </section>
        ) : null}
        {error ? (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            {user ? 'Save' : 'Add user'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
