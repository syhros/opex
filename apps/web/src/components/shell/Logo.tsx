import { cn } from '@/lib/cn';

/** The opex mark: a ring with a play wedge, plus the lowercase wordmark. */
export function Logo({ className, wordmark = true }: { className?: string; wordmark?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-fg-0', className)}>
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden="true">
        <circle cx="16" cy="16" r="10.5" fill="none" stroke="var(--accent)" strokeWidth="3.6" />
        <path d="M14.4 12.2 19.8 16l-5.4 3.8z" fill="var(--accent)" stroke="var(--accent)" strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
      {wordmark ? <span className="text-xl font-bold tracking-[-0.04em]">opex</span> : null}
    </span>
  );
}
