/**
 * Unsaved server settings, shared by every server section of the Settings page (Transcoding,
 * Library & metadata, OpenSubtitles, Remote access, Storage). Moving between sections keeps
 * the changes; the save bar saves all of them at once.
 */
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { ServerSettings, SettingsResponse } from '@opex/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { errorMessage } from '@/lib/api';
import { toast } from '@/lib/toast';
import { useSaveSettings, useSettings } from '@/queries/admin';

export function stripResponse(r: SettingsResponse): ServerSettings {
  const {
    tmdbApiKeySet: _t,
    openSubtitlesApiKeySet: _k,
    openSubtitlesUsername: _u,
    openSubtitlesPasswordSet: _p,
    ...rest
  } = r;
  return rest;
}

interface OpenSubtitlesDraft {
  apiKey: string;
  username: string;
  password: string;
}

export interface ServerDraft {
  initial: SettingsResponse;
  s: ServerSettings;
  set: <K extends keyof ServerSettings>(k: K, v: ServerSettings[K]) => void;
  /** Props for a number input bound to a setting, clamped to min..max. */
  num: (k: keyof ServerSettings, min: number, max: number) => React.InputHTMLAttributes<HTMLInputElement>;
  tmdbKey: string;
  setTmdbKey: (v: string) => void;
  os: OpenSubtitlesDraft;
  setOs: (v: OpenSubtitlesDraft) => void;
  /** How many settings differ from what's saved. */
  changes: number;
  saving: boolean;
  save: () => void;
  discard: () => void;
}

interface DraftState {
  query: UseQueryResult<SettingsResponse>;
  draft: ServerDraft | null;
}

const Ctx = createContext<DraftState | null>(null);

export function useServerDraft(): DraftState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useServerDraft outside ServerDraftProvider');
  return v;
}

/** The draft when there is one (admins only), for the save bar. */
export function useOptionalServerDraft(): ServerDraft | null {
  return useContext(Ctx)?.draft ?? null;
}

export function ServerDraftProvider({ children }: { children: ReactNode }) {
  const query = useSettings();
  return query.data ? (
    <Draft query={query} initial={query.data}>
      {children}
    </Draft>
  ) : (
    <Ctx.Provider value={{ query, draft: null }}>{children}</Ctx.Provider>
  );
}

function Draft({
  query,
  initial,
  children,
}: {
  query: UseQueryResult<SettingsResponse>;
  initial: SettingsResponse;
  children: ReactNode;
}) {
  const saveM = useSaveSettings();
  const saved = stripResponse(initial);
  const savedJson = JSON.stringify(saved);
  const emptyOs: OpenSubtitlesDraft = { apiKey: '', username: initial.openSubtitlesUsername ?? '', password: '' };
  const [base, setBase] = useState(savedJson);
  const [s, setS] = useState<ServerSettings>(saved);
  const [tmdbKey, setTmdbKey] = useState('');
  const [os, setOs] = useState(emptyOs);
  // The saved settings changed (saved here, or by another admin): start again from them.
  if (base !== savedJson) {
    setBase(savedJson);
    setS(saved);
    setTmdbKey('');
    setOs(emptyOs);
  }

  const osPatch = {
    ...(os.apiKey.trim() ? { openSubtitlesApiKey: os.apiKey.trim() } : {}),
    ...(os.username.trim() !== (initial.openSubtitlesUsername ?? '') ? { openSubtitlesUsername: os.username.trim() } : {}),
    ...(os.password ? { openSubtitlesPassword: os.password } : {}),
  };
  const changed = (Object.keys(s) as (keyof ServerSettings)[]).filter(
    (k) => JSON.stringify(s[k]) !== JSON.stringify(saved[k]),
  ).length;
  const changes = changed + (tmdbKey.trim() ? 1 : 0) + Object.keys(osPatch).length;

  const set: ServerDraft['set'] = (k, v) => setS((p) => ({ ...p, [k]: v }));
  const draft: ServerDraft = {
    initial,
    s,
    set,
    num: (k, min, max) => ({
      type: 'number',
      min,
      max,
      value: s[k] as number,
      className: 'field w-24 text-center',
      onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
        set(k, Math.max(min, Math.min(max, Number(e.target.value) || min)) as never),
    }),
    tmdbKey,
    setTmdbKey,
    os,
    setOs,
    changes,
    saving: saveM.isPending,
    save: () =>
      saveM.mutate(
        { ...s, ...(tmdbKey.trim() ? { tmdbApiKey: tmdbKey.trim() } : {}), ...osPatch },
        {
          onSuccess: () => {
            toast({ title: 'Settings saved', variant: 'success' });
            setTmdbKey('');
            setOs((o) => ({ ...o, apiKey: '', password: '' }));
          },
          onError: (err) =>
            toast({ title: 'Couldn’t save settings', description: errorMessage(err), variant: 'error' }),
        },
      ),
    discard: () => {
      setS(saved);
      setTmdbKey('');
      setOs(emptyOs);
    },
  };
  return <Ctx.Provider value={{ query, draft }}>{children}</Ctx.Provider>;
}
