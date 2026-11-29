/** Small form/selection controls: Chip, Segmented, Switch, Select, Field. */
import * as RSwitch from '@radix-ui/react-switch';
import type { ReactNode, SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

/** The look of a selectable pill (filters, season pickers). Use `Chip` for a toggle; this for tabs and links. */
export function chipClass(active: boolean | undefined): string {
  return cn(
    'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-pill border px-3.5 text-sm font-medium transition-colors duration-[var(--dur-fast)]',
    active ? 'border-transparent bg-fg-0 text-bg-0' : 'border-line-2 bg-bg-1 text-fg-1 hover:border-line-3 hover:text-fg-0',
  );
}

export function Chip({
  active,
  children,
  count,
  className,
  ...rest
}: { active?: boolean; count?: number | null; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(chipClass(active), className)}
      {...rest}
    >
      {children}
      {count != null ? <span className={cn('tabular text-xs', active ? 'opacity-70' : 'text-fg-2')}>{count}</span> : null}
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex rounded-pill border border-line-2 bg-bg-1 p-1', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-9 rounded-pill px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-[var(--dur-fast)] sm:min-w-[4.5rem] sm:px-3',
            value === o.value ? 'bg-bg-4 text-fg-0' : 'text-fg-2 hover:text-fg-0',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  label,
  id,
  disabled,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}) {
  return (
    <RSwitch.Root
      id={id}
      disabled={disabled}
      checked={checked}
      onCheckedChange={onCheckedChange}
      aria-label={label}
      className="relative h-7 w-12 shrink-0 rounded-pill bg-bg-4 transition-colors duration-[var(--dur-fast)] data-[state=checked]:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
    >
      <RSwitch.Thumb className="block size-6 translate-x-0.5 rounded-pill bg-white shadow transition-transform duration-[var(--dur-fast)] ease-out data-[state=checked]:translate-x-[1.375rem]" />
    </RSwitch.Root>
  );
}

/** Select heights. `.field` has a 44px minimum, so the smaller sizes lift it (a plain h-9 class can't). */
const SELECT_SIZES = { md: 'h-11', sm: 'h-9 min-h-0 py-0 text-sm', xs: 'h-8 min-h-0 py-0 text-xs' } as const;

export function Select({ className, children, uiSize = 'md', ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { uiSize?: keyof typeof SELECT_SIZES }) {
  return (
    <select className={cn('field cursor-pointer', SELECT_SIZES[uiSize], className)} {...rest}>
      {children}
    </select>
  );
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium text-fg-1">
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs text-fg-2">{hint}</p> : null}
    </div>
  );
}

/** Settings row: label + description on the left, control on the right. */
export function SettingRow({ title, description, children, htmlFor }: { title: string; description?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    // Wraps on narrow screens: the control drops under its label rather than squeezing it.
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5" data-setting-row>
      <div className="min-w-0 flex-1 basis-28">
        <label htmlFor={htmlFor} className="block text-base font-medium">
          {title}
        </label>
        {description ? <div className="text-sm text-fg-2">{description}</div> : null}
      </div>
      <div className="max-w-full shrink-0">{children}</div>
    </div>
  );
}
