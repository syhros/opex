import {
  libraryItemsQuerySchema,
  type HomeResponse,
  type ItemDetail,
  type ItemSummary,
  type LibraryItemsResponse,
  type PersonDetail,
  type SeasonSummary,
  type TitleSourcesResponse,
} from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { loadItemDetail, loadSeasons, summariesInOrder } from '../dto/items';
import { filterVisible, loadItemRows, loadShowEpisodes, showIdOf } from '../dto/queries';
import { getHome, getPerson, listLibraryItems } from '../services/browse';
import { findTitleSources, getJoinedHome, listJoinedItems } from '../services/joined';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const episodesQuery = z.object({ season: z.coerce.number().int().min(0).optional() });

export async function browseRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** ?joined=1: with friends' titles mixed in (joined libraries). Never for a friend's server asking. */
  app.get('/home', async (req): Promise<HomeResponse> => {
    const user = requireUser(req);
    const { joined } = z.object({ joined: z.enum(['0', '1']).optional() }).parse(req.query);
    return joined === '1' && !req.federationLink ? getJoinedHome(ctx, user) : getHome(ctx, user.id);
  });

  app.get('/libraries/:id/items', async (req): Promise<LibraryItemsResponse> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    return listLibraryItems(ctx, user.id, id, libraryItemsQuerySchema.parse(req.query));
  });

  /** Your library with friends' titles of the same kind merged in (Settings → Joined libraries). */
  app.get('/joined/libraries/:id/items', async (req): Promise<LibraryItemsResponse> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    if (req.federationLink) throw new HttpError(403, 'not_allowed', 'Not available to linked servers');
    return listJoinedItems(ctx, user, id, libraryItemsQuerySchema.parse(req.query));
  });

  /** Every copy of a film or show: yours and friends' (joined libraries: Play from…). */
  app.get('/joined/sources', async (req): Promise<TitleSourcesResponse> => {
    const user = requireUser(req);
    if (req.federationLink) throw new HttpError(403, 'not_allowed', 'Not available to linked servers');
    const q = z
      .object({
        kind: z.enum(['movie', 'show']),
        title: z.string().trim().min(1).max(300),
        year: z.coerce.number().int().min(1800).max(3000).optional(),
        tmdbId: z.coerce.number().int().positive().optional(),
      })
      .parse(req.query);
    const sources = await findTitleSources(ctx, user, { kind: q.kind, title: q.title, sortTitle: q.title, year: q.year ?? null, tmdbId: q.tmdbId ?? null });
    return { sources };
  });

  app.get('/items/:id', async (req): Promise<ItemDetail> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    const detail = loadItemDetail(ctx, user.id, id);
    if (!detail) throw new HttpError(404, 'not_found', 'Item not found');
    return detail;
  });

  /** Library titles like this one: shared genres first, then rating and era. */
  app.get('/items/:id/similar', async (req): Promise<ItemSummary[]> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    const it = loadItemRows(ctx, [id]).get(id);
    if (!it || !filterVisible(ctx, user.id, [id]).has(id)) throw new HttpError(404, 'not_found', 'Item not found');
    if (it.kind !== 'movie' && it.kind !== 'show') return [];
    const rows = ctx.db.$client
      .prepare('SELECT id, genres, rating, year FROM items WHERE library_id = ? AND kind = ? AND id != ?')
      .all(it.libraryId, it.kind, id) as { id: number; genres: string | null; rating: number | null; year: number | null }[];
    const self = ctx.db.$client.prepare('SELECT genres, year FROM items WHERE id = ?').get(id) as { genres: string | null; year: number | null };
    const parse = (g: string | null): string[] => {
      try {
        const v = g ? (JSON.parse(g) as unknown) : [];
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
      } catch {
        return [];
      }
    };
    const mine = new Set(parse(self.genres));
    if (!mine.size) return [];
    const scored = rows
      .map((r) => {
        const shared = parse(r.genres).filter((g) => mine.has(g)).length;
        const era = self.year && r.year ? Math.max(0, 1 - Math.abs(self.year - r.year) / 20) : 0;
        return { id: r.id, score: shared * 2 + (r.rating ?? 5) / 10 + era * 0.5, shared };
      })
      .filter((r) => r.shared > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 16)
      .map((r) => r.id);
    const visible = filterVisible(ctx, user.id, scored);
    return summariesInOrder(ctx, user.id, scored.filter((x) => visible.has(x)));
  });

  /** Seasons of a show (a season id resolves to its show). */
  app.get('/items/:id/seasons', async (req): Promise<SeasonSummary[]> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    const it = loadItemRows(ctx, [id]).get(id);
    if (!it || !filterVisible(ctx, user.id, [id]).has(id)) throw new HttpError(404, 'not_found', 'Item not found');
    if (it.kind !== 'show' && it.kind !== 'season') throw new HttpError(400, 'bad_kind', 'Only shows have seasons');
    const showId = showIdOf(it);
    return showId === null ? [] : loadSeasons(ctx, user.id, showId);
  });

  /** Episodes of a show (optionally one season: ?season=N) or of a season, in order. */
  app.get('/items/:id/episodes', async (req): Promise<ItemSummary[]> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    const { season } = episodesQuery.parse(req.query);
    const it = loadItemRows(ctx, [id]).get(id);
    if (!it || !filterVisible(ctx, user.id, [id]).has(id)) throw new HttpError(404, 'not_found', 'Item not found');
    if (it.kind !== 'show' && it.kind !== 'season') throw new HttpError(400, 'bad_kind', 'Only shows and seasons have episodes');
    const showId = showIdOf(it);
    if (showId === null) return [];
    let eps = loadShowEpisodes(ctx, [showId]).get(showId) ?? [];
    const seasonNumber = it.kind === 'season' ? it.seasonNumber : season;
    if (seasonNumber !== undefined) eps = eps.filter((e) => e.seasonNumber === seasonNumber);
    const visible = filterVisible(
      ctx,
      user.id,
      eps.map((e) => e.id),
    );
    return summariesInOrder(
      ctx,
      user.id,
      eps.filter((e) => visible.has(e.id)).map((e) => e.id),
    );
  });

  app.get('/people/:id', async (req): Promise<PersonDetail> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    return getPerson(ctx, user.id, id);
  });
}
