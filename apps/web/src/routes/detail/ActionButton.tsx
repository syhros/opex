import { forwardRef } from 'react';
import { cn } from '@/lib/cn';

/**
 * A secondary title action: an icon with its name under it on phones (one row under Play, sharing it evenly),
 * an icon-and-name pill from sm up.
 */
export const ActionButton = forwardRef<
  HTMLButtonElement,
  { label: string; fullLabel: string; icon: React.ReactNode; pressed?: boolean; testId?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>
>(function ActionButton({ label, fullLabel, icon, pressed, testId, className, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-testid={testId}
      aria-label={fullLabel}
      title={fullLabel}
      aria-pressed={pressed}
      className={cn(
        'inline-flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md px-1 py-1 text-xs whitespace-nowrap font-medium text-fg-1 transition-colors hover:text-fg-0',
        'sm:h-12 sm:flex-none sm:flex-row sm:gap-2 sm:rounded-pill sm:border sm:border-line-2 sm:px-4 sm:text-sm sm:glass sm:hover:bg-bg-3',
        className,
      )}
      {...rest}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
});

