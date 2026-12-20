import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** The page heading style every top-level page shares (Library, Search, Lists, Continue…). */
export const PAGE_TITLE = 'text-2xl font-bold tracking-tight lg:text-3xl';

/**
 * A page's title row: the same size, weight, height and space below on every page, with the
 * page's own actions (sort, edit…) at the right.
 */
export function PageHeader({ title, children, className }: { title: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-5 flex min-h-10 items-center gap-2 sm:gap-3', className)}>
      <h1 className={cn('mr-auto flex min-w-0 items-center', PAGE_TITLE)}>{title}</h1>
      {children}
    </div>
  );
}
