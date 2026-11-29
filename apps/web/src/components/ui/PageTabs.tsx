/**
 * The header and tab bar shared by Settings and Admin, so both pages look and behave alike:
 * a title row (with optional avatar and actions), pill tabs under it, and every tab in one
 * centred column (`PAGE_WIDTH`), so no tab is narrower or off to one side.
 */
import * as Tabs from '@radix-ui/react-tabs';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** The column that holds a settings-style page: full width up to a maximum, then centred. */
export const PAGE_WIDTH = 'mx-auto w-full max-w-7xl page-gutter';
/** Forms fill that column. */
export const FORM_WIDTH = 'w-full';

export function PageHeader({ title, subtitle, avatar, actions }: { title: string; subtitle?: ReactNode; avatar?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        {avatar}
        <div className="min-w-0">
          <h1 className="text-2xl font-bold lg:text-3xl">{title}</h1>
          {subtitle ? <p className="truncate text-sm text-fg-2">{subtitle}</p> : null}
        </div>
      </div>
      {actions}
    </div>
  );
}

export function PageTabList<T extends string>({ tabs, label }: { tabs: readonly { id: T; label: string }[]; label: string }) {
  return (
    <Tabs.List className="mb-6 flex flex-wrap gap-1" aria-label={label}>
      {tabs.map((t) => (
        <Tabs.Trigger
          key={t.id}
          value={t.id}
          className="h-10 shrink-0 rounded-pill px-4 text-sm font-medium text-fg-2 hover:text-fg-0 data-[state=active]:bg-bg-3 data-[state=active]:text-fg-0"
        >
          {t.label}
        </Tabs.Trigger>
      ))}
    </Tabs.List>
  );
}

/** A titled group of setting rows (the same card on both pages). */
export function SettingsSection({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn('mb-8', className)}>
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-fg-2">{title}</h2>
      <div className="divide-y divide-line-1 rounded-lg border border-line-2 bg-bg-1 px-4">{children}</div>
    </section>
  );
}
