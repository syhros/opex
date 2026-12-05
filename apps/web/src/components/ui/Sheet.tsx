/**
 * Sheets & dialogs on Radix Dialog (focus trap, Esc, scroll lock, aria wiring).
 * side="auto": bottom sheet on phones, side panel on desktop (≥1024px).
 */
import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { IconButton } from './Button';

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** Visually hide the title (still announced). */
  hideTitle?: boolean;
  side?: 'auto' | 'bottom' | 'right' | 'center';
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** Darker, translucent styling for use over video. */
  overlayStyle?: 'default' | 'media';
  testId?: string;
  /** Portal target (e.g. the fullscreen player element). */
  container?: HTMLElement | null;
  /** Below 1024px: hide all but [data-peek-keep] content so what's behind shows through. */
  peek?: boolean;
  /** Side panel (or centred dialog) width on desktop (a className can't override the default: classes don't merge). */
  width?: keyof typeof PANEL_WIDTHS;
}

const PANEL_WIDTHS = { md: 'max-w-md', lg: 'max-w-2xl', xl: 'max-w-5xl' } as const;
const PANEL_WIDTHS_LG = { md: 'lg:max-w-md', lg: 'lg:max-w-2xl', xl: 'lg:max-w-5xl xl:max-w-6xl' } as const;

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  hideTitle,
  side = 'auto',
  children,
  footer,
  className,
  overlayStyle = 'default',
  testId,
  container,
  peek,
  width = 'md',
}: SheetProps) {
  const position = {
    bottom: 'inset-x-0 bottom-0 max-h-[88dvh] rounded-t-xl animate-sheet-up pb-safe',
    right: `inset-y-0 right-0 w-full ${PANEL_WIDTHS[width]} animate-sheet-right`,
    center:
      `left-1/2 top-1/2 w-[calc(100%-2rem)] ${width === 'md' ? 'max-w-lg' : PANEL_WIDTHS[width]} -translate-x-1/2 -translate-y-1/2 rounded-xl max-h-[85dvh] animate-pop-in`,
    auto: `inset-x-0 bottom-0 max-h-[88dvh] rounded-t-xl animate-sheet-up pb-safe lg:inset-x-auto lg:inset-y-0 lg:right-0 lg:bottom-auto lg:h-full lg:max-h-none lg:w-full ${PANEL_WIDTHS_LG[width]} lg:rounded-none lg:rounded-l-xl lg:animate-sheet-right lg:pb-0`,
  }[side];
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal container={container ?? undefined}>
        <D.Overlay
          data-peek-overlay={peek ? 'true' : undefined}
          className={cn('fixed inset-0 z-[60] animate-fade-in transition-opacity', overlayStyle === 'media' ? 'bg-black/40' : 'bg-black/55')}
        />
        <D.Content
          data-testid={testId}
          data-peek={peek ? 'true' : undefined}
          data-sheet-side={side}
          className={cn(
            'fixed z-[60] flex flex-col border border-line-2 shadow-pop outline-none',
            overlayStyle === 'media' ? 'glass bg-glass-strong text-fg-0' : 'bg-bg-1',
            position,
            className,
          )}
        >
          {side === 'bottom' || side === 'auto' ? (
            <div className={cn('mx-auto mt-2 h-1 w-10 shrink-0 rounded-pill bg-line-3', side === 'auto' && 'lg:hidden')} aria-hidden />
          ) : null}
          <div className={cn('flex items-center gap-3 px-5 pt-3 pb-2', hideTitle && 'sr-only')}>
            <D.Title className="flex-1 text-lg font-semibold">{title}</D.Title>
            <D.Close asChild>
              <IconButton label="Close" size="sm">
                <X className="size-5" />
              </IconButton>
            </D.Close>
          </div>
          {description ? (
            <D.Description className="px-5 pb-2 text-sm text-fg-2">{description}</D.Description>
          ) : (
            <D.Description className="sr-only">{title}</D.Description>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
          {footer ? <div className="border-t border-line-1 px-5 py-3">{footer}</div> : null}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

export function Dialog(props: Omit<SheetProps, 'side'>) {
  return <Sheet {...props} side="center" />;
}
