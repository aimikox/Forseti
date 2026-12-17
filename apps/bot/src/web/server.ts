import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { ZodError, z } from 'zod';
import type { Bot } from '../core/bot.js';
import { createLogger } from '../logger.js';
import { MatrixApiError } from '../matrix/rest.js';
import { AuthService, PASSWORD_MAX, PENDING_COOKIE, SESSION_COOKIE } from './auth.js';
import { HttpError } from './errors.js';
import { registerApiRoutes, type Services } from './routes/index.js';

const log = createLogger('web');

const PUBLIC_API = new Set([
  '/api/health',
  '/api/auth/state',
  '/api/auth/setup/start',
  '/api/auth/setup/finish',
  '/api/auth/login',
  '/api/auth/2fa',
]);

const credentialsSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(PASSWORD_MAX),
});
const codeSchema = z.object({ code: z.string().min(6).max(24) });

function routePath(req: FastifyRequest): string {
  const route = req.routeOptions.url;
  if (route) return route;
  const raw = req.url.split('?')[0]!;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function isApiRequest(req: FastifyRequest): boolean {
  return routePath(req).toLowerCase().startsWith('/api/');
}

export async function startWebServer(bot: Bot, services: Services): Promise<FastifyInstance> {
  const cfg = bot.config.web;
  const auth = new AuthService(cfg, bot.repos);
  const hops = cfg.trustProxy;
  const trustProxy: FastifyServerOptions['trustProxy'] = typeof hops === 'number' ? (_addr: string, hop: number) => hop < hops : hops;
  const options: FastifyServerOptions = { logger: false, trustProxy, bodyLimit: 1024 * 1024, routerOptions: { maxParamLength: 1024 } };
  const app = Fastify(options);

  await app.register(fastifyCookie);

  // Bilder (Hintergrund der Willkommenskarte) kommen als rohe Bytes
  app.addContentTypeParser(
    ['image/png', 'image/jpeg', 'image/webp'],
    { parseAs: 'buffer', bodyLimit: 8 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    if (cfg.cookieSecure) reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (isApiRequest(req) && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
  });

  // Schutz für die API: Sitzung nötig, schreibende Anfragen brauchen den CSRF-Header
  app.addHook('onRequest', async (req, reply) => {
    if (!isApiRequest(req)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-requested-with'] !== 'matrix-dashboard') {
      return reply.code(403).send({ error: 'CSRF check failed.' });
    }
    if (req.routeOptions.url && PUBLIC_API.has(req.routeOptions.url)) return;
    if (!auth.validSession(req.cookies[SESSION_COOKIE])) {
      return reply.code(401).send({ error: 'Not signed in.' });
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error:
          'Invalid input: ' +
          err.issues
            .map((i) => `${i.path.join('.') || 'Value'} – ${i.message}`)
            .slice(0, 5)
            .join('; '),
      });
    }
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof MatrixApiError) {
      const hint = err.status === 403 ? ' (missing bot permission?)' : '';
      return reply.code(502).send({ error: `Matrix server: ${err.code}${hint} – ${err.detail}` });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    log.error(`${req.method} ${req.url.split('?')[0]}:`, err);
    return reply.code(500).send({ error: 'Internal error.' });
  });

  const cookieBase = { httpOnly: true, sameSite: 'strict' as const, secure: cfg.cookieSecure };

  const startSession = (req: FastifyRequest, reply: FastifyReply) => {
    const session = auth.createSession(req.ip);
    reply.setCookie(SESSION_COOKIE, session.id, { ...cookieBase, path: '/', maxAge: session.maxAgeSeconds });
    reply.clearCookie(PENDING_COOKIE, { path: '/api/auth' });
  };

  // Auth (öffentlich)

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/auth/state', async (req) => ({
    setupRequired: auth.needsSetup(),
    authenticated: auth.validSession(req.cookies[SESSION_COOKIE]),
  }));

  app.post('/api/auth/setup/start', async (req, reply) => {
    const body = credentialsSchema.extend({ setupCode: z.string().min(1).max(32) }).parse(req.body);
    const { token, ...enrollment } = await auth.startSetup(req.ip, body.setupCode, body.username, body.password);
    reply.setCookie(PENDING_COOKIE, token, { ...cookieBase, path: '/api/auth', maxAge: 15 * 60 });
    return enrollment;
  });

  app.post('/api/auth/setup/finish', async (req, reply) => {
    const { code } = codeSchema.parse(req.body);
    const backupCodes = await auth.finishSetup(req.ip, req.cookies[PENDING_COOKIE], code);
    startSession(req, reply);
    return { backupCodes };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = credentialsSchema.parse(req.body);
    const token = await auth.login(req.ip, body.username, body.password);
    reply.setCookie(PENDING_COOKIE, token, { ...cookieBase, path: '/api/auth', maxAge: 5 * 60 });
    return { next: '2fa' };
  });

  app.post('/api/auth/2fa', async (req, reply) => {
    const { code } = codeSchema.parse(req.body);
    const res = await auth.secondFactor(req.ip, req.cookies[PENDING_COOKIE], code);
    startSession(req, reply);
    log.info(`Admin angemeldet von ${req.ip}${res.usedBackupCode ? ' (Backup-Code)' : ''}`);
    return { ok: true, usedBackupCode: res.usedBackupCode, backupCodesLeft: auth.account()?.backupCodesLeft ?? 0 };
  });

  // Auth (angemeldet)

  app.post('/api/auth/logout', async (req, reply) => {
    auth.destroySession(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async () => ({ authenticated: true, ...auth.account() }));

  app.get('/api/account', async () => auth.account());

  app.post('/api/account/password', async (req, reply) => {
    const body = z
      .object({
        currentPassword: z.string().min(1).max(PASSWORD_MAX),
        newPassword: z.string().min(1).max(PASSWORD_MAX),
        code: z.string().min(6).max(24),
      })
      .parse(req.body);
    await auth.changePassword(req.ip, body.currentPassword, body.newPassword, body.code);
    startSession(req, reply); // alle anderen Sitzungen wurden beendet
    return { ok: true };
  });

  app.post('/api/account/backup-codes', async (req) => {
    const { code } = codeSchema.parse(req.body);
    return { backupCodes: await auth.regenerateBackupCodes(req.ip, code) };
  });

  app.post('/api/account/totp/start', async (req) => {
    const body = z.object({ password: z.string().min(1).max(PASSWORD_MAX), code: z.string().min(6).max(24) }).parse(req.body);
    return auth.startTotpChange(req.ip, req.cookies[SESSION_COOKIE]!, body.password, body.code);
  });

  app.post('/api/account/totp/finish', async (req) => {
    const { code } = codeSchema.parse(req.body);
    await auth.finishTotpChange(req.ip, req.cookies[SESSION_COOKIE]!, code);
    return { ok: true };
  });

  app.post('/api/account/logout-all', async (req, reply) => {
    bot.repos.sessions.deleteAll();
    startSession(req, reply);
    return { ok: true };
  });

  // API

  await registerApiRoutes(app, bot, services);

  // Dashboard (SPA)

  if (existsSync(join(cfg.staticDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: cfg.staticDir, prefix: '/', wildcard: false, dotfiles: 'deny' });
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== 'GET' || isApiRequest(req) || /\.[a-z0-9]+(\?|$)/i.test(req.url)) {
        return reply.code(404).send({ error: 'Not found.' });
      }
      return reply.sendFile('index.html');
    });
  } else {
    log.warn(`Dashboard-Build nicht gefunden (${cfg.staticDir}). Im Entwicklungsmodus: npm run dev:dashboard`);
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found.' }));
  }

  await app.listen({ port: cfg.port, host: cfg.host });
  log.info(`Dashboard läuft auf http://${cfg.host === '0.0.0.0' ? 'localhost' : cfg.host}:${cfg.port}`);
  auth.announceSetupCode();
  return app;
}
