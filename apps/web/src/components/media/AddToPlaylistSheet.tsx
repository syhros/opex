import { Check, Plus } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '@/lib/api';
import { formatDuration, plural } from '@/lib/format';
import { useStore } from '@/lib/store';
import { useAddToPlaylist, useCreatePlaylist, usePlaylists } from '@/queries/lists';
import { Button, Spinner } from '@/components/ui/Button';
import { Switch } from '@/components/ui/Controls';
import { Sheet } from '@/components/ui/Sheet';
import { Skeleton } from '@/components/ui/States';
import { toast } from '@/lib/toast';
import { addToPlaylistStore } from './addToPlaylist';
import { PlaylistCover } from './Playlist';

/** Global "Add to playlist" sheet; open it with openAddToPlaylist(). */
export function AddToPlaylistSheet() {
  const req = useStore(addToPlaylistStore);
  const open = !!req;
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) addToPlaylistStore.set(null);
      }}
      title="Add to playlist"
      description={req?.label}
      side="auto"
    >
      {req ? <Body key={req.itemIds.join(',')} /> : null}
    </Sheet>
  );
}

function Body() {
  const req = useStore(addToPlaylistStore)!;
  const playlists = usePlaylists();
  const add = useAddToPlaylist();
  const create = useCreatePlaylist();
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const canCollapse = req.kind === 'season' || req.kind === 'show';

  const addTo = async (playlistId: number, name: string) => {
    setPending(playlistId);
    try {
      await add.mutateAsync({ playlistId, itemIds: req.itemIds, collapsed: canCollapse ? collapsed : undefined });
      toast({ title: `Added to ${name}`, description: req.label, variant: 'success' });
      addToPlaylistStore.set(null);
    } catch (e) {
      toast({ title: 'Couldn’t add to playlist', description: errorMessage(e), variant: 'error' });
    } finally {
      setPending(null);
    }
  };

  const createAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    try {
      const pl = await create.mutateAsync({ name });
      await addTo(pl.id, pl.name);
    } catch (err) {
      toast({ title: 'Couldn’t create playlist', description: errorMessage(err), variant: 'error' });
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {canCollapse ? (
        <label className="flex items-center gap-3 rounded-md bg-bg-2 px-4 py-3">
          <span className="flex-1">
            <span className="block text-base font-medium">Keep as one block</span>
            <span className="block text-sm text-fg-2">Show the {req.kind} as a single entry instead of its episodes.</span>
          </span>
          <Switch checked={collapsed} onCheckedChange={setCollapsed} label="Keep as one block" />
        </label>
      ) : null}

      {creating ? (
        <form onSubmit={createAndAdd} className="flex gap-2">
          <input
            autoFocus
            className="field"
            placeholder="Playlist name"
            aria-label="New playlist name"
            value={newName}
            maxLength={120}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button type="submit" variant="primary" loading={create.isPending} disabled={!newName.trim()}>
            Create
          </Button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="flex h-14 items-center gap-3 rounded-md border border-dashed border-line-3 px-3 text-left font-medium hover:bg-bg-2"
        >
          <span className="grid size-10 place-items-center rounded-sm bg-bg-3">
            <Plus className="size-5" />
          </span>
          New playlist
        </button>
      )}

      <ul className="flex flex-col gap-1" aria-label="Your playlists">
        {playlists.isPending
          ? Array.from({ length: 3 }, (_, i) => (
              <li key={i} className="flex items-center gap-3 p-2">
                <Skeleton className="size-12" />
                <Skeleton className="h-4 w-40" />
              </li>
            ))
          : (playlists.data ?? []).map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => void addTo(p.id, p.name)}
                  disabled={pending !== null}
                  className="flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-bg-2 disabled:opacity-60"
                >
                  <PlaylistCover cover={p.cover} name={p.name} className="size-12 shrink-0" sizes="48px" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{p.name}</span>
                    <span className="block text-sm text-fg-2">
                      {plural(p.itemCount, 'item')}
                      {p.totalRuntimeS ? ` · ${formatDuration(p.totalRuntimeS)}` : ''}
                    </span>
                  </span>
                  {pending === p.id ? <Spinner className="size-5" /> : <Check className="size-5 opacity-0" aria-hidden />}
                </button>
              </li>
            ))}
      </ul>
      {playlists.data && playlists.data.length === 0 && !creating ? (
        <p className="text-center text-sm text-fg-2">No playlists yet. Create one to start a queue of anything.</p>
      ) : null}
    </div>
  );
}
