import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * The app's whole button vocabulary. Pick by role, not by look:
 * - primary: the one main action on a screen (Play, Save, Add).
 * - secondary: every other action on a normal surface.
 * - glass: the same, but sitting on artwork or video (detail heroes, the player).
 * - ghost: low-emphasis actions in toolbars and lists.
 * - danger: destructive actions.
 * Links that should look like buttons use `buttonClass()` so they match exactly.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'glass';
type Variant = ButtonVariant;
type Size = 'sm' | 'md' | 'lg';

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg hover:brightness-110 active:brightness-95',
  secondary: 'bg-bg-3 text-fg-0 hover:bg-bg-4 border border-line-1',
  ghost: 'text-fg-1 hover:text-fg-0 hover:bg-bg-3',
  danger: 'bg-danger text-white hover:brightness-110',
  glass: 'glass text-fg-0 border border-line-2 hover:bg-bg-3',
};

const sizes: Record<Size, string> = {
  sm: 'h-9 px-3.5 text-sm gap-1.5',
  md: 'h-11 px-5 text-base gap-2',
  lg: 'h-12 px-6 text-md gap-2.5',
};

const base =
  'inline-flex shrink-0 select-none items-center justify-center rounded-pill font-semibold whitespace-nowrap ' +
  'transition-[background-color,filter,color,transform] duration-[var(--dur-fast)] ease-out active:scale-[0.98] ' +
  'disabled:opacity-50 disabled:active:scale-100';

/** Classes for anything that should look like a `Button`, such as an `<a>` or a router `Link`. */
export function buttonClass({ variant = 'secondary', size = 'md' }: { variant?: Variant; size?: Size } = {}): string {
  return cn(base, variants[variant], sizes[size]);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, loading, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(buttonClass({ variant, size }), className)}
      {...rest}
    >
      {loading ? <Spinner className="size-4" /> : icon}
      {children}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  variant?: 'ghost' | 'secondary' | 'glass' | 'primary' | 'plain';
  size?: 'sm' | 'md' | 'lg';
  pressed?: boolean;
}

const iconSizes = { sm: 'size-9', md: 'size-11', lg: 'size-12' };
const iconVariants = {
  ghost: 'text-fg-1 hover:text-fg-0 hover:bg-bg-3',
  secondary: 'bg-bg-3 text-fg-0 hover:bg-bg-4 border border-line-1',
  glass: 'glass text-fg-0 border border-line-2 hover:bg-bg-3',
  primary: 'bg-accent text-accent-fg hover:brightness-110',
  plain: 'text-on-media hover:bg-white/10',
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = 'ghost', size = 'md', pressed, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-pill transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-out active:scale-95 disabled:opacity-40',
        iconSizes[size],
        iconVariants[variant],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cn('animate-spin', className)} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
