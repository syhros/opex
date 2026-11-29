import type { ItemSummary } from '@opex/shared';
import type { ReactNode } from 'react';
import { ScopedLink } from '@/components/ScopedLink';

interface Props {
  item: Pick<ItemSummary, 'id' | 'kind' | 'showId' | 'seasonNumber'>;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
  /** Link straight to the player instead of the detail page. */
  play?: boolean;
  onClick?: () => void;
  testId?: string;
}

/** Type-safe link to an item's detail page (or the player). */
export function ItemLink({ item, className, children, play, onClick, testId, ...rest }: Props) {
  const common = { className, onClick, 'aria-label': rest['aria-label'], draggable: false, 'data-testid': testId } as const;
  if (play) {
    return (
      <ScopedLink to="/watch/$itemId" params={{ itemId: String(item.id) }} {...common}>
        {children}
      </ScopedLink>
    );
  }
  switch (item.kind) {
    case 'movie':
      return (
        <ScopedLink to="/movie/$id" params={{ id: String(item.id) }} {...common}>
          {children}
        </ScopedLink>
      );
    case 'show':
      return (
        <ScopedLink to="/show/$id" params={{ id: String(item.id) }} {...common}>
          {children}
        </ScopedLink>
      );
    case 'season':
      return (
        <ScopedLink to="/show/$id" params={{ id: String(item.showId ?? item.id) }} search={{ season: item.seasonNumber ?? undefined }} {...common}>
          {children}
        </ScopedLink>
      );
    case 'episode':
      return (
        <ScopedLink to="/episode/$id" params={{ id: String(item.id) }} {...common}>
          {children}
        </ScopedLink>
      );
  }
}
