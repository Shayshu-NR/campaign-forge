import { existsSync } from 'node:fs';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { User } from '@campaign-forge/core';
import { Assets, MAX_AUDIO_BYTES, MAX_IMAGE_BYTES } from './assets.js';
import { TUTORIAL_SOUNDS, tutorialCampaign, tutorialMod } from './tutorial.js';
import { Auth } from './auth.js';
import { Compendium, MAX_PACK_BYTES, requireAdmin } from './compendium.js';
import { registerMcp } from './mcp.js';
import { MAX_MOD_BYTES, Mods } from './mods.js';
import { openDb, type Db } from './db.js';
import { Engine, viewFor, type Ctx, type StoredEvent } from './engine.js';
import { initSandbox } from './sandbox.js';
import { ScriptRunner } from './scripts.js';
import { Simulator } from './simulator.js';
import { Sync } from './sync.js';
import { Webhooks, type WebhookOptions } from './webhooks.js';
import { HttpError, str } from './util.js';

export interface AppOptions {
  /** A postgres:// URL, a SQLite file path, or ":memory:". */
  database: string;
  allowRegistration?: boolean;
  /** Directory of the built web client, served at "/" when it exists. */
  webDir?: string;
  logger?: boolean;
  trustProxy?: boolean;
  /** Where uploaded images are kept. */
  assetsDir: string;
  /** Set false to stop the timer that sends session reminders. */
  reminders?: boolean;
  /** A folder of compendium pack files to install at start-up. */
  packsDir?: string;
  webhooks?: WebhookOptions;
}

export interface App {
  app: FastifyInstance;
  engine: Engine;
  scripts: ScriptRunner;
  compendium: Compendium;
  webhooks: Webhooks;
  db: Db;
}

type Req = FastifyRequest;
const body = (req: Req): any => (req.body && typeof req.body === 'object' ? req.body : {});
const p = (req: Req): any => req.params;
const q = (req: Req): any => req.query;
const OK = { ok: true };

export async function buildApp(options: AppOptions): Promise<App> {
  await initSandbox();
  const db = await openDb(options.database);
  const auth = new Auth(db, options.allowRegistration ?? true);
  const engine = new Engine(db);
  const scripts = new ScriptRunner(engine);
  const mods = new Mods(engine, scripts);
  const assets = new Assets(db, options.assetsDir);
  const compendium = new Compendium(db, engine);
  const webhooks = new Webhooks(db, engine, options.webhooks);
  const simulator = new Simulator(engine);
  const sync = new Sync(engine, scripts);
  scripts.compendium = compendium;
  if (options.packsDir) {
    const installed = await compendium.installFolder(options.packsDir);
    if (installed.length && options.logger) console.log(`Installed compendium packs: ${installed.join(', ')}`);
  }
  // trustProxy makes req.ip the real client address behind a reverse proxy, which rate limiting depends on.
  /** An export with its pictures and sounds inside can be large. */
  const MAX_EXPORT_BYTES = 200 * 1024 * 1024;
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 5 * 1024 * 1024, trustProxy: options.trustProxy ?? false });
  await app.register(fastifyWebsocket, { options: { maxPayload: 64 * 1024 } });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Something went wrong on the server' });
  });
  // Reminders for sessions that start within a day. Checked each minute; unref so it never holds the process open.
  const reminders = options.reminders === false ? null : setInterval(() => { engine.sendReminders().catch((e) => app.log.error(e)); }, 60_000);
  reminders?.unref();
  app.addHook('onClose', async () => {
    if (reminders) clearInterval(reminders);
    await webhooks.close();
    await db.close();
  });
  app.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES }, (_req, payload, next) => next(null, payload));
  app.addContentTypeParser(/^audio\//, { parseAs: 'buffer', bodyLimit: MAX_AUDIO_BYTES }, (_req, payload, next) => next(null, payload));

  const bearer = (req: Req) => {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  };
  const user = async (req: Req): Promise<User> => {
    const u = await auth.userForToken(bearer(req));
    if (!u) throw new HttpError(401, 'Sign in to continue');
    return u;
  };
  /**
   * Wraps a campaign route: signs the caller in, takes the campaign's lock, and resolves their
   * membership inside it, so a role change and a command can never interleave.
   */
  const inCampaign = <T>(fn: (ctx: Ctx, req: Req, u: User) => T | Promise<T>) => async (req: Req) => {
    const u = await user(req);
    const campaignId: string = p(req).cid;
    return engine.locked(campaignId, async () => fn(await engine.ctxForUser(campaignId, u), req, u));
  };
  /**
   * A game master may ask to be shown the campaign as the players see it: for checking what is
   * hidden, and for a screen everyone at the table can look at. They are given a spectator's view,
   * which owns nothing and can change nothing.
   */
  const viewAs = (ctx: Ctx, as: unknown): Ctx => (as === 'player' && ctx.role === 'gm' ? { ...ctx, role: 'spectator', userId: null } : ctx);
  const done = (fn: (ctx: Ctx, req: Req) => Promise<unknown>) => inCampaign(async (ctx, req) => (await fn(ctx, req), OK));

  // ---- accounts ---------------------------------------------------------------------------
  app.post('/api/auth/register', (req) => auth.register(body(req).username, body(req).password, req.ip));
  app.post('/api/auth/login', (req) => auth.login(body(req).username, body(req).password, req.ip));
  app.post('/api/auth/password', async (req) =>
    (await auth.changePassword(await user(req), bearer(req)!, body(req).current, body(req).next, req.ip), OK));
  app.post('/api/auth/reset', async (req) => (await auth.resetPassword(body(req).token, body(req).password, req.ip), OK));
  app.get('/api/admin/users', async (req) => auth.listUsers(await user(req)));
  app.patch('/api/admin/users/:id', async (req) => (await auth.setAdmin(await user(req), p(req).id, !!body(req).isAdmin), OK));
  app.post('/api/admin/users/:id/reset', async (req) => auth.createResetToken(await user(req), p(req).id));
  app.post('/api/auth/logout', async (req) => {
    const token = bearer(req);
    if (token) await auth.revoke(token);
    return OK;
  });
  app.get('/api/me', async (req) => ({ user: await user(req) }));
  app.get('/api/me/themes', async (req) => auth.themes((await user(req)).id));
  app.post('/api/me/themes', async (req) => auth.uploadTheme((await user(req)).id, req.body));
  app.put('/api/me/themes/active', async (req) => auth.chooseTheme((await user(req)).id, body(req).id));
  app.delete('/api/me/themes/:id', async (req) => auth.removeTheme((await user(req)).id, p(req).id));
  app.get('/api/tokens', async (req) => auth.listApiTokens((await user(req)).id));
  app.post('/api/tokens', async (req) => auth.issue((await user(req)).id, 'api', str(body(req).label, 'label', 80)));
  app.delete('/api/tokens/:id', async (req) => (await auth.revokeApiToken((await user(req)).id, p(req).id), OK));

  // ---- campaigns --------------------------------------------------------------------------
  app.get('/api/campaigns', async (req) => engine.listCampaigns(await user(req)));
  app.post('/api/campaigns', async (req) => engine.createCampaign(await user(req), body(req)));
  app.post('/api/campaigns/join', async (req) => engine.joinCampaign(await user(req), body(req).code));
  // A ready-made campaign that shows the system off. Its sounds are generated here, because
  // audio does not travel in an export file.
  app.post('/api/campaigns/tutorial', async (req) => {
    const u = await user(req);
    const file = tutorialCampaign();
    const campaign = await engine.importCampaign(u, file, (c, s) => scripts.create(c, s), new Map(), async (ctx) => {
      for (const t of file.tracks) t.assetId = (await assets.upload(ctx, TUTORIAL_SOUNDS[t.name as string]!())).id;
    });
    // The hero belongs to whoever started the tutorial, so the areas that react to the party react to them.
    const ctx = await engine.ctxForUser(campaign.id, u);
    const hero = (await engine.listEntities(ctx)).find((e) => e.name === 'Pip');
    if (hero) await engine.updateEntity(ctx, hero.id, { ownerId: u.id });
    // Its mod is installed like any other, so it can be read, changed and removed under Settings.
    await engine.locked(campaign.id, () => mods.install(ctx, tutorialMod()));
    return campaign;
  });
  // A file may carry its pictures and sounds. They are uploaded afresh, and every mention of an old file id in the rest of the file is pointed at the new one.
  app.post('/api/campaigns/import', { bodyLimit: MAX_EXPORT_BYTES }, async (req) => {
    const file = body(req);
    return engine.importCampaign(await user(req), file, (c, s) => scripts.create(c, s), undefined, async (ctx) => {
      if (file.files === undefined) return;
      if (!Array.isArray(file.files)) throw new HttpError(400, '"files" must be a list of { id, data }');
      const ids = new Map<string, string>();
      for (const f of file.files) {
        if (typeof f?.id !== 'string' || typeof f.data !== 'string') throw new HttpError(400, 'Each file needs an "id" and its bytes as base64 in "data"');
        ids.set(f.id, (await assets.upload(ctx, Buffer.from(f.data, 'base64'))).id);
      }
      delete file.files;
      const swap = (v: any): any => (typeof v === 'string' ? v.replace(/[0-9a-f]{32}/g, (id) => ids.get(id) ?? id)
        : Array.isArray(v) ? v.map(swap) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v);
      for (const key of Object.keys(file)) file[key] = swap(file[key]);
    });
  });
  app.get('/api/campaigns/:cid', inCampaign((ctx, req, u) => engine.snapshot(viewAs(ctx, q(req).as), u)));
  app.patch('/api/campaigns/:cid', inCampaign((ctx, req) => engine.updateCampaign(ctx, body(req))));
  app.delete('/api/campaigns/:cid', done(async (ctx) => {
    if (ctx.role === 'gm') await assets.removeAll(ctx.campaignId);
    await engine.deleteCampaign(ctx);
  }));
  app.get('/api/campaigns/:cid/export', inCampaign(async (ctx, req) => {
    const file: any = await engine.exportCampaign(ctx);
    if (q(req).files) {
      file.files = [];
      for (const a of await assets.list(ctx) as { id: string; mime: string }[]) file.files.push({ id: a.id, mime: a.mime, data: (await assets.read(a.id)).bytes.toString('base64') });
    }
    return file;
  }));
  app.post('/api/campaigns/:cid/invite', inCampaign((ctx) => engine.regenerateInvite(ctx)));
  app.get('/api/campaigns/:cid/members', inCampaign((ctx) => engine.members(ctx.campaignId)));
  app.patch('/api/campaigns/:cid/members/:uid', inCampaign((ctx, req) => engine.setMemberRole(ctx, p(req).uid, body(req).role)));
  app.delete('/api/campaigns/:cid/members/:uid', inCampaign((ctx, req) => engine.setMemberRole(ctx, p(req).uid, null)));
  app.get('/api/campaigns/:cid/events', inCampaign((ctx, req) => engine.events(viewAs(ctx, q(req).as), Number(q(req).after) || 0, Number(q(req).limit) || 200)));

  // ---- entities ---------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/entities', inCampaign((ctx, req) => engine.listEntities(ctx, q(req).kind)));
  app.post('/api/campaigns/:cid/entities', inCampaign((ctx, req) => engine.createEntity(ctx, body(req))));
  app.get('/api/campaigns/:cid/entities/:id', inCampaign((ctx, req) => engine.entity(ctx, p(req).id)));
  app.patch('/api/campaigns/:cid/entities/:id', inCampaign((ctx, req) => engine.updateEntity(ctx, p(req).id, body(req))));
  app.post('/api/campaigns/:cid/damage', inCampaign((ctx, req) => engine.dealDamage(ctx, body(req))));
  app.post('/api/campaigns/:cid/entities/:id/use', inCampaign((ctx, req) => engine.useAbility(ctx, p(req).id, body(req))));
  // levels, rests, experience, quests and the treasury
  app.post('/api/campaigns/:cid/characters', inCampaign((ctx, req) => engine.progress.createCharacter(ctx, body(req))));
  app.post('/api/campaigns/:cid/entities/:id/level/plan', inCampaign((ctx, req) => engine.progress.plan(ctx, p(req).id, body(req))));
  app.post('/api/campaigns/:cid/entities/:id/level', inCampaign((ctx, req) => engine.progress.levelUp(ctx, p(req).id, body(req))));
  app.post('/api/campaigns/:cid/rest', inCampaign((ctx, req) => engine.progress.rest(ctx, body(req))));
  app.post('/api/campaigns/:cid/xp', inCampaign((ctx, req) => engine.progress.awardXp(ctx, body(req))));
  app.post('/api/campaigns/:cid/milestone', inCampaign((ctx, req) => engine.progress.milestone(ctx, body(req))));
  app.post('/api/campaigns/:cid/quests/:id/objective', inCampaign((ctx, req) => engine.progress.objective(ctx, p(req).id, body(req))));
  app.post('/api/campaigns/:cid/quests/:id/status', inCampaign((ctx, req) => engine.progress.questStatus(ctx, p(req).id, body(req))));
  app.get('/api/campaigns/:cid/treasury', inCampaign((ctx) => engine.progress.treasury(ctx)));
  app.post('/api/campaigns/:cid/treasury/loot', inCampaign((ctx, req) => engine.progress.loot(ctx, body(req))));
  app.post('/api/campaigns/:cid/treasury/split', inCampaign((ctx) => engine.progress.split(ctx)));
  app.post('/api/campaigns/:cid/treasury/give', inCampaign((ctx, req) => engine.progress.give(ctx, body(req))));
  app.delete('/api/campaigns/:cid/entities/:id', done((ctx, req) => engine.deleteEntity(ctx, p(req).id)));

  // ---- sheet templates --------------------------------------------------------------------
  app.get('/api/campaigns/:cid/templates', inCampaign((ctx) => engine.listTemplates(ctx)));
  app.post('/api/campaigns/:cid/templates', inCampaign((ctx, req) => engine.saveTemplate(ctx, body(req))));
  app.put('/api/campaigns/:cid/templates/:id', inCampaign((ctx, req) => engine.saveTemplate(ctx, body(req), p(req).id)));
  app.delete('/api/campaigns/:cid/templates/:id', done((ctx, req) => engine.deleteTemplate(ctx, p(req).id)));

  registerMcp(app, { engine, auth, compendium });

  // ---- mods ----
  app.get('/api/campaigns/:cid/mods', inCampaign((ctx) => mods.list(ctx)));
  app.post('/api/campaigns/:cid/mods', { bodyLimit: MAX_MOD_BYTES }, inCampaign((ctx, req) => mods.install(ctx, body(req))));
  app.get('/api/campaigns/:cid/mods/ui', inCampaign((ctx) => mods.ui(ctx)));
  app.post('/api/campaigns/:cid/mods/:id/press', inCampaign((ctx, req) => mods.press(ctx, p(req).id, body(req))));
  app.post('/api/campaigns/:cid/mods/build', inCampaign((ctx, req) => mods.build(ctx, body(req))));
  app.patch('/api/campaigns/:cid/mods/:id', inCampaign((ctx, req) => mods.update(ctx, p(req).id, body(req))));
  app.delete('/api/campaigns/:cid/mods/:id', inCampaign((ctx, req) => mods.remove(ctx, p(req).id, q(req).sheets === 'true')));

  // ---- compendium -------------------------------------------------------------------------
  app.get('/api/packs', async (req) => (await user(req), compendium.packs()));
  app.get('/api/packs/entries', async (req) => (await user(req), compendium.search({
    packId: q(req).pack, kind: q(req).kind, query: q(req).q, limit: q(req).limit, offset: q(req).offset,
  })));
  app.get('/api/packs/entries/:id', async (req) => (await user(req), compendium.entry(p(req).id)));
  app.post('/api/packs', { bodyLimit: MAX_PACK_BYTES }, async (req) => (requireAdmin(await user(req)), compendium.install(req.body)));
  app.delete('/api/packs/:id', async (req) => (requireAdmin(await user(req)), await compendium.remove(p(req).id), OK));
  app.post('/api/campaigns/:cid/compendium/packs/:packId/paths', inCampaign((ctx, req) => compendium.addPaths(ctx, p(req).packId)));
  app.post('/api/campaigns/:cid/compendium/:entryId', inCampaign((ctx, req) => compendium.addToCampaign(ctx, p(req).entryId, body(req))));

  // ---- maps and tokens --------------------------------------------------------------------
  app.get('/api/campaigns/:cid/maps', inCampaign((ctx) => engine.listMaps(ctx)));
  app.post('/api/campaigns/:cid/maps', inCampaign((ctx, req) => engine.createMap(ctx, body(req))));
  app.get('/api/campaigns/:cid/maps/:id', inCampaign((ctx, req) => engine.map(ctx, p(req).id)));
  app.patch('/api/campaigns/:cid/maps/:id', inCampaign((ctx, req) => engine.updateMap(ctx, p(req).id, body(req))));
  app.post('/api/campaigns/:cid/maps/:id/cells', inCampaign((ctx, req) =>
    engine.setCells(ctx, p(req).id, body(req).layer, body(req).cells, body(req).on !== false)));
  app.post('/api/campaigns/:cid/maps/:id/edges', inCampaign((ctx, req) => engine.setEdges(ctx, p(req).id, body(req).edges, body(req).on !== false)));
  app.post('/api/campaigns/:cid/maps/:id/tiles', inCampaign((ctx, req) => engine.paintTiles(ctx, p(req).id, body(req).tile, body(req).cells)));
  app.get('/api/campaigns/:cid/maps/:id/areas', inCampaign((ctx, req) => engine.listAreas(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/maps/:id/areas', inCampaign((ctx, req) => engine.saveArea(ctx, p(req).id, body(req))));
  app.patch('/api/campaigns/:cid/maps/:id/areas/:aid', inCampaign((ctx, req) => engine.saveArea(ctx, p(req).id, body(req), p(req).aid)));
  app.delete('/api/campaigns/:cid/maps/:id/areas/:aid', done((ctx, req) => engine.deleteArea(ctx, p(req).id, p(req).aid)));
  app.post('/api/campaigns/:cid/maps/:id/areas/:aid/click', inCampaign((ctx, req) => engine.clickArea(ctx, p(req).id, p(req).aid)));
  app.post('/api/campaigns/:cid/maps/:id/areas/:aid/reset', inCampaign((ctx, req) => engine.resetArea(ctx, p(req).id, p(req).aid)));
  app.delete('/api/campaigns/:cid/maps/:id', done((ctx, req) => engine.deleteMap(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/maps/:id/drawings', inCampaign((ctx, req) => engine.addDrawing(ctx, p(req).id, body(req))));
  app.delete('/api/campaigns/:cid/maps/:id/drawings', done((ctx, req) => engine.removeDrawing(ctx, p(req).id, null)));
  app.delete('/api/campaigns/:cid/maps/:id/drawings/:did', done((ctx, req) => engine.removeDrawing(ctx, p(req).id, p(req).did)));

  // ---- tiles --------------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/tiles', inCampaign((ctx) => engine.listTiles(ctx.campaignId)));
  app.post('/api/campaigns/:cid/tiles', inCampaign((ctx, req) => engine.saveTile(ctx, body(req), undefined, (id) => assets.requireImage(ctx, id))));
  app.post('/api/campaigns/:cid/tiles/starter', inCampaign((ctx) => engine.addStarterTiles(ctx)));
  app.patch('/api/campaigns/:cid/tiles/:id', inCampaign((ctx, req) => engine.saveTile(ctx, body(req), p(req).id, (id) => assets.requireImage(ctx, id))));
  app.delete('/api/campaigns/:cid/tiles/:id', done((ctx, req) => engine.deleteTile(ctx, p(req).id)));

  // ---- animations ---------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/animations', inCampaign((ctx) => engine.listAnimations(ctx)));
  app.post('/api/campaigns/:cid/animations', inCampaign((ctx, req) => engine.saveAnimation(ctx, body(req))));
  app.post('/api/campaigns/:cid/animations/play', inCampaign((ctx, req) => engine.playAnimation(ctx, body(req).animation, body(req))));
  app.patch('/api/campaigns/:cid/animations/:id', inCampaign((ctx, req) => engine.saveAnimation(ctx, body(req), p(req).id)));
  app.delete('/api/campaigns/:cid/animations/:id', done((ctx, req) => engine.deleteAnimation(ctx, p(req).id)));

  // ---- music and ambience -----------------------------------------------------------------
  app.get('/api/campaigns/:cid/tracks', inCampaign((ctx) => engine.listTracks(ctx)));
  app.post('/api/campaigns/:cid/tracks', inCampaign(async (ctx, req) => {
    await assets.requireAudio(ctx, body(req).assetId);
    return engine.saveTrack(ctx, body(req));
  }));
  app.patch('/api/campaigns/:cid/tracks/:id', inCampaign((ctx, req) => engine.saveTrack(ctx, body(req), p(req).id)));
  app.delete('/api/campaigns/:cid/tracks/:id', done(async (ctx, req) => {
    const track = await engine.deleteTrack(ctx, p(req).id);
    await assets.discard(ctx.campaignId, track.assetId);
  }));
  app.get('/api/campaigns/:cid/audio', inCampaign((ctx) => engine.nowPlaying(ctx)));
  app.post('/api/campaigns/:cid/audio/play', inCampaign((ctx, req) => engine.playTrack(ctx, body(req).track, body(req))));
  app.post('/api/campaigns/:cid/audio/effect', inCampaign((ctx, req) => engine.playEffect(ctx, body(req).track, body(req))));
  app.post('/api/campaigns/:cid/audio/stop', inCampaign((ctx, req) => engine.stopAudio(ctx, body(req))));
  app.post('/api/campaigns/:cid/audio/ambience', inCampaign((ctx, req) => engine.playAmbience(ctx, body(req))));

  // ---- images -----------------------------------------------------------------------------
  app.post('/api/campaigns/:cid/assets', inCampaign((ctx, req) => assets.upload(ctx, req.body)));
  app.get('/api/campaigns/:cid/assets', inCampaign((ctx) => assets.list(ctx)));
  app.delete('/api/campaigns/:cid/assets/:id', done((ctx, req) => assets.remove(ctx, p(req).id)));
  app.get('/api/assets/:id', async (req, reply) => {
    const { mime, bytes } = await assets.read(p(req).id);
    return reply
      .header('Content-Type', mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'")
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .send(bytes);
  });
  app.get('/api/campaigns/:cid/tokens', inCampaign((ctx, req) => engine.listTokens(ctx, q(req).mapId)));
  app.post('/api/campaigns/:cid/tokens', inCampaign((ctx, req) => engine.createToken(ctx, body(req))));
  app.patch('/api/campaigns/:cid/tokens/:id', inCampaign((ctx, req) => engine.updateToken(ctx, p(req).id, body(req))));
  app.delete('/api/campaigns/:cid/tokens/:id', done((ctx, req) => engine.deleteToken(ctx, p(req).id)));

  // ---- play -------------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/combat', inCampaign((ctx) => engine.viewCombat(ctx)));
  app.post('/api/campaigns/:cid/combat/start', inCampaign((ctx, req) => engine.startCombat(ctx, body(req))));
  app.put('/api/campaigns/:cid/combat', inCampaign((ctx, req) => engine.updateCombat(ctx, body(req))));
  app.post('/api/campaigns/:cid/combat/next', inCampaign(async (ctx) => (await engine.nextTurn(ctx), engine.viewCombat(ctx))));
  app.post('/api/campaigns/:cid/combat/end', inCampaign((ctx) => engine.endCombat(ctx)));
  app.post('/api/campaigns/:cid/entities/:id/tables/:n/roll', inCampaign((ctx, req) => engine.rollTable(ctx, (req.params as any).id, Number((req.params as any).n))));
  app.post('/api/campaigns/:cid/encounter', inCampaign((ctx, req) => engine.startEncounter(ctx, body(req))));
  app.delete('/api/campaigns/:cid/encounter', inCampaign((ctx) => engine.clearEncounter(ctx)));
  app.post('/api/campaigns/:cid/roll', inCampaign((ctx, req) => {
    const { expr, silent: _ignored, ...opts } = body(req);
    return engine.roll(ctx, expr, opts);
  }));
  app.post('/api/campaigns/:cid/chat', done((ctx, req) => engine.chat(ctx, body(req).text)));

  // The fights run outside the campaign lock, on a scratch copy, so the table stays usable.
  app.post('/api/campaigns/:cid/simulate', async (req) => simulator.run(await inCampaign((ctx) => simulator.prepare(ctx, body(req)))(req)));

  // ---- game time and sessions --------------------------------------------------------------
  app.get('/api/campaigns/:cid/time', inCampaign((ctx) => engine.now(ctx.campaignId)));
  app.post('/api/campaigns/:cid/time', inCampaign((ctx, req) => engine.setTime(ctx, body(req))));
  app.get('/api/campaigns/:cid/sessions', inCampaign((ctx) => engine.listSessions(ctx)));
  app.post('/api/campaigns/:cid/sessions', inCampaign((ctx, req) => engine.createSession(ctx, body(req))));
  app.patch('/api/campaigns/:cid/sessions/:id', inCampaign((ctx, req) => engine.updateSession(ctx, p(req).id, body(req))));
  app.delete('/api/campaigns/:cid/sessions/:id', done((ctx, req) => engine.deleteSession(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/sessions/:id/rsvp', inCampaign((ctx, req) => engine.rsvp(ctx, p(req).id, body(req).answer)));
  app.post('/api/campaigns/:cid/sessions/:id/start', inCampaign((ctx, req) => engine.startSession(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/sessions/:id/recap/draft', inCampaign((ctx, req) => engine.draftRecap(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/sessions/:id/recap/post', inCampaign((ctx, req) => engine.postRecap(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/sessions/:id/end', inCampaign((ctx, req) => engine.endSession(ctx, p(req).id, body(req))));

  // ---- sync with a folder of files (the command line tool) ---------------------------------
  app.get('/api/campaigns/:cid/sync', inCampaign((ctx) => sync.pull(ctx)));
  app.post('/api/campaigns/:cid/sync', { bodyLimit: 20 * 1024 * 1024 }, inCampaign((ctx, req) => sync.push(ctx, body(req))));

  // ---- webhooks ---------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/webhooks', inCampaign((ctx) => webhooks.list(ctx)));
  app.post('/api/campaigns/:cid/webhooks', inCampaign((ctx, req) => webhooks.create(ctx, body(req))));
  app.patch('/api/campaigns/:cid/webhooks/:id', inCampaign((ctx, req) => webhooks.update(ctx, p(req).id, body(req))));
  app.delete('/api/campaigns/:cid/webhooks/:id', done((ctx, req) => webhooks.remove(ctx, p(req).id)));
  app.get('/api/campaigns/:cid/webhooks/:id/deliveries', inCampaign((ctx, req) => webhooks.deliveries(ctx, p(req).id)));
  // Not under the campaign lock: a slow receiver must not hold up the table.
  app.post('/api/campaigns/:cid/webhooks/:id/test', async (req) => webhooks.test(await engine.ctxForUser(p(req).cid, await user(req)), p(req).id));

  // ---- undo, redo and replay -------------------------------------------------------------
  app.get('/api/campaigns/:cid/history', inCampaign((ctx) => engine.history(ctx)));
  app.post('/api/campaigns/:cid/undo', inCampaign((ctx) => engine.undo(ctx)));
  app.post('/api/campaigns/:cid/redo', inCampaign((ctx) => engine.redo(ctx)));
  app.get('/api/campaigns/:cid/replay', inCampaign((ctx, req, u) => engine.replay(ctx, u, Number(q(req).from) || 0, Number(q(req).to) || 0)));

  // ---- scripts ----------------------------------------------------------------------------
  app.get('/api/campaigns/:cid/commands', inCampaign((ctx) => scripts.commands(ctx)));
  app.get('/api/campaigns/:cid/scripts', inCampaign((ctx) => scripts.list(ctx)));
  app.post('/api/campaigns/:cid/scripts', inCampaign((ctx, req) => scripts.create(ctx, body(req))));
  app.get('/api/campaigns/:cid/scripts/:id', inCampaign((ctx, req) => scripts.get(ctx, p(req).id)));
  app.patch('/api/campaigns/:cid/scripts/:id', inCampaign((ctx, req) => scripts.update(ctx, p(req).id, body(req))));
  app.delete('/api/campaigns/:cid/scripts/:id', done((ctx, req) => scripts.remove(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/scripts/:id/review', inCampaign((ctx, req) => scripts.review(ctx, p(req).id, body(req))));
  app.get('/api/campaigns/:cid/scripts/:id/logs', inCampaign((ctx, req) => scripts.logs(ctx, p(req).id)));
  app.post('/api/campaigns/:cid/scripts/:id/run', inCampaign((ctx, req) => scripts.runCommand(ctx, p(req).id, body(req).command, body(req).args)));

  // ---- live updates -----------------------------------------------------------------------
  // The browser cannot set headers on a WebSocket, so the token arrives as the first message.
  // Who has the campaign open right now. Kept in memory only: it is not part of the campaign's
  // history, and with several server processes each one knows only its own connections.
  const present = new Map<string, Map<{ send(data: string): void }, string>>();
  const announce = (campaignId: string) => {
    const sockets = present.get(campaignId);
    if (!sockets) return;
    const message = JSON.stringify({ type: 'presence', online: [...new Set(sockets.values())] });
    for (const s of sockets.keys()) s.send(message);
  };

  app.get('/api/campaigns/:cid/ws', { websocket: true }, (socket, req) => {
    let stop: (() => void) | null = null;
    let started = false;
    let closed = false;
    const campaignId: string = p(req).cid;
    const timer = setTimeout(() => socket.close(4401, 'No sign-in received'), 5000);
    socket.on('message', async (raw: Buffer) => {
      if (started) return;
      started = true;
      try {
        const hello = JSON.parse(raw.toString());
        const u = await auth.userForToken(hello.token);
        if (!u) throw new HttpError(401, 'Sign in to continue');
        let role = (await engine.ctxForUser(campaignId, u)).role;
        // A game master watching as the players do is sent what a spectator would be.
        const seenAs = () => viewAs({ campaignId, role, userId: u.id, depth: 0, actor: { type: 'user', id: u.id, name: u.username } }, hello.as);
        clearTimeout(timer);
        // The tab may have gone while the sign-in was being checked. Registering it now would leave
        // that person shown as connected, and a listener running, for good.
        if (closed) return;
        // Each event is sent under the role the member held when it happened. Sends are chained so
        // the role lookup after a membership change cannot reorder messages.
        let chain = Promise.resolve();
        const listener = (e: StoredEvent) => {
          if (e.campaignId !== campaignId) return;
          chain = chain.then(async () => {
            if (e.type.startsWith('member.')) {
              const now = await engine.roleOf(campaignId, u.id);
              if (!now) return socket.close(4403, 'You are no longer in this campaign');
              role = now;
            }
            const as = seenAs();
            const view = viewFor(e, as.role, as.userId);
            if (view) socket.send(JSON.stringify(view));
          }).catch(() => socket.close(1011, 'Server error'));
        };
        engine.listeners.add(listener);
        stop = () => engine.listeners.delete(listener);
        socket.send(JSON.stringify({ type: 'ready' }));
        if (!present.has(campaignId)) present.set(campaignId, new Map());
        present.get(campaignId)!.set(socket, u.id);
        announce(campaignId);
      } catch {
        socket.close(4401, 'Not allowed');
      }
    });
    socket.on('close', () => {
      closed = true;
      clearTimeout(timer);
      stop?.();
      const sockets = present.get(campaignId);
      if (sockets?.delete(socket)) {
        if (sockets.size) announce(campaignId);
        else present.delete(campaignId);
      }
    });
  });

  app.get('/api/health', async () => OK);

  if (options.webDir && existsSync(options.webDir)) {
    await app.register(fastifyStatic, { root: options.webDir });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/') ? reply.status(404).send({ error: 'Not found' }) : reply.sendFile('index.html'));
  }

  // Not returned bare: a Fastify instance is thenable, and an async function would await it.
  return { app, engine, scripts, db, compendium, webhooks };
}
