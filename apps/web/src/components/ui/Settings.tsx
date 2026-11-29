/**
 * Building blocks of the Settings page (one page for your own settings and, for admins, the
 * server's). Each section has its notes on the left and a card of settings on the right; a
 * row of the card holds one setting, or two or three that belong together (`SettingCells`).
 * Server changes wait for the save bar, which stays pinned to the bottom while there are any.
 */
import { Children, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button } from './Button';

/** The column that holds the page: full width up to a maximum, then centred. */
export const PAGE_WIDTH = 'mx-auto w-full max-w-7xl page-gutter';

/** The card the settings of a section sit in. */
export const SETTINGS_CARD = 'min-w-0 divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1 px-4';

export function SettingsSection({
  title,
  description,
  children,
  className,
  bare,
  testId,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The content draws its own surface (a list, a panel) instead of sitting in a card. */
  bare?: boolean;
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      className={cn(
        'grid grid-cols-1 gap-3 border-t border-line-1 py-6 first:border-t-0 first:pt-0 xl:grid-cols-[12rem_minmax(0,1fr)] xl:gap-8',
        className,
      )}
    >
      <div className="xl:pt-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {description ? <p className="mt-1 text-sm text-fg-2">{description}</p> : null}
      </div>
      <div className={bare ? 'min-w-0' : SETTINGS_CARD}>{children}</div>
    </section>
  );
}

/**
 * Two or three related settings on one row of a card (side by side from tablet width up,
 * stacked on phones). Put a setting on its own row when it has a long explanation or a wide
 * control, or when nothing else is about the same thing.
 */
export function SettingCells({ children }: { children: ReactNode }) {
  const cells = Children.toArray(children).filter(Boolean);
  return (
    <div
      className={cn(
        '-mx-4 grid grid-cols-1 divide-y divide-line-1 md:divide-x md:divide-y-0',
        cells.length >= 3 ? 'md:grid-cols-3' : 'md:grid-cols-2',
      )}
    >
      {cells.map((c, i) => (
        <div key={i} className="min-w-0 px-4">
          {c}
        </div>
      ))}
    </div>
  );
}

/** The bar that saves or discards unsaved changes; pinned to the bottom of the screen while there are any. */
export function SaveBar({
  changes,
  saving,
  onSave,
  onDiscard,
}: {
  changes: number;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  if (changes === 0) return null;
  return (
    <div className="sticky bottom-[calc(var(--tabbar-h)+var(--safe-bottom)+0.75rem)] z-30 mt-auto lg:bottom-0">
      <div
        role="region"
        aria-label="Unsaved changes"
        data-testid="save-bar"
        className="glass flex items-center justify-between gap-3 rounded-pill border border-line-2 bg-glass-strong py-2 pr-2 pl-5 shadow-pop lg:rounded-none lg:rounded-t-lg lg:border-b-0 lg:py-3 lg:pr-4"
      >
        <span className="text-sm text-fg-1">
          {changes === 1 ? '1 unsaved change' : `${changes} unsaved changes`}
        </span>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={onDiscard} disabled={saving}>
            Discard
          </Button>
          <Button size="sm" variant="primary" loading={saving} onClick={onSave}>
            Save changes
          </Button>
        </div>
      </div>
    </div>
  );
}
