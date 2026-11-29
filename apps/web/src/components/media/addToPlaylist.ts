import type { ItemKind } from '@opex/shared';
import { createStore } from '@/lib/store';

export interface AddToPlaylistRequest {
  itemIds: number[];
  /** Used for the sheet title and the "keep as one block" option for seasons/shows. */
  label: string;
  kind: ItemKind;
}

export const addToPlaylistStore = createStore<AddToPlaylistRequest | null>(null);

/** Open the global "Add to playlist" sheet from anywhere (cards, detail, episode rows, player). */
export function openAddToPlaylist(req: AddToPlaylistRequest): void {
  addToPlaylistStore.set(req);
}
