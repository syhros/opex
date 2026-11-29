import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronRight, LogOut, Shield } from 'lucide-react';
import { QUALITY_OPTIONS, languageName, type UserPrefs } from '@opex/shared';
import { cn } from '@/lib/cn';
import { useDocumentTitle } from '@/lib/hooks';
import { cueLift, cuePreviewStyle, cueScale } from '@/lib/subtitles';
import { SubtitleStyleControls } from '@/components/SubtitleStyleControls';
import { useLogout, useMe, usePrefs, useUpdatePrefs } from '@/queries/auth';
import { Button } from '@/components/ui/Button';
import { Segmented, Select, SettingRow, Switch } from '@/components/ui/Controls';
import { toast } from '@/lib/toast';
import { FriendsTab } from '@/routes/friends/FriendsTab';
import * as Tabs from '@radix-ui/react-tabs';
import { FORM_WIDTH, PAGE_WIDTH, PageHeader, PageTabList, SettingsSection } from '@/components/ui/PageTabs';

const LANGS = [
  'eng',
  'fre',
  'ger',
  'spa',
  'ita',
  'por',
  'dut',
  'swe',
  'nor',
  'dan',
  'fin',
  'pol',
  'rus',
  'tur',
  'ara',
  'hin',
  'jpn',
  'kor',
  'chi',
];

const Section = SettingsSection;

export function SettingsPage() {
  useDocumentTitle('Settings');
  const me = useMe();
  const prefs = usePrefs();
  const update = useUpdatePrefs();
  const logout = useLogout();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { tab?: 'friends' };
  const tab = search.tab === 'friends' ? 'friends' : 'profile';

  const set = (patch: Partial<UserPrefs>) =>
    update.mutate(patch, {
      onError: () => toast({ title: 'Couldn’t save that setting', variant: 'error' }),
    });
  const setStyle = (patch: Partial<UserPrefs['subtitleStyle']>) =>
    set({ subtitleStyle: { ...prefs.subtitleStyle, ...patch } });

  return (
    <div className={cn(PAGE_WIDTH, 'pt-[calc(var(--safe-top)+1.25rem)] lg:pt-8')}>
      <PageHeader
        title="Settings"
        subtitle={`${me.data?.username ?? ''} · ${me.data?.isAdmin ? 'Administrator' : 'Member'}`}
        avatar={
          <span className="grid size-11 shrink-0 place-items-center rounded-pill bg-bg-3 text-lg font-bold uppercase">
            {me.data?.username.slice(0, 1)}
          </span>
        }
      />
      <Tabs.Root
        value={tab}
        onValueChange={(v) =>
          void navigate({
            to: '/settings',
            search: { tab: v === 'friends' ? 'friends' : undefined },
            replace: true,
          })
        }
      >
        <PageTabList
          label="Settings sections"
          tabs={[
            { id: 'profile', label: 'Profile' },
            { id: 'friends', label: 'Friends' },
          ]}
        />
      </Tabs.Root>
      <div className={FORM_WIDTH}>
        {tab === 'friends' ? (
          <FriendsTab />
        ) : (
          <>
            <Section title="Playback">
              <SettingRow
                title="Audio language"
                description="Preferred audio track when a file has several."
                htmlFor="p-audio"
              >
                <Select
                  id="p-audio"
                  value={prefs.audioLanguage}
                  onChange={(e) => set({ audioLanguage: e.target.value })}
                  className="w-40"
                >
                  {LANGS.map((l) => (
                    <option key={l} value={l}>
                      {languageName(l)}
                    </option>
                  ))}
                </Select>
              </SettingRow>
              <SettingRow title="Subtitle language" htmlFor="p-sublang">
                <Select
                  id="p-sublang"
                  value={prefs.subtitleLanguage}
                  onChange={(e) => set({ subtitleLanguage: e.target.value })}
                  className="w-40"
                >
                  {LANGS.map((l) => (
                    <option key={l} value={l}>
                      {languageName(l)}
                    </option>
                  ))}
                </Select>
              </SettingRow>
              <div className="py-3.5">
                <p className="mb-1 text-base font-medium">Subtitles</p>
                <p className="mb-3 text-sm text-fg-2">
                  Forced only shows foreign-language dialogue when the audio is in your language.
                </p>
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
              </div>
              <SettingRow
                title="Default quality"
                description="Auto measures your connection each session."
                htmlFor="p-quality"
              >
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
              <SettingRow
                title="Autoplay next episode"
                description="Count down and play the next episode when credits start."
              >
                <Switch
                  label="Autoplay next episode"
                  checked={prefs.autoplayNext}
                  onCheckedChange={(v) => set({ autoplayNext: v })}
                />
              </SettingRow>
              <SettingRow title="Skip back / forward" htmlFor="p-skipb">
                <div className="flex gap-2">
                  <Select
                    id="p-skipb"
                    aria-label="Skip back seconds"
                    value={prefs.skipBackS}
                    onChange={(e) => set({ skipBackS: Number(e.target.value) })}
                    className="w-24"
                  >
                    {[5, 10, 15, 30].map((s) => (
                      <option key={s} value={s}>
                        −{s}s
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Skip forward seconds"
                    value={prefs.skipForwardS}
                    onChange={(e) => set({ skipForwardS: Number(e.target.value) })}
                    className="w-24"
                  >
                    {[10, 15, 30, 60].map((s) => (
                      <option key={s} value={s}>
                        +{s}s
                      </option>
                    ))}
                  </Select>
                </div>
              </SettingRow>
            </Section>

            <Section title="Subtitle appearance">
              <div className="py-4">
                <SubtitlePreview style={prefs.subtitleStyle} />
              </div>
              <div className="py-2">
                <SubtitleStyleControls style={prefs.subtitleStyle} onChange={setStyle} />
              </div>
              <SettingRow
                title="Styled ASS subtitles"
                description="Show anime/fansub ASS subtitles with their own fonts, colours and positions. Off: plain text using the style above."
              >
                <Switch
                  label="Styled ASS subtitles"
                  checked={prefs.styledSubtitles}
                  onCheckedChange={(v) => set({ styledSubtitles: v })}
                />
              </SettingRow>
            </Section>

            <Section title="Appearance">
              <div className="py-3.5">
                <p className="mb-3 text-base font-medium">Theme</p>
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
              </div>
            </Section>

            <Section title="Friends’ libraries">
              <div className="py-3.5">
                <p className="text-base font-medium">How friends’ libraries show</p>
                <p className="mb-3 mt-0.5 text-sm text-fg-2">
                  Separate: each friend’s libraries have their own pages. Joined: their films and TV sit in your own Films and TV, one copy of each title (yours first), marked with a friend icon.
                </p>
                <Segmented
                  label="Friends’ libraries"
                  value={prefs.joinedLibraries ? 'joined' : 'separate'}
                  onChange={(v) => set({ joinedLibraries: v === 'joined' })}
                  options={[
                    { value: 'separate', label: 'Separate' },
                    { value: 'joined', label: 'Joined' },
                  ]}
                />
              </div>
            </Section>

            <Section title="Experimental">
              <SettingRow
                title="Stream window"
                description="Adds a button to the player that opens a clean copy of the picture in its own window, for sharing in Discord and similar apps. Still being worked on."
              >
                <Switch
                  label="Stream window"
                  checked={prefs.streamWindow}
                  onCheckedChange={(v) => set({ streamWindow: v })}
                />
              </SettingRow>
            </Section>

            {me.data?.isAdmin ? (
              <Section title="Server">
                <Link to="/admin" className="flex items-center gap-3 py-4 hover:text-accent-text">
                  <Shield className="size-5 text-fg-2" />
                  <span className="flex-1 font-medium">Admin</span>
                  <span className="text-sm text-fg-2">Dashboard, libraries, transcoding, logs</span>
                  <ChevronRight className="size-4 text-fg-3" />
                </Link>
              </Section>
            ) : null}

            <Button
              variant="secondary"
              className="mb-8 w-full"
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
          </>
        )}
      </div>
    </div>
  );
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
        className={cn(
          'absolute inset-x-0 flex justify-center px-6',
          style.position === 'top' && 'top-[7%]',
        )}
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
