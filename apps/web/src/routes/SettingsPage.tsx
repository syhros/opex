/**
 * Settings: one page for your own settings and, for admins, the server's. A sidebar lists the
 * sections and searches every setting (a row of chips on phones); each section's settings sit
 * in cards with their notes on the left. Your settings save as you change them; server settings wait for the save bar.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { LogOut, Search } from 'lucide-react';
import { QUALITY_OPTIONS, languageName, type UserPrefs } from '@opex/shared';
import { cn } from '@/lib/cn';
import { useDocumentTitle } from '@/lib/hooks';
import { useServerVersion } from '@/lib/version';
import { cueLift, cuePreviewStyle, cueScale } from '@/lib/subtitles';
import { toast } from '@/lib/toast';
import { SubtitleStyleControls } from '@/components/SubtitleStyleControls';
import { InstallCard } from '@/components/InstallApp';
import { DeviceList } from '@/components/DeviceList';
import { DownloadsCard } from '@/components/offline/OfflineControls';
import { useLogout, useMe, usePrefs, useUpdatePrefs } from '@/queries/auth';
import { useAttention } from '@/queries/admin';
import { Button } from '@/components/ui/Button';
import { Segmented, Select, SettingRow, Switch, chipClass } from '@/components/ui/Controls';
import { SaveBar, SettingCells, SettingsSection } from '@/components/ui/Settings';
import { Skeleton } from '@/components/ui/States';
import { FriendsTab } from '@/routes/friends/FriendsTab';
import { HomeSettings } from '@/routes/settings/HomeRows';
import { DownloadsDraftProvider, useDownloadsDraft } from '@/routes/settings/downloadsDraft';
import { ServerDraftProvider, useOptionalServerDraft } from '@/routes/settings/serverDraft';
import {
  SERVER_SECTIONS,
  SETTINGS_INDEX,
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
    // lg:-mb-12 cancels the shell's bottom padding, so the sidebar runs to the bottom of the
    // screen and the save bar sits flush on it.
    <div className="pt-[calc(var(--safe-top)+1.25rem)] lg:-mb-12 lg:flex lg:pt-0">
      <SettingsNav current={section} isAdmin={isAdmin} />
      {/* At least a screen tall, so the save bar sits at the bottom of the screen even under a short section. */}
      <div className="page-gutter flex min-w-0 flex-1 flex-col lg:min-h-[calc(100dvh-var(--topnav-h))] lg:pt-8">
        <div className="mx-auto flex w-full max-w-[100rem] flex-1 flex-col" data-settings-content>
          <header className="mb-4 flex flex-wrap items-end justify-between gap-3 lg:mb-6">
            <div className="min-w-0">
              <p className="text-sm text-fg-2 max-lg:hidden">{server ? 'Server · admin' : 'You'}</p>
              <h1 className="text-xl font-bold sm:text-2xl lg:text-3xl">{meta.label}</h1>
              <p className="mt-0.5 text-xs text-fg-2 sm:text-sm lg:mt-1">{meta.description}</p>
            </div>
          </header>
          <InstallCard className="mb-6 lg:hidden" />
          {section === 'playback' ? <DownloadsCard className="mb-6" /> : null}
          {server ? (
            <Suspense fallback={<Skeleton className="h-96" />}>
              <ServerSection id={section} />
            </Suspense>
          ) : (
            <UserSection id={section} />
          )}
          {!server ? <SignOut className="mt-8 lg:hidden" /> : null}
          <VersionLine className="mt-4 lg:hidden" />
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

interface SearchHit {
  section: SectionId;
  title: string;
  terms?: string;
}

/** Settings whose name, section or extra words hold every word typed, best matches first. */
function searchSettings(q: string, isAdmin: boolean): SearchHit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const sections = [...USER_SECTIONS, ...(isAdmin ? SERVER_SECTIONS : [])];
  const all: SearchHit[] = [
    ...sections.map((x) => ({ section: x.id, title: x.label })),
    ...SETTINGS_INDEX.filter((e) => isAdmin || !isServerSection(e.section)),
  ];
  const first = words[0]!;
  return all
    .filter((e) => {
      const hay = `${e.title} ${e.terms ?? ''} ${sectionMeta(e.section).label}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .map((e) => ({ e, rank: e.title.toLowerCase().startsWith(first) ? 0 : e.title.toLowerCase().includes(first) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 12)
    .map((x) => x.e);
}

/**
 * Scrolls to the setting called `title` once its section has rendered (server sections load
 * on demand) and lights it up for a moment.
 */
function revealSetting(title: string) {
  const want = title.toLowerCase();
  let tries = 0;
  const find = () => {
    const root = document.querySelector('[data-settings-content]');
    if (!root) return null;
    const els = root.querySelectorAll<HTMLElement>(
      'section h2, section label, section p, section legend, section button, section [aria-label]',
    );
    for (const el of els) {
      const label = (el.getAttribute('aria-label') ?? '').toLowerCase();
      const text = (el.textContent ?? '').trim().toLowerCase();
      if (text.startsWith(want) || label.startsWith(want)) return el;
    }
    return null;
  };
  const tick = () => {
    const el = find();
    if (!el) {
      if (tries++ < 30) window.setTimeout(tick, 100);
      return;
    }
    // A cell of a row of settings, else the row, else the whole section.
    const target = el.closest<HTMLElement>('[data-setting-cell], [data-setting-row], section') ?? el;
    fitFlash(target);
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('settings-flash');
    void target.offsetWidth; // restart the animation
    target.classList.add('settings-flash');
    window.setTimeout(() => target.classList.remove('settings-flash'), 1900);
  };
  tick();
}

/**
 * Sizes the flash to fill the setting's whole box: a row sitting in the card's padding is
 * stretched to the card's sides, and corners that meet the card's corners are rounded to match.
 */
function fitFlash(target: HTMLElement) {
  const card = target.closest<HTMLElement>('[data-settings-card]');
  const vars = ['--flash-l', '--flash-r', '--flash-tl', '--flash-tr', '--flash-br', '--flash-bl'];
  vars.forEach((v) => target.style.removeProperty(v));
  if (!card) return;
  const c = card.getBoundingClientRect();
  const t = target.getBoundingClientRect();
  const border = parseFloat(getComputedStyle(card).borderLeftWidth) || 0;
  const inner = { left: c.left + border, right: c.right - border, top: c.top + border, bottom: c.bottom - border };
  // Only a row placed straight in the card sits inside its padding; cells and split rows already reach the sides.
  const bleed = target.parentElement === card;
  const left = bleed ? inner.left : t.left;
  const right = bleed ? inner.right : t.right;
  if (bleed) {
    target.style.setProperty('--flash-l', `${left - t.left}px`);
    target.style.setProperty('--flash-r', `${t.right - right}px`);
  }
  const r = `${Math.max(0, (parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0) - border)}px`;
  const near = (a: number, b: number) => Math.abs(a - b) < 2;
  const top = near(t.top, inner.top);
  const bottom = near(t.bottom, inner.bottom);
  const atLeft = near(left, inner.left);
  const atRight = near(right, inner.right);
  if (top && atLeft) target.style.setProperty('--flash-tl', r);
  if (top && atRight) target.style.setProperty('--flash-tr', r);
  if (bottom && atRight) target.style.setProperty('--flash-br', r);
  if (bottom && atLeft) target.style.setProperty('--flash-bl', r);
}

function SettingsNav({ current, isAdmin }: { current: SectionId; isAdmin: boolean }) {
  const me = useMe();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLElement>(null);
  // The list is taller than a laptop screen (and a row of chips on a phone): keep the open
  // section's link in sight, or on Backups, Usage or Logs nothing showed which page this was.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    for (const el of nav.querySelectorAll<HTMLElement>('[aria-current="page"]')) {
      if (el.offsetParent === null) continue; // the chips on a laptop, the list on a phone
      const box = el.parentElement;
      if (box && box.scrollWidth > box.clientWidth) box.scrollLeft = el.offsetLeft - box.offsetLeft - (box.clientWidth - el.offsetWidth) / 2;
      const r = el.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      if (nav.scrollHeight > nav.clientHeight && (r.top < n.top || r.bottom > n.bottom)) nav.scrollTop += r.top - n.top - n.height / 2;
    }
  }, [current]);
  const hits = useMemo(() => searchSettings(q, isAdmin), [q, isAdmin]);
  const searching = q.trim().length > 0;

  // "/" searches settings here (the top bar's search is hidden on this page).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pick = (hit: SearchHit) => {
    setQ('');
    setActive(0);
    const isSection = !SETTINGS_INDEX.includes(hit as (typeof SETTINGS_INDEX)[number]);
    void navigate({ to: '/settings', search: { section: hit.section } }).then(() => {
      if (isSection) window.scrollTo({ top: 0, behavior: 'smooth' });
      else revealSetting(hit.title);
    });
  };

  const link = (id: SectionId, label: string, extra?: ReactNode) => (
    <Link
      key={id}
      to="/settings"
      search={{ section: id }}
      aria-current={current === id ? 'page' : undefined}
      className={cn(
        'flex h-[34px] items-center justify-between gap-2 rounded-md px-3 text-sm',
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
  const groupLabel = 'px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-fg-2';
  return (
    <nav
      ref={navRef}
      aria-label="Settings"
      className="page-gutter mb-4 flex flex-col gap-3 lg:sticky lg:top-[var(--topnav-h)] lg:mb-0 lg:h-[calc(100dvh-var(--topnav-h))] lg:w-[248px] lg:shrink-0 lg:gap-5 lg:overflow-y-auto lg:border-r lg:border-line-1 lg:bg-bg-1 lg:px-3.5 lg:py-7"
    >
      {/* On a phone the account line is in Account; the header stays short so the section shows sooner. */}
      <div className="hidden items-center gap-3 lg:flex lg:px-1.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-pill bg-bg-3 text-lg font-bold uppercase">
          {me.data?.username.slice(0, 1)}
        </span>
        <div className="min-w-0">
          <p className="text-[15px] font-semibold">Settings</p>
          <p className="truncate text-xs text-fg-2">
            {me.data?.username} · {isAdmin ? 'Administrator' : 'Member'}
          </p>
        </div>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-2" aria-hidden />
        <input
          ref={input}
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, hits.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter' && hits[active]) {
              e.preventDefault();
              pick(hits[active]);
            } else if (e.key === 'Escape') setQ('');
          }}
          placeholder="Search settings"
          aria-label="Search settings"
          aria-controls="settings-search-results"
          data-testid="settings-search"
          className="h-9 w-full rounded-md border border-line-2 bg-bg-2 pr-3 pl-9 text-sm outline-none focus:border-accent"
        />
      </div>

      {searching ? (
        <ul id="settings-search-results" className="flex flex-col gap-0.5" data-testid="settings-search-results">
          {hits.length === 0 ? <li className="px-3 py-2 text-sm text-fg-2">No settings match.</li> : null}
          {hits.map((h, i) => (
            <li key={`${h.section}-${h.title}`}>
              <button
                type="button"
                onClick={() => pick(h)}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  'flex w-full flex-col items-start rounded-md px-3 py-1.5 text-left',
                  i === active ? 'bg-bg-3' : 'hover:bg-bg-2',
                )}
              >
                <span className="text-sm text-fg-0">{h.title}</span>
                <span className="text-xs text-fg-2">{sectionMeta(h.section).label}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          {/* Phones and tablets: every section as a scrolling row of chips. */}
          <div className="no-scrollbar fade-right -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:hidden">
            {USER_SECTIONS.map((x) => chip(x.id, x.label))}
            {isAdmin ? (
              <>
                <span className="mx-1 w-px shrink-0 self-stretch bg-line-2" aria-hidden />
                {SERVER_SECTIONS.map((x) => chip(x.id, x.label))}
              </>
            ) : null}
          </div>

          <div className="hidden flex-col gap-5 lg:flex">
            <div className="flex flex-col gap-0.5">
              <p className={groupLabel}>You</p>
              {USER_SECTIONS.map((x) => link(x.id, x.label))}
            </div>
            {isAdmin ? (
              <div className="flex flex-col gap-0.5">
                <p className={cn(groupLabel, 'flex justify-between')}>
                  Server <span className="font-medium normal-case tracking-normal text-fg-3">Admin</span>
                </p>
                {SERVER_SECTIONS.map((x) => link(x.id, x.label, x.id === 'attention' ? <AttentionCount /> : null))}
              </div>
            ) : null}
          </div>
        </>
      )}
      <div className="mt-auto hidden pt-2 lg:block">
        <SignOut />
        <VersionLine className="mt-3" />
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

/** "opex 1.0.4": which version this server runs. */
function VersionLine({ className }: { className?: string }) {
  const version = useServerVersion();
  if (!version) return null;
  return (
    <p className={cn('text-center text-xs text-fg-3', className)} data-testid="opex-version">
      opex {version}
    </p>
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
            <SettingRow
              title="Skip intros"
              htmlFor="p-skipintro"
              description="Skip automatically skips the intro when you play on from the episode before, so each sitting starts with it. A button lets you watch it after all."
            >
              <Select id="p-skipintro" value={prefs.skipIntro} onChange={(e) => set({ skipIntro: e.target.value as UserPrefs['skipIntro'] })} className="w-48">
                <option value="button">Show a button</option>
                <option value="auto">Skip automatically</option>
                <option value="off">Don’t offer</option>
              </Select>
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
            <div className="py-4">
              <SubtitlePreview style={prefs.subtitleStyle} className="aspect-video max-h-80 w-full xl:aspect-[21/9]" />
            </div>
            <SubtitleStyleControls style={prefs.subtitleStyle} onChange={setStyle} divided />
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
    case 'home':
      return <HomeSettings prefs={prefs} set={set} />;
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
    case 'account':
      return (
        <SettingsSection
          title="Signed-in devices"
          description="Everywhere you’re signed in to opex. Sign out a phone you’ve lost or a computer you’ve stopped using: it has to sign in again."
          bare
        >
          <DeviceList />
        </SettingsSection>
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

export function SubtitlePreview({ style, className }: { style: UserPrefs['subtitleStyle']; className?: string }) {
  return (
    <div
      className={cn('relative overflow-hidden rounded-md', className ?? 'aspect-video')}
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
