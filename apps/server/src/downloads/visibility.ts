import type { DownloadInfo } from '@opex/shared';
import type { AuthUser } from '../auth/auth';
import { type DbCtx } from '../dto/queries';
import { viewerOf } from '../access/viewer';

/**
 * What a non-admin may see of the download queue: downloads of films and episodes they can
 * already see (for the progress on their cards), without where the files sit on disk. Admins
 * see everything. Used for the lists and for the live events alike.
 */
export function downloadsVisibleTo(ctx: DbCtx, user: AuthUser, list: DownloadInfo[]): DownloadInfo[] {
  if (user.isAdmin) return list;
  const ids = list.flatMap((d) => [d.itemId, ...d.files.map((f) => f.itemId)]).filter((id): id is number => id !== null);
  const ok = viewerOf(ctx, user.id).visible(ids);
  const seen = (id: number | null) => id !== null && ok.has(id);
  return list
    .filter((d) => seen(d.itemId) || d.files.some((f) => seen(f.itemId)))
    .map((d) => ({
      ...d,
      targetPath: null,
      files: d.files.filter((f) => f.itemId === null || seen(f.itemId)).map((f) => ({ ...f, path: f.path.split(/[\\/]/).pop() ?? '' })),
    }));
}
