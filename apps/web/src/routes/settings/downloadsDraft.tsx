/**
 * Unsaved download settings (Settings → Downloads). Kept above the sections, like the server
 * draft, so changes survive moving to another section; the page's save bar saves both.
 */
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { DownloadSettingsPatch, DownloadSettingsResponse } from '@opex/shared';
import { errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useDownloadSettings, useUpdateDownloadSettings } from '@/queries/downloads';

function fieldsOf(r: DownloadSettingsResponse) {
  return {
    searchProvider: r.searchProvider,
    prowlarrUrl: r.prowlarrUrl,
    jackettUrl: r.jackettUrl,
    torrentClient: r.torrentClient,
    organize: r.organize,
    qbitUrl: r.qbitUrl,
    qbitUsername: r.qbitUsername,
    qbitCategory: r.qbitCategory,
    moviesPath: r.moviesPath,
    showsPath: r.showsPath,
    remotePathPrefix: r.remotePathPrefix,
    localPathPrefix: r.localPathPrefix,
  };
}

export type DownloadFields = ReturnType<typeof fieldsOf>;

export interface DownloadsDraft {
  initial: DownloadSettingsResponse;
  s: DownloadFields;
  set: <K extends keyof DownloadFields>(k: K, v: DownloadFields[K]) => void;
  searchKey: string;
  setSearchKey: (v: string) => void;
  qbitPassword: string;
  setQbitPassword: (v: string) => void;
  changes: number;
  saving: boolean;
  /** Saves; `then` runs instead of the "saved" toast. */
  save: (then?: () => void) => void;
  discard: () => void;
}

const Ctx = createContext<DownloadsDraft | null>(null);

/** The draft once the saved settings have loaded; null before (and for non-admins). */
export function useDownloadsDraft(): DownloadsDraft | null {
  return useContext(Ctx);
}

export function DownloadsDraftProvider({ children }: { children: ReactNode }) {
  const q = useDownloadSettings();
  return q.data ? <Draft initial={q.data}>{children}</Draft> : <>{children}</>;
}

function Draft({ initial, children }: { initial: DownloadSettingsResponse; children: ReactNode }) {
  const saveM = useUpdateDownloadSettings();
  const saved = fieldsOf(initial);
  const savedJson = JSON.stringify(saved);
  const [base, setBase] = useState(savedJson);
  const [s, setS] = useState(saved);
  const [searchKey, setSearchKey] = useState('');
  const [qbitPassword, setQbitPassword] = useState('');
  // The saved settings changed (saved here, or by another admin): start again from them.
  if (base !== savedJson) {
    setBase(savedJson);
    setS(saved);
    setSearchKey('');
    setQbitPassword('');
  }

  const jackett = s.searchProvider === 'jackett';
  const changed = (Object.keys(s) as (keyof DownloadFields)[]).filter((k) => s[k] !== saved[k]).length;
  const changes = changed + (searchKey.trim() ? 1 : 0) + (qbitPassword ? 1 : 0);

  const patch = (): DownloadSettingsPatch => ({
    ...s,
    ...(searchKey.trim() ? (jackett ? { jackettApiKey: searchKey.trim() } : { prowlarrApiKey: searchKey.trim() }) : {}),
    ...(qbitPassword ? { qbitPassword } : {}),
  });

  const draft: DownloadsDraft = {
    initial,
    s,
    set: (k, v) => setS((p) => ({ ...p, [k]: v })),
    searchKey,
    setSearchKey,
    qbitPassword,
    setQbitPassword,
    changes,
    saving: saveM.isPending,
    save: (then) =>
      saveM.mutate(patch(), {
        onSuccess: () => {
          setSearchKey('');
          setQbitPassword('');
          if (then) then();
          else toast({ title: 'Download settings saved', variant: 'success' });
        },
        onError: (err) => toast({ title: 'Couldn’t save', description: errorMessage(err), variant: 'error' }),
      }),
    discard: () => {
      setS(saved);
      setSearchKey('');
      setQbitPassword('');
    },
  };
  return <Ctx.Provider value={draft}>{children}</Ctx.Provider>;
}
