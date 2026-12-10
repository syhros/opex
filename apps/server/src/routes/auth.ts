import { loginSchema, type Me } from '@opex/shared';
import type { FastifyInstance } from 'fastify';
import { COOKIE_NAME, HttpError, requireUser, verifyPassword } from '../auth/auth';
import { ipKey, LoginThrottle } from '../auth/loginThrottle';
import { isDirectLocal } from '../auth/setupCode';
import type { Ctx } from '../context';
import { getPrefs } from '../services/prefs';

export async function authRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const throttle = new LoginThrottle();
  app.post(
    '/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (req) => ipKey(req.ip) } } },
    async (req, reply) => {
      const body = loginSchema.parse(req.body);
      // Someone at the server itself can always sign in, so this can't lock the owner out.
      const local = isDirectLocal(req);
      const wait = local ? null : throttle.retryAfter(body.username);
      if (wait !== null) {
        reply.header('retry-after', String(wait));
        throw new HttpError(429, 'too_many_attempts', 'Too many wrong passwords for this account. Try again later.');
      }
      const user = ctx.auth.findUser(body.username);
      // Always run a verify to keep timing similar for unknown users.
      const ok = user?.passwordHash
        ? await verifyPassword(user.passwordHash, body.password)
        : (await verifyPassword('$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$ZmFrZWhhc2hmYWtlaGFzaA', body.password), false);
      if (!user || !ok) {
        ctx.log.warn({ username: body.username, ip: req.ip }, 'failed login');
        if (!local) throttle.failed(body.username);
        throw new HttpError(401, 'invalid_credentials', 'Wrong username or password');
      }
      throttle.succeeded(body.username);
      const { token, expiresAt } = ctx.auth.createSession(user.id, req.headers['user-agent'], req.ip);
      ctx.auth.setCookie(req, reply, token, expiresAt);
      const me: Me = { id: user.id, username: user.username, isAdmin: user.isAdmin, prefs: getPrefs(ctx, user.id) };
      return me;
    },
  );

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[COOKIE_NAME];
    if (token) ctx.auth.destroySession(token);
    reply.clearCookie(COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req, reply) => {
    if (!req.user) return reply.status(401).send({ error: 'unauthorized', message: 'Sign in required' });
    const u = requireUser(req);
    const me: Me = { id: u.id, username: u.username, isAdmin: u.isAdmin, prefs: getPrefs(ctx, u.id) };
    return me;
  });
}
