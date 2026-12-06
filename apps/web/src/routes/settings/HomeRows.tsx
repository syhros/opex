/**
 * Settings → Home: which rows Home shows and in what order (drag, or the arrow buttons), and the
 * TMDB lists on the Search page. Each person's own; saved as they change.
 */
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';
import { homeLayout, type HomeRowId, type UserPrefs } from '@opex/shared';
import { cn } from '@/lib/cn';
import { moveId, shiftId } from '@/lib/reorder';
import { IconButton } from '@/components/ui/Button';
import { SettingRow, Switch } from '@/components/ui/Controls';
import { SettingsSection } from '@/components/ui/Settings';

const ROW_NAMES: Record<HomeRowId, { title: string; note?: string }> = {
  continue: { title: 'Continue Watching' },
  'recent-movies': { title: 'Recently Added Films' },
  'recent-episodes': { title: 'Recently Added Episodes' },
  watchlist: { title: 'Watchlist' },
  playlists: { title: 'My Playlists' },
  because: { title: 'Because you watched…', note: 'Films like one you watched lately.' },
  'trending-movies': { title: 'Trending Films', note: 'This week on TMDB, in your library or not.' },
  'trending-shows': { title: 'Trending Series', note: 'This week on TMDB, in your library or not.' },
  gems: { title: 'Unwatched Gems', note: 'Well rated films you haven’t seen.' },
};

const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

export function HomeSettings({ prefs, set }: { prefs: UserPrefs; set: (patch: Partial<UserPrefs>) => void }) {
  const rows = homeLayout(prefs.homeRows);
  const ids = rows.map((r) => r.id);
  const save = (next: typeof rows) => set({ homeRows: next });
  const reorder = (nextIds: HomeRowId[]) => {
    if (nextIds !== ids) save(nextIds.map((id) => rows.find((r) => r.id === id)!));
  };
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) reorder(moveId(ids, active.id as HomeRowId, over.id as HomeRowId));
  };

  return (
    <>
      <SettingsSection title="Home rows" description="Turn rows on or off, and drag them into the order you like. Only you see your Home this way.">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} modifiers={[verticalOnly]}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul className="-mx-4 divide-y divide-line-1" data-testid="home-rows">
              {rows.map((r, i) => (
                <HomeRowItem
                  key={r.id}
                  id={r.id}
                  on={r.on}
                  first={i === 0}
                  last={i === rows.length - 1}
                  onToggle={(on) => save(rows.map((x) => (x.id === r.id ? { ...x, on } : x)))}
                  onShift={(d) => reorder(shiftId(ids, r.id, d))}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      </SettingsSection>
      <SettingsSection title="Search" description="Lists from TMDB on the Search page before you type, to find something new.">
        <SettingRow title="Popular" description="Films and series people are watching now.">
          <Switch label="Popular" checked={prefs.searchLists.popular} onCheckedChange={(v) => set({ searchLists: { ...prefs.searchLists, popular: v } })} />
        </SettingRow>
        <SettingRow title="Top rated" description="The best rated films and series of all time.">
          <Switch label="Top rated" checked={prefs.searchLists.topRated} onCheckedChange={(v) => set({ searchLists: { ...prefs.searchLists, topRated: v } })} />
        </SettingRow>
      </SettingsSection>
    </>
  );
}

function HomeRowItem({
  id,
  on,
  first,
  last,
  onToggle,
  onShift,
}: {
  id: HomeRowId;
  on: boolean;
  first: boolean;
  last: boolean;
  onToggle: (on: boolean) => void;
  onShift: (delta: number) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  const name = ROW_NAMES[id];
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('relative flex items-center gap-2 bg-bg-1 px-2 py-2', isDragging && 'z-10 rounded-md shadow-card ring-1 ring-line-2')}
      data-testid="home-row-setting"
      data-row={id}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        aria-label={`Reorder ${name.title}`}
        className="grid size-10 shrink-0 cursor-grab touch-none place-items-center rounded-md text-fg-2 hover:bg-bg-3 hover:text-fg-0 active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-5" />
      </button>
      <div className={cn('min-w-0 flex-1', !on && 'text-fg-2')}>
        <p className="text-base leading-snug font-medium">{name.title}</p>
        {name.note ? <p className="text-sm leading-snug text-fg-2">{name.note}</p> : null}
      </div>
      <div className="flex shrink-0 items-center">
        <IconButton label={`Move ${name.title} up`} size="sm" disabled={first} onClick={() => onShift(-1)}>
          <ChevronUp className="size-4" />
        </IconButton>
        <IconButton label={`Move ${name.title} down`} size="sm" disabled={last} onClick={() => onShift(1)}>
          <ChevronDown className="size-4" />
        </IconButton>
      </div>
      <Switch label={`Show ${name.title}`} checked={on} onCheckedChange={onToggle} />
    </li>
  );
}
