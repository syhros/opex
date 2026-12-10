import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth/auth';
import type { Ctx } from '../context';
import { downloadsVisibleTo } from '../downloads/visibility';

/** Server-Sent Events: one stream per signed-in tab. */
export async function eventRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.get('/events', (req, reply) => {
    const user = requireUser(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (type: string, data: unknown) => {
      res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    res.write('retry: 3000\n\n');
    send('hello', { type: 'hello', serverTime: new Date().toISOString() });
    const unsubscribe = ctx.events.subscribe(user.id, (e) => {
      // Download progress goes to everyone; non-admins only hear of titles they can see.
      if (e.type === 'download') {
        const [download] = downloadsVisibleTo(ctx, user, [e.download]);
        if (download) send(e.type, { ...e, download });
        return;
      }
      send(e.type, e);
    });
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
    const close = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.raw.on('close', close);
    res.on('error', close);
  });
}
