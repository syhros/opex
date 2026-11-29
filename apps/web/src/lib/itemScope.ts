/**
 * The server an item belongs to, for items that don't follow the page's own scope: in a joined
 * library, a friend's title sits in this server's grid but opens, plays and loads its artwork
 * through that friend's server. undefined = follow the page (the URL's /s/<id>/…).
 */
import { createContext } from 'react';

export const ItemScopeContext = createContext<number | null | undefined>(undefined);
