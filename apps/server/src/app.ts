import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { User } from '@campaign-forge/core';
import { Auth } from './auth.js';
import { openDb } from './db.js';
import { Engine, viewFor, type Ctx } from './engine.js';
import { initSandbox } from './sandbox.js';
import { ScriptRunner } from './scripts.js';
import { HttpError, str } from './util.js';

export interface AppOptions {
  dbPath: string;
  allowRegistration?: boolean;
  /** Directory of the built web client, served at "/" when it exists. */
  webDir?: string;
  logger?: boolean;
}

export async function buildApp(options: AppOptions): Promise<{ app: FastifyInstance; engine: Engine; scripts: ScriptRunner }> {
  await initSandbox();
  const db = openDb(options.dbPath);
  const auth = new Auth(db, options.allowRegistration ?? true);
  const engine = new Engine(db);
  const scripts = new ScriptRunner(engine);
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 5 * 1024 * 1024 });
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong on the server' });
  });
  app.addHook('onClose', async () => void db.close());

  const bearer = (req: FastifyRequest) => {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  };
  const user = (req: FastifyRequest): User => {
    const u = auth.userForToken(bearer(req));
    if (!u) throw new HttpError(401, 'Sign in to continue');
    return u;
  };
  /** Resolves the caller's membership of the campaign in the URL. */
  const ctx = (req: FastifyRequest): Ctx => engine.ctxForUser((req.params as any).cid, user(req));
  const body = (req: FastifyRequest): any => (req.body && typeof req.body === 'object' ? req.body : {});
  const p = (req: FastifyRequest): any => req.params;

  // ---- accounts ---------------------------------------------------------------------------
  app.post('/api/auth/register', async (req) => auth.register(body(req).username, body(req).password));
  app.post('/api/auth/login', async (req) => auth.login(body(req).username, body(req).password));
  app.post('/api/auth/logout', async (req) => {
    const token = bearer(req);
    if (token) auth.revoke(token);
    return { ok: true };
  });
  app.get('/api/me', async (req) => ({ user: user(req) }));
  app.get('/api/tokens', async (req) => auth.listApiTokens(user(req).id));
  app.post('/api/tokens', async (req) => auth.issue(user(req).id, 'api', str(body(req).label, 'label', 80)));
  app.delete('/api/tokens/:id', async (req) => {
    auth.revokeApiToken(user(req).id, p(req).id);
    return { ok: true };
  });

  // ---- campaigns --------------------------------------------------------------------------
  app.get('/api/campaigns', async (req) => engine.listCampaigns(user(req)));
  app.post('/api/campaigns', async (req) => engine.createCampaign(user(req), body(req)));
  app.post('/api/campaigns/join', async (req) => engine.joinCampaign(user(req), body(req).code));
  app.post('/api/campaigns/import', async (req) => engine.importCampaign(user(req), body(req), (c, s) => scripts.create(c, s)));
  app.get('/api/campaigns/:cid', async (req) => engine.snapshot(ctx(req), user(req)));
  app.patch('/api/campaigns/:cid', async (req) => engine.updateCampaign(ctx(req), body(req)));
  app.delete('/api/campaigns/:cid', async (req) => {
    engine.deleteCampaign(ctx(req));
    return { ok: true };
  });
  app.get('/api/campaigns/:cid/export', async (req) => engine.exportCampaign(ctx(req)));
  app.post('/api/campaigns/:cid/invite', async (req) => engine.regenerateInvite(ctx(req)));
  app.get('/api/campaigns/:cid/members', async (req) => (ctx(req), engine.members(p(req).cid)));
  app.patch('/api/campaigns/:cid/members/:uid', async (req) => engine.setMemberRole(ctx(req), p(req).uid, body(req).role));
  app.delete('/api/campaigns/:cid/members/:uid', async (req) => engine.setMemberRole(ctx(req), p(req).uid, null));
  app.get('/api/campaigns/:cid/events', async (req) => {
    const q = req.query as any;
    return engine.events(ctx(req), Number(q.after) || 0, Number(q.limit) || 200);
  });

  // ---- entities ---------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/entities', async (req) => engine.listEntities(ctx(req), (req.query as any).kind));
  app.post('/api/campaigns/:cid/entities', async (req) => engine.createEntity(ctx(req), body(req)));
  app.get('/api/campaigns/:cid/entities/:id', async (req) => engine.entity(ctx(req), p(req).id));
  app.patch('/api/campaigns/:cid/entities/:id', async (req) => engine.updateEntity(ctx(req), p(req).id, body(req)));
  app.delete('/api/campaigns/:cid/entities/:id', async (req) => {
    engine.deleteEntity(ctx(req), p(req).id);
    return { ok: true };
  });

  // ---- maps and tokens --------------------------------------------------------------------
  app.get('/api/campaigns/:cid/maps', async (req) => engine.listMaps(ctx(req)));
  app.post('/api/campaigns/:cid/maps', async (req) => engine.createMap(ctx(req), body(req)));
  app.get('/api/campaigns/:cid/maps/:id', async (req) => engine.map(ctx(req), p(req).id));
  app.patch('/api/campaigns/:cid/maps/:id', async (req) => engine.updateMap(ctx(req), p(req).id, body(req)));
  app.post('/api/campaigns/:cid/maps/:id/cells', async (req) =>
    engine.setCells(ctx(req), p(req).id, body(req).layer, body(req).cells, body(req).on !== false));
  app.delete('/api/campaigns/:cid/maps/:id', async (req) => {
    engine.deleteMap(ctx(req), p(req).id);
    return { ok: true };
  });
  app.get('/api/campaigns/:cid/tokens', async (req) => engine.listTokens(ctx(req), (req.query as any).mapId));
  app.post('/api/campaigns/:cid/tokens', async (req) => engine.createToken(ctx(req), body(req)));
  app.patch('/api/campaigns/:cid/tokens/:id', async (req) => engine.updateToken(ctx(req), p(req).id, body(req)));
  app.delete('/api/campaigns/:cid/tokens/:id', async (req) => {
    engine.deleteToken(ctx(req), p(req).id);
    return { ok: true };
  });

  // ---- play -------------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/combat', async (req) => engine.viewCombat(ctx(req)));
  app.post('/api/campaigns/:cid/combat/start', async (req) => engine.startCombat(ctx(req), body(req)));
  app.put('/api/campaigns/:cid/combat', async (req) => engine.updateCombat(ctx(req), body(req)));
  app.post('/api/campaigns/:cid/combat/next', async (req) => {
    const c = ctx(req);
    engine.nextTurn(c);
    return engine.viewCombat(c);
  });
  app.post('/api/campaigns/:cid/combat/end', async (req) => engine.endCombat(ctx(req)));
  app.post('/api/campaigns/:cid/roll', async (req) => {
    const { expr, silent: _ignored, ...opts } = body(req);
    return engine.roll(ctx(req), expr, opts);
  });
  app.post('/api/campaigns/:cid/chat', async (req) => {
    engine.chat(ctx(req), body(req).text);
    return { ok: true };
  });

  // ---- scripts ----------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/scripts', async (req) => scripts.list(ctx(req)));
  app.post('/api/campaigns/:cid/scripts', async (req) => scripts.create(ctx(req), body(req)));
  app.get('/api/campaigns/:cid/scripts/:id', async (req) => scripts.get(ctx(req), p(req).id));
  app.patch('/api/campaigns/:cid/scripts/:id', async (req) => scripts.update(ctx(req), p(req).id, body(req)));
  app.delete('/api/campaigns/:cid/scripts/:id', async (req) => {
    scripts.remove(ctx(req), p(req).id);
    return { ok: true };
  });
  app.get('/api/campaigns/:cid/scripts/:id/logs', async (req) => scripts.logs(ctx(req), p(req).id));
  app.post('/api/campaigns/:cid/scripts/:id/run', async (req) => scripts.runCommand(ctx(req), p(req).id, body(req).command, body(req).args));

  // ---- live updates -----------------------------------------------------------------------
  // The browser cannot set headers on a WebSocket, so the token arrives as the first message.
  app.get('/api/campaigns/:cid/ws', { websocket: true }, (socket, req) => {
    let stop: (() => void) | null = null;
    const timer = setTimeout(() => socket.close(4401, 'No sign-in received'), 5000);
    socket.on('message', (raw: Buffer) => {
      if (stop) return;
      try {
        const msg = JSON.parse(raw.toString());
        const u = auth.userForToken(msg.token);
        if (!u) throw new HttpError(401, 'Sign in to continue');
        const campaignId = p(req).cid;
        engine.ctxForUser(campaignId, u);
        clearTimeout(timer);
        const listener = (e: Parameters<typeof viewFor>[0]) => {
          if (e.campaignId !== campaignId) return;
          // Roles can change mid-session, so check on every event rather than once at connect.
          const role = engine.roleOf(campaignId, u.id);
          if (!role) return socket.close(4403, 'You are no longer in this campaign');
          const view = viewFor(e, role, u.id);
          if (view) socket.send(JSON.stringify(view));
        };
        engine.listeners.add(listener);
        stop = () => engine.listeners.delete(listener);
        socket.send(JSON.stringify({ type: 'ready' }));
      } catch {
        socket.close(4401, 'Not allowed');
      }
    });
    socket.on('close', () => {
      clearTimeout(timer);
      stop?.();
    });
  });

  app.get('/api/health', async () => ({ ok: true }));

  if (options.webDir && existsSync(options.webDir)) {
    await app.register(fastifyStatic, { root: options.webDir });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/') ? reply.status(404).send({ error: 'Not found' }) : reply.sendFile('index.html'));
  }

  // Not returned bare: a Fastify instance is thenable, and an async function would await it.
  return { app, engine, scripts };
}
