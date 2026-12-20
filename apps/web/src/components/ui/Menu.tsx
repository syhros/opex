/** Styled Radix dropdown + context menu parts sharing one look. */
import * as DM from '@radix-ui/react-dropdown-menu';
import * as CM from '@radix-ui/react-context-menu';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const content =
  'glass z-[65] min-w-[13rem] overflow-hidden rounded-lg border border-line-2 bg-glass-strong p-1.5 shadow-pop animate-pop-in';
const item =
  'flex h-10 cursor-pointer select-none items-center gap-3 rounded-md px-3 text-base text-fg-0 outline-none data-[highlighted]:bg-bg-4 data-[disabled]:opacity-40 [&_svg]:size-4 [&_svg]:text-fg-2';

/**
 * Non-modal: a modal menu locks page scrolling, which hides the scrollbar and makes the whole
 * page reflow (posters jumped in size when the library switcher opened).
 */
export function DropdownMenu(props: DM.DropdownMenuProps) {
  return <DM.Root modal={false} {...props} />;
}
export const DropdownTrigger = DM.Trigger;

export function DropdownContent({
  children,
  align = 'end',
  side,
  className,
  container,
}: {
  children: ReactNode;
  align?: 'start' | 'end' | 'center';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  /** Portal target (e.g. the fullscreen player element). */
  container?: HTMLElement | null;
}) {
  return (
    <DM.Portal container={container ?? undefined}>
      <DM.Content align={align} side={side} sideOffset={6} collisionPadding={12} className={cn(content, className)}>
        {children}
      </DM.Content>
    </DM.Portal>
  );
}

export function DropdownItem({
  children,
  onSelect,
  icon,
  danger,
  disabled,
  testId,
}: {
  children: ReactNode;
  onSelect?: () => void;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <DM.Item className={cn(item, danger && 'text-danger [&_svg]:text-danger')} onSelect={onSelect} disabled={disabled} data-testid={testId}>
      {icon}
      <span className="flex-1">{children}</span>
    </DM.Item>
  );
}

export function DropdownSeparator() {
  return <DM.Separator className="my-1 h-px bg-line-1" />;
}

export function DropdownLabel({ children }: { children: ReactNode }) {
  return <DM.Label className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-fg-2">{children}</DM.Label>;
}

export const DropdownRadioGroup = DM.RadioGroup;
export function DropdownRadioItem({ value, children }: { value: string; children: ReactNode }) {
  return (
    <DM.RadioItem value={value} className={cn(item, 'pr-8')}>
      <span className="flex-1">{children}</span>
      <DM.ItemIndicator className="text-accent-text">●</DM.ItemIndicator>
    </DM.RadioItem>
  );
}

// Context menu (right-click on desktop, long-press on touch)
export const ContextMenu = CM.Root;
export const ContextTrigger = CM.Trigger;

export function ContextContent({ children }: { children: ReactNode }) {
  return (
    <CM.Portal>
      <CM.Content collisionPadding={12} className={content}>
        {children}
      </CM.Content>
    </CM.Portal>
  );
}

export function ContextItem({
  children,
  onSelect,
  icon,
  danger,
}: {
  children: ReactNode;
  onSelect?: () => void;
  icon?: ReactNode;
  danger?: boolean;
}) {
  return (
    <CM.Item className={cn(item, danger && 'text-danger [&_svg]:text-danger')} onSelect={onSelect}>
      {icon}
      <span className="flex-1">{children}</span>
    </CM.Item>
  );
}

export function ContextSeparator() {
  return <CM.Separator className="my-1 h-px bg-line-1" />;
}

export function ContextLabel({ children }: { children: ReactNode }) {
  return <CM.Label className="truncate px-3 py-1.5 text-xs font-semibold text-fg-2">{children}</CM.Label>;
}
