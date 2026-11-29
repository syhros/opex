import { ChevronRight, Folder, FolderOpen, HardDrive, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { Library, LibraryInput } from '@opex/shared';
import { errorMessage } from '@/lib/api';
import { useFsBrowse } from '@/queries/admin';
import { Button, IconButton } from '@/components/ui/Button';
import { Field, Segmented } from '@/components/ui/Controls';
import { Dialog } from '@/components/ui/Sheet';
import { ErrorState, Skeleton } from '@/components/ui/States';

/** Folder picker over GET /api/fs/browse (limited to the server's MEDIA_ROOTS). */
export function FolderBrowser({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (o: boolean) => void; onPick: (path: string) => void }) {
  const [path, setPath] = useState<string | null>(null);
  const q = useFsBrowse(path, open);
  const dirs = (q.data?.entries ?? []).filter((e) => e.isDir);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Choose a folder"
      description={q.data?.path ?? 'Media roots available to the server'}
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!q.data?.path}
            onClick={() => {
              if (q.data?.path) {
                onPick(q.data.path);
                onOpenChange(false);
              }
            }}
          >
            Use this folder
          </Button>
        </div>
      }
    >
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} compact /> : null}
      <ul className="flex flex-col gap-0.5">
        {q.data?.parent != null || q.data?.path ? (
          <li>
            <button
              type="button"
              className="flex h-11 w-full items-center gap-3 rounded-md px-2 text-left text-fg-2 hover:bg-bg-2"
              onClick={() => setPath(q.data?.parent ?? null)}
            >
              <FolderOpen className="size-5" /> ..
            </button>
          </li>
        ) : null}
        {q.isPending
          ? Array.from({ length: 5 }, (_, i) => (
              <li key={i} className="px-2 py-2">
                <Skeleton className="h-5 w-2/3" />
              </li>
            ))
          : null}
        {!q.data?.path
          ? (q.data?.roots ?? []).map((r) => (
              <li key={r}>
                <button type="button" className="flex h-11 w-full items-center gap-3 rounded-md px-2 text-left hover:bg-bg-2" onClick={() => setPath(r)}>
                  <HardDrive className="size-5 text-fg-2" />
                  <span className="flex-1 truncate">{r}</span>
                  <ChevronRight className="size-4 text-fg-3" />
                </button>
              </li>
            ))
          : dirs.map((d) => (
              <li key={d.path}>
                <button type="button" className="flex h-11 w-full items-center gap-3 rounded-md px-2 text-left hover:bg-bg-2" onClick={() => setPath(d.path)}>
                  <Folder className="size-5 text-fg-2" />
                  <span className="flex-1 truncate">{d.name}</span>
                  <ChevronRight className="size-4 text-fg-3" />
                </button>
              </li>
            ))}
        {q.data?.path && dirs.length === 0 ? <li className="px-2 py-4 text-sm text-fg-2">No sub-folders.</li> : null}
      </ul>
    </Dialog>
  );
}

/** Name + type + paths form for a library. */
/** A sample library folder under one of the server's media roots, for the path field's placeholder. */
export function examplePath(root: string | undefined): string {
  if (!root) return '/media/films';
  if (/^[a-z]:\\?$/i.test(root)) return `${root.slice(0, 2)}\\Films`;
  return `${root.replace(/\/+$/, '')}/films`;
}

/**
 * A library's folders: the list, a path box (Enter adds it) and Browse. Used by the library form
 * and the first-run setup.
 */
export function FolderList({ paths, onChange, label = 'Folder path' }: { paths: string[]; onChange: (paths: string[]) => void; label?: string }) {
  const [manual, setManual] = useState('');
  const [browsing, setBrowsing] = useState(false);
  // An example path in the server's own style (D:\Films on Windows, /media/films elsewhere).
  const roots = useFsBrowse(null, true).data?.roots ?? [];
  const example = examplePath(roots[roots.length - 1]);
  const addPath = (p: string) => {
    const v = p.trim();
    if (v && !paths.includes(v)) onChange([...paths, v]);
  };
  const commit = () => {
    if (manual.trim()) addPath(manual);
    setManual('');
  };
  return (
    <div className="flex flex-col gap-1.5">
      <ul className="flex flex-col gap-1.5">
        {paths.map((p) => (
          <li key={p} className="flex items-center gap-2 rounded-md bg-bg-2 py-1 pr-1 pl-3">
            <Folder className="size-4 shrink-0 text-fg-2" />
            <span className="min-w-0 flex-1 truncate font-mono text-sm">{p}</span>
            <IconButton label={`Remove ${p}`} size="sm" onClick={() => onChange(paths.filter((x) => x !== p))}>
              <X className="size-4" />
            </IconButton>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input
          className="field font-mono text-sm"
          placeholder={example}
          aria-label={label}
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && manual.trim()) {
              e.preventDefault();
              commit();
            }
          }}
        />
        <Button onClick={() => setBrowsing(true)} icon={<FolderOpen className="size-4" />}>
          Browse
        </Button>
        {manual.trim() ? (
          <IconButton label="Add path" variant="secondary" onClick={commit}>
            <Plus className="size-4" />
          </IconButton>
        ) : null}
      </div>
      <FolderBrowser open={browsing} onOpenChange={setBrowsing} onPick={addPath} />
    </div>
  );
}

export function LibraryForm({
  initial,
  onSubmit,
  submitting,
  error,
  submitLabel = 'Add library',
  onCancel,
}: {
  initial?: Partial<Library>;
  onSubmit: (input: LibraryInput) => void;
  submitting?: boolean;
  error?: unknown;
  submitLabel?: string;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [type, setType] = useState<'movies' | 'shows'>(initial?.type ?? 'movies');
  const [paths, setPaths] = useState<string[]>(initial?.paths ?? []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({ name: name.trim() || (type === 'movies' ? 'Films' : 'TV Shows'), type, paths });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="What’s in it">
        <Segmented
          label="Library type"
          value={type}
          onChange={setType}
          options={[
            { value: 'movies', label: 'Films' },
            { value: 'shows', label: 'TV shows' },
          ]}
        />
      </Field>
      <Field label="Name" htmlFor="lib-name">
        <input id="lib-name" className="field" value={name} maxLength={100} placeholder={type === 'movies' ? 'Films' : 'TV Shows'} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Folders" hint="opex only reads these folders; it never changes your files.">
        <FolderList paths={paths} onChange={setPaths} />
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(error)}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
        <Button type="submit" variant="primary" loading={submitting} disabled={paths.length === 0}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
