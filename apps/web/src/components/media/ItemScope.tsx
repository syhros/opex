import type { ItemSummary } from '@opex/shared';
import type { ReactNode } from 'react';
import { ItemScopeContext } from '@/lib/itemScope';

/** A friend's title (joined libraries, the joined Home) opens, plays and loads artwork through their server. */
export function ItemScope({ item, children }: { item: Pick<ItemSummary, 'remote'>; children: ReactNode }) {
  if (!item.remote) return <>{children}</>;
  return <ItemScopeContext.Provider value={item.remote.serverId}>{children}</ItemScopeContext.Provider>;
}

/** A React key for a title that may be this server's or a friend's (their ids overlap). */
export const titleKey = (item: Pick<ItemSummary, 'id' | 'remote'>, id: number = item.id) => `${item.remote?.serverId ?? ''}-${id}`;
