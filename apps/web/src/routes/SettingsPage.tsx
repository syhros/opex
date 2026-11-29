/**
 * Settings: one page for your own settings and, for admins, the server's. A sidebar lists the
 * sections (a row of chips on phones); each section's settings sit in cards with their notes
 * on the left. Your settings save as you change them; server settings wait for the save bar.
 */
import { lazy, Suspense, type ReactNode } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Download, LogOut } from 'lucide-react';
import { QUALITY_OPTIONS, languageName, type UserPrefs } from '@opex/shared';
import { cn } from '@/lib/cn';
import { useDocumentTitle } from '@/lib/hooks';
import { cueLift, cuePreviewStyle, cueScale } from '@/lib/subtitles';
import { toast } from '@/lib/toast';
import { SubtitleStyleControls } from '@/components/SubtitleStyleControls';
import { useLogout, useMe, usePrefs, useUpdatePrefs } from '@/queries/auth';
import { useAttention } from '@/queries/admin';
import { Button, buttonClass } from '@/components/ui/Button';
import { Segmented, Select, SettingRow, Switch, chipClass } from '@/components/ui/Controls';
import { PAGE_WIDTH, SaveBar, SettingCells, SettingsSection } from '@/components/ui/Settings';
import { Skeleton } from '@/components/ui/States';
import { FriendsTab } from '@/routes/friends/FriendsTab';
import { DownloadsDraftProvider, useDownloadsDraft } from '@/routes/settings/downloadsDraft';
import { ServerDraftProvider, useOptionalServerDraft } from '@/routes/settings/serverDraft';
import {
  SERVER_SECTIONS,
  USER_SECTIONS,
  isServerSection,
  sectionMeta,
  type SectionId,
  type UserSectionId,
} from '@/routes/settings/sections';

const ServerSection = lazy(() =>
  import('@/routes/settings/ServerSections').then((m) => ({ default: m.ServerSection })),
);

const LANGS = ['eng', 'fre', 'ger', 'spa', 'ita', 'por', 'dut', 'swe', 'nor', 'dan', 'fin', 'pol', 'rus', 'tur', 'ara', 'hin', 'jpn', 'kor', 'chi'];

export function SettingsPage() {
  const me = useMe();
  const isAdmin = !!me.data?.isAdmin;
  const search = useSearch({ strict: false }) as { section?: SectionId };
  const asked = search.section ?? 'playback';
  const section: SectionId = isServerSection(asked) && !isAdmin ? 'playback' : asked;
  const meta = sectionMeta(section);
  const server = isServerSection(section);
  useDocumentTitle(`${meta.label} · Settings`);

  const page = (
    // lg:-mb-12 cancels the shell's bottom padding, so the save bar can sit flush on the bottom edge.
    <div className={cn(PAGE_WIDTH, 'pt-[calc(var(--safe-top)+1.25rem)] lg:-mb-12 lg:pt-8')}>
      <div className="lg:grid lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-10">
        <SettingsNav current={section} isAdmin={isAdmin} />
        {/* At least a screen tall, so the save bar sits at the bottom of the screen even under a short section. */}
        <div className="flex min-w-0 flex-col lg:min-h-[calc(100dvh-var(--topnav-h)-2rem)]">
          <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm text-fg-2">{server ? 'Server · admin' : 'You'}</p>
              <h1 className="text-2xl font-bold lg:text-3xl">{meta.label}</h1>
              <p className="mt-1 text-sm text-fg-2">{meta.description}</p>
            </div>
            {section === 'overview' ? (
              <a href="/api/admin/backup" download className={buttonClass({ size: 'sm' })}>
                <Download className="size-4" /> Backup
              </a>
            ) : null}
          </header>
          {server ? (
            <Suspense fallback={<Skeleton className="h-96" />}>
              <ServerSection id={section} />
            </Suspense>
          ) : (
            <UserSection id={section} />
          )}
          {!server ? <SignOut className="mt-8 lg:hidden" /> : null}
          <div className="pb-8" />
          {isAdmin ? <DraftSaveBar /> : null}
        </div>
      </div>
    </div>
  );
  return isAdmin ? (
    <ServerDraftProvider>
      <DownloadsDraftProvider>{page}</DownloadsDraftProvider>
    </ServerDraftProvider>
  ) : (
    page
  );
}

/**
 * Unsaved server and download settings: shown in every section, so they aren't forgotten when
 * you move on. One Save saves both.
 */
function DraftSaveBar() {
  const server = useOptionalServerDraft();
  const downloads = useDownloadsDraft();
  const drafts = [server, downloads].filter((d) => d !== null);
  return (
    <SaveBar
      changes={drafts.reduce((n, d) => n + d.changes, 0)}
      saving={drafts.some((d) => d.saving)}
      onSave={() => drafts.forEach((d) => d.changes && d.save())}
      onDiscard={() => drafts.forEach((d) => d.discard())}
    />
  );
}

function SettingsNav({ current, isAdmin }: { current: SectionId; isAdmin: boolean }) {
  const me = useMe();
  const link = (id: SectionId, label: string, extra?: ReactNode) => (
    <Link
      key={id}
      to="/settings"
      search={{ section: id }}
      aria-current={current === id ? 'page' : undefined}
      className={cn(
        'flex h-9 items-center justify-between gap-2 rounded-md px-3 text-sm',
        current === id ? 'bg-bg-3 font-semibold text-fg-0' : 'text-fg-1 hover:bg-bg-2 hover:text-fg-0',
      )}
    >
      {label}
      {extra}
    </Link>
  );
  const chip = (id: SectionId, label: string) => (
    <Link key={id} to="/settings" search={{ section: id }} aria-current={current === id ? 'page' : undefined} className={chipClass(current === id)}>
      {label}
    </Link>
  );
  const groupLabel = 'px-3 pb-1.5 text-xs font-semibold uppercase tracking-wider text-fg-2';
  return (
    <nav aria-label="Settings sections" className="mb-6 lg:sticky lg:top-[calc(var(--topnav-h)+2rem)] lg:mb-0 lg:self-start">
      <div className="mb-4 flex items-center gap-3 lg:px-1">
        <span className="grid size-10 shrink-0 place-items-center rounded-pill bg-bg-3 text-lg font-bold uppercase">
          {me.data?.username.slice(0, 1)}
        </span>
        <div className="min-w-0">
          <p className="truncate font-semibold">{me.data?.username}</p>
          <p className="text-xs text-fg-2">{isAdmin ? 'Administrator' : 'Member'}</p>
        </div>
      </div>

      {/* Phones and tablets: every section as a scrolling row of chips. */}
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:hidden">
        {USER_SECTIONS.map((s) => chip(s.id, s.label))}
        {isAdmin ? (
          <>
            <span className="mx-1 w-px shrink-0 self-stretch bg-line-2" aria-hidden />
            {SERVER_SECTIONS.map((s) => chip(s.id, s.label))}
          </>
        ) : null}
      </div>

      <div className="hidden flex-col gap-5 lg:flex">
        <div className="flex flex-col gap-0.5">
          <p className={groupLabel}>You</p>
          {USER_SECTIONS.map((s) => link(s.id, s.label))}
        </div>
        {isAdmin ? (
          <div className="flex flex-col gap-0.5">
            <p className={cn(groupLabel, 'flex justify-between')}>
              Server <span className="font-medium normal-case tracking-normal text-fg-3">Admin</span>
            </p>
            {SERVER_SECTIONS.map((s) => link(s.id, s.label, s.id === 'attention' ? <AttentionCount /> : null))}
          </div>
        ) : null}
        <SignOut className="mt-1" />
      </div>
    </nav>
  );
}

function AttentionCount() {
  const n = useAttention().data?.length ?? 0;
  if (!n) return null;
  return (
    <span className="grid h-5 min-w-5 place-items-center rounded-pill bg-accent px-1.5 text-xs font-bold text-accent-fg">
      {n > 99 ? '99+' : n}
    </span>
  );
}

function SignOut({ className }: { className?: string }) {
  const logout = useLogout();
  const navigate = useNavigate();
  return (
    <Button
      variant="secondary"
      size="sm"
      className={cn('w-full', className)}
      icon={<LogOut className="size-4" />}
      loading={logout.isPending}
      onClick={() =>
        logout.mutate(undefined, {
          onSettled: () => void navigate({ to: '/login', search: { redirect: undefined } }),
        })
      }
    >
      Sign out
    </Button>
  );
}

function UserSection({ id }: { id: UserSectionId }) {
  const prefs = usePrefs();
  const update = useUpdatePrefs();
  const set = (patch: Partial<UserPrefs>) =>
    update.mutate(patch, {
      onError: () => toast({ title: 'Couldn’t save that setting', variant: 'error' }),
    });
  const setStyle = (patch: Partial<UserPrefs['subtitleStyle']>) =>
    set({ subtitleStyle: { ...prefs.subtitleStyle, ...patch } });
  const langSelect = (htmlId: string, value: string, onChange: (v: string) => void) => (
    <Select id={htmlId} value={value} onChange={(e) => onChange(e.target.value)} className="w-40">
      {LANGS.map((l) => (
        <option key={l} value={l}>
          {languageName(l)}
        </option>
      ))}
    </Select>
  );

  switch (id) {
    case 'playback':
      return (
        <>
          <SettingsSection title="Languages" description="Picked when a file has more than one audio or subtitle track.">
            <SettingCells>
              <SettingRow title="Audio" htmlFor="p-audio">
                {langSelect('p-audio', prefs.audioLanguage, (v) => set({ audioLanguage: v }))}
              </SettingRow>
              <SettingRow title="Subtitles" htmlFor="p-sublang">
                {langSelect('p-sublang', prefs.subtitleLanguage, (v) => set({ subtitleLanguage: v }))}
              </SettingRow>
            </SettingCells>
            <SettingRow
              title="When to show subtitles"
              description="Forced only shows foreign-language dialogue when the audio is in your language."
            >
              <Segmented
                label="Subtitle mode"
                value={prefs.subtitleMode}
                onChange={(v) => set({ subtitleMode: v })}
                options={[
                  { value: 'off', label: 'Off' },
                  { value: 'forced', label: 'Forced only' },
                  { value: 'always', label: 'Always' },
                ]}
              />
            </SettingRow>
          </SettingsSection>
          <SettingsSection title="Watching" description="What happens while a film or episode plays.">
            <SettingRow title="Default quality" description="Auto measures your connection each time you press play." htmlFor="p-quality">
              <Select
                id="p-quality"
                value={prefs.quality}
                onChange={(e) => set({ quality: e.target.value as UserPrefs['quality'] })}
                className="w-40"
              >
                {QUALITY_OPTIONS.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </Select>
            </SettingRow>
            <SettingRow title="Autoplay next episode" description="Count down and play the next episode when the credits start.">
              <Switch label="Autoplay next episode" checked={prefs.autoplayNext} onCheckedChange={(v) => set({ autoplayNext: v })} />
            </SettingRow>
            <SettingCells>
              <SettingRow title="Skip back" htmlFor="p-skipb">
                <Select
                  id="p-skipb"
                  value={prefs.skipBackS}
                  onChange={(e) => set({ skipBackS: Number(e.target.value) })}
                  className="w-24"
                >
                  {[5, 10, 15, 30].map((s) => (
                    <option key={s} value={s}>
                      {s}s
                    </option>
                  ))}
                </Select>
              </SettingRow>
              <SettingRow title="Skip forward" htmlFor="p-skipf">
                <Select
                  id="p-skipf"
                  value={prefs.skipForwardS}
                  onChange={(e) => set({ skipForwardS: Number(e.target.value) })}
                  className="w-24"
                >
                  {[10, 15, 30, 60].map((s) => (
                    <option key={s} value={s}>
                      {s}s
                    </option>
                  ))}
                </Select>
              </SettingRow>
            </SettingCells>
          </SettingsSection>
        </>
      );
    case 'subtitles':
      return (
        <>
          <SettingsSection title="Look" description="Size, colour and position. The preview shows the result.">
            <div className="grid grid-cols-1 gap-4 py-4 md:grid-cols-2 md:items-start">
              <SubtitlePreview style={prefs.subtitleStyle} />
              <SubtitleStyleControls style={prefs.subtitleStyle} onChange={setStyle} />
            </div>
          </SettingsSection>
          <SettingsSection title="Styled subtitles" description="Anime and fansub subtitles often carry their own fonts and positions.">
            <SettingRow
              title="Styled ASS subtitles"
              description="Show ASS subtitles with their own fonts, colours and positions. Off: plain text in the look above."
            >
              <Switch label="Styled ASS subtitles" checked={prefs.styledSubtitles} onCheckedChange={(v) => set({ styledSubtitles: v })} />
            </SettingRow>
          </SettingsSection>
        </>
      );
    case 'appearance':
      return (
        <SettingsSection title="Theme" description="System follows your device’s light or dark setting.">
          <SettingRow title="Theme">
            <Segmented
              label="Theme"
              value={prefs.theme}
              onChange={(v) => set({ theme: v })}
              options={[
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
                { value: 'system', label: 'System' },
              ]}
            />
          </SettingRow>
        </SettingsSection>
      );
    case 'friends':
      return (
        <>
          <SettingsSection title="Their libraries" description="How films and TV from friends’ servers show in yours.">
            <SettingRow
              title="Show friends’ libraries"
              description="Separate: each friend’s libraries have their own pages. Joined: their films and TV sit in your own Films and TV, one copy of each title (yours first), marked with a friend icon."
            >
              <Segmented
                label="Friends’ libraries"
                value={prefs.joinedLibraries ? 'joined' : 'separate'}
                onChange={(v) => set({ joinedLibraries: v === 'joined' })}
                options={[
                  { value: 'separate', label: 'Separate' },
                  { value: 'joined', label: 'Joined' },
                ]}
              />
            </SettingRow>
          </SettingsSection>
          <SettingsSection title="Friends’ servers" description="Servers linked to this one, and their libraries you can open." bare>
            <FriendsTab />
          </SettingsSection>
        </>
      );
    case 'experimental':
      return (
        <SettingsSection title="Player" description="Still being worked on: these may change or go away.">
          <SettingRow
            title="Stream window"
            description="Adds a button to the player that opens a clean copy of the picture in its own window, for sharing in Discord and similar apps."
          >
            <Switch label="Stream window" checked={prefs.streamWindow} onCheckedChange={(v) => set({ streamWindow: v })} />
          </SettingRow>
        </SettingsSection>
      );
  }
}

export function SubtitlePreview({ style }: { style: UserPrefs['subtitleStyle'] }) {
  return (
    <div
      className="relative aspect-video overflow-hidden rounded-md"
      style={{ background: 'linear-gradient(135deg, #2b3a4a 0%, #4a3b2b 50%, #1d2a22 100%)' }}
      aria-label="Subtitle preview"
      role="img"
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_40%,rgba(255,255,255,0.18),transparent_45%)]" />
      <div
        className={cn('absolute inset-x-0 flex justify-center px-6', style.position === 'top' && 'top-[7%]')}
        style={style.position === 'top' ? undefined : { bottom: `${7 + cueLift(style)}%` }}
      >
        <span
          className="rounded-xs px-2 py-0.5 text-center"
          style={{
            fontSize: `calc(clamp(0.9rem, 2.4vw, 1.25rem) * ${cueScale(style)})`,
            ...cuePreviewStyle(style),
          }}
        >
          I never thought I’d see this place again.
        </span>
      </div>
    </div>
  );
}
