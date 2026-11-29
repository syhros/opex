import {
  playlistAddSchema,
  playlistArtSchema,
  playlistEntryPatchSchema,
  playlistInputSchema,
  playlistRemoveSchema,
  playlistReorderSchema,
  playlistResumeSchema,
  playlistWatchedSchema,
  type PlaylistDetail,
  type PlaylistQueue,
  type PlaylistSummary,
} from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import {
  addEntries,
  clearCover,
  clearLogo,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  getQueue,
  listPlaylists,
  patchEntry,
  removeEntries,
  splitEntry,
  reorderEntries,
  setArtFromTmdb,
  setCover,
  setLogoUpload,
  setPlaylistWatched,
  setResume,
  updatePlaylist,
} from '../services/playlists';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const entryParams = idParams.extend({ entryId: z.coerce.number().int().positive() });
const patchSchema = playlistInputSchema.partial();

export async function playlistRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/playlists', async (req): Promise<PlaylistSummary[]> => listPlaylists(ctx, requireUser(req).id));

  app.post('/playlists', async (req, reply): Promise<PlaylistDetail> => {
    const user = requireUser(req);
    const body = playlistInputSchema.parse(req.body);
    reply.status(201);
    return createPlaylist(ctx, user.id, body);
  });

  app.get('/playlists/:id', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    return getPlaylist(ctx, requireUser(req).id, id);
  });

  app.patch('/playlists/:id', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    return updatePlaylist(ctx, requireUser(req).id, id, patchSchema.parse(req.body));
  });

  app.delete('/playlists/:id', async (req) => {
    const { id } = idParams.parse(req.params);
    deletePlaylist(ctx, requireUser(req).id, id);
    return { ok: true };
  });

  app.post('/playlists/:id/entries', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    const body = playlistAddSchema.parse(req.body);
    return addEntries(ctx, requireUser(req).id, id, body.itemIds, body.collapsed ?? false);
  });

  app.post('/playlists/:id/entries/reorder', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    return reorderEntries(ctx, requireUser(req).id, id, playlistReorderSchema.parse(req.body).entryIds);
  });

  app.post('/playlists/:id/entries/remove', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    return removeEntries(ctx, requireUser(req).id, id, playlistRemoveSchema.parse(req.body).entryIds);
  });

  app.patch('/playlists/:id/entries/:entryId', async (req): Promise<PlaylistDetail> => {
    const { id, entryId } = entryParams.parse(req.params);
    return patchEntry(ctx, requireUser(req).id, id, entryId, playlistEntryPatchSchema.parse(req.body).collapsed);
  });

  /** Season/show entry → one entry per episode, in place (to reorder or interleave them). */
  app.post('/playlists/:id/entries/:entryId/split', async (req): Promise<PlaylistDetail> => {
    const { id, entryId } = entryParams.parse(req.params);
    return splitEntry(ctx, requireUser(req).id, id, entryId);
  });

  app.get('/playlists/:id/queue', async (req): Promise<PlaylistQueue> => {
    const { id } = idParams.parse(req.params);
    return getQueue(ctx, requireUser(req).id, id);
  });

  app.put('/playlists/:id/resume', async (req) => {
    const { id } = idParams.parse(req.params);
    const body = playlistResumeSchema.parse(req.body);
    setResume(ctx, requireUser(req).id, id, body.entryId, body.itemId);
    return { ok: true };
  });

  /** Multipart upload (one image field). → PlaylistDetail */
  app.post('/playlists/:id/cover', async (req): Promise<PlaylistDetail> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    // Ownership first, so a stranger's upload isn't even read.
    getPlaylist(ctx, user.id, id);
    if (!req.isMultipart()) throw new HttpError(400, 'expected_multipart', 'Upload the image as multipart/form-data');
    const file = await req.file();
    if (!file) throw new HttpError(400, 'no_file', 'No image uploaded');
    const buf = await file.toBuffer();
    if (!buf.length) throw new HttpError(400, 'no_file', 'No image uploaded');
    return setCover(ctx, user.id, id, buf);
  });

  app.delete('/playlists/:id/cover', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    return clearCover(ctx, requireUser(req).id, id);
  });

  /** Multipart logo upload (transparency kept). → PlaylistDetail */
  app.post('/playlists/:id/logo', async (req): Promise<PlaylistDetail> => {
    const user = requireUser(req);
    const { id } = idParams.parse(req.params);
    getPlaylist(ctx, user.id, id);
    if (!req.isMultipart()) throw new HttpError(400, 'expected_multipart', 'Upload the image as multipart/form-data');
    const file = await req.file();
    if (!file) throw new HttpError(400, 'no_file', 'No image uploaded');
    const buf = await file.toBuffer();
    if (!buf.length) throw new HttpError(400, 'no_file', 'No image uploaded');
    return setLogoUpload(ctx, user.id, id, buf);
  });

  app.delete('/playlists/:id/logo', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    return clearLogo(ctx, requireUser(req).id, id);
  });

  /** Background or logo from TMDB artwork. */
  app.put('/playlists/:id/art', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    const body = playlistArtSchema.parse(req.body);
    return setArtFromTmdb(ctx, requireUser(req).id, id, body.slot, body.tmdbPath);
  });

  /** Mark entries / episodes watched or not, in this playlist only. */
  app.post('/playlists/:id/watched', async (req): Promise<PlaylistDetail> => {
    const { id } = idParams.parse(req.params);
    return setPlaylistWatched(ctx, requireUser(req).id, id, playlistWatchedSchema.parse(req.body));
  });
}
