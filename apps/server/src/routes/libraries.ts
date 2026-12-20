import fs from 'node:fs';
import path from 'node:path';
import { libraryInputSchema, scanRequestSchema, type FsBrowseResponse, type FsEntry, type LibraryInput } from '@opex/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireAdmin } from '../auth/auth';
import type { Ctx } from '../context';
import { items, libraries } from '../db/schema';
import { isInsideRoots, isWithin, safeRealpath } from '../library/paths';
import { libraryDto, listLibraries } from '../library/summaries';
import { reindexItems } from '../services/search-index';
import { requireViewer } from '../access/viewer';

const idParam = z.object({ id: z.coerce.number().int().positive() });

/** Validate library folders: existing directories inside MEDIA_ROOTS. Returns resolved paths. */
export function validateLibraryPaths(ctx: Ctx, paths: string[]): string[] {
  const out: string[] = [];
  for (const raw of paths) {
    if (raw.includes('\0')) throw new HttpError(400, 'invalid_path', 'Invalid path');
    const p = path.resolve(raw);
    if (!isInsideRoots(ctx.config.mediaRoots, p)) {
      throw new HttpError(400, 'path_outside_roots', `${raw} is outside the allowed media folders`, { roots: ctx.config.mediaRoots });
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      throw new HttpError(400, 'path_not_found', `${raw} doesn't exist`);
    }
    if (!st.isDirectory()) throw new HttpError(400, 'not_a_directory', `${raw} is not a folder`);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

export function createLibrary(ctx: Ctx, input: LibraryInput) {
  const paths = validateLibraryPaths(ctx, input.paths);
  const row = ctx.db.insert(libraries).values({ name: input.name, type: input.type, paths }).returning().get();
  ctx.library.refreshWatchers();
  return row;
}

export async function libraryRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/libraries', async (req) => {
    const viewer = requireViewer(ctx, req);
    const admin = !!req.user?.isAdmin;
    // Where the folders are on this server's disks is the admin's business.
    return listLibraries(ctx)
      .filter((l) => viewer.canSee({ library: l.id }))
      .map((l) => (admin ? l : { ...l, paths: [] }));
  });

  app.get('/libraries/:id', async (req) => {
    const viewer = requireViewer(ctx, req);
    const { id } = idParam.parse(req.params);
    const row = ctx.db.select().from(libraries).where(eq(libraries.id, id)).get();
    if (!row || !viewer.canSee({ library: id })) throw new HttpError(404, 'not_found', 'Library not found');
    const dto = libraryDto(ctx, row);
    return req.user?.isAdmin ? dto : { ...dto, paths: [] };
  });

  app.post('/libraries', async (req, reply) => {
    requireAdmin(req);
    const input = libraryInputSchema.parse(req.body);
    const row = createLibrary(ctx, input);
    if (ctx.settings.setupComplete()) ctx.library.scan(row.id, 'full');
    ctx.events.broadcast({ type: 'library-changed', libraryId: row.id });
    return reply.status(201).send(libraryDto(ctx, row));
  });

  app.patch('/libraries/:id', async (req) => {
    requireAdmin(req);
    const { id } = idParam.parse(req.params);
    const patch = libraryInputSchema.partial().parse(req.body);
    const row = ctx.db.select().from(libraries).where(eq(libraries.id, id)).get();
    if (!row) throw new HttpError(404, 'not_found', 'Library not found');
    if (patch.type && patch.type !== row.type) {
      const has = ctx.db.select({ id: items.id }).from(items).where(eq(items.libraryId, id)).get();
      if (has) throw new HttpError(409, 'type_locked', "A library's type can't change once it has items");
    }
    const paths = patch.paths ? validateLibraryPaths(ctx, patch.paths) : row.paths;
    const next = ctx.db
      .update(libraries)
      .set({ name: patch.name ?? row.name, type: patch.type ?? row.type, paths })
      .where(eq(libraries.id, id))
      .returning()
      .get();
    if (patch.paths) {
      ctx.library.refreshWatchers();
      ctx.library.scan(id, 'incremental');
    }
    ctx.events.broadcast({ type: 'library-changed', libraryId: id });
    return libraryDto(ctx, next);
  });

  app.delete('/libraries/:id', async (req) => {
    requireAdmin(req);
    const { id } = idParam.parse(req.params);
    const row = ctx.db.select().from(libraries).where(eq(libraries.id, id)).get();
    if (!row) throw new HttpError(404, 'not_found', 'Library not found');
    const itemIds = ctx.db.select({ id: items.id }).from(items).where(eq(items.libraryId, id)).all().map((r) => r.id);
    ctx.db.delete(libraries).where(eq(libraries.id, id)).run();
    if (itemIds.length) reindexItems(ctx, itemIds);
    ctx.library.forget(id);
    ctx.events.broadcast({ type: 'library-changed', libraryId: id });
    return { ok: true };
  });

  app.post('/libraries/:id/scan', async (req) => {
    requireAdmin(req);
    const { id } = idParam.parse(req.params);
    const { mode } = scanRequestSchema.parse(req.body ?? {});
    const row = ctx.db.select({ id: libraries.id }).from(libraries).where(eq(libraries.id, id)).get();
    if (!row) throw new HttpError(404, 'not_found', 'Library not found');
    return ctx.library.scan(id, mode);
  });

  app.get('/fs/browse', async (req) => {
    requireAdmin(req);
    const q = z.object({ path: z.string().max(4096).optional() }).parse(req.query);
    const roots = ctx.config.mediaRoots.map((r) => path.resolve(r));
    if (!q.path) {
      const res: FsBrowseResponse = {
        path: null,
        parent: null,
        roots,
        entries: roots.filter((r) => fs.existsSync(r)).map((r) => ({ name: r, path: r, isDir: true })),
      };
      return res;
    }
    if (q.path.includes('\0')) throw new HttpError(400, 'invalid_path', 'Invalid path');
    const p = path.resolve(q.path);
    if (!isInsideRoots(roots, p)) throw new HttpError(403, 'path_outside_roots', 'That folder is outside the allowed media folders');
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      throw new HttpError(404, 'not_found', "Folder not found or can't be read");
    }
    const entries: FsEntry[] = [];
    for (const d of dirents) {
      if (d.name.startsWith('.') || d.name.startsWith('$')) continue;
      const full = path.join(p, d.name);
      let isDir = d.isDirectory();
      if (d.isSymbolicLink()) {
        if (!isInsideRoots(roots, safeRealpath(full))) continue;
        try {
          isDir = fs.statSync(full).isDirectory();
        } catch {
          continue;
        }
      }
      if (isDir) entries.push({ name: d.name, path: full, isDir: true });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    const isRoot = roots.some((r) => path.resolve(r).toLowerCase() === p.toLowerCase());
    const parentPath = path.dirname(p);
    const parent = !isRoot && roots.some((r) => isWithin(r, parentPath)) ? parentPath : null;
    const res: FsBrowseResponse = { path: p, parent, roots, entries };
    return res;
  });
}
