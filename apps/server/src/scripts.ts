import type { ScriptInfo, ScriptLog } from '@campaign-forge/core';
import type { Ctx, Engine, StoredEvent } from './engine.js';
import { compile, runScript, type Invocation } from './sandbox.js';
import { HttpError, newId, str } from './util.js';

/** Events caused by a script acting on an event caused by a script... stop here. */
const MAX_DEPTH = 8;
const MAX_SOURCE = 100_000;
const LOG_KEEP = 300;

const fromRow = (r: any): ScriptInfo => ({
  id: r.id, campaignId: r.campaign_id, name: r.name, source: r.source, enabled: !!r.enabled,
  subscriptions: JSON.parse(r.subscriptions), commands: JSON.parse(r.commands), error: r.error, updatedAt: r.updated_at,
});

const matches = (pattern: string, type: string) =>
  pattern === '*' || pattern === type || (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)));

const NOT_AT_LOAD = () => {
  throw new Error('The campaign API can only be used inside on(...) and command(...) handlers');
};

export class ScriptRunner {
  /** Compiled JavaScript by script id, invalidated on save. */
  private compiled = new Map<string, { updatedAt: number; js: string }>();

  constructor(private engine: Engine) {
    engine.scriptHook = (e) => this.onEvent(e);
    engine.commandHook = (ctx, name, args) => this.onCommand(ctx, name, args);
  }

  private get db() {
    return this.engine.db;
  }

  private gm(ctx: Ctx) {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can manage scripts');
  }

  // ---- management -----------------------------------------------------------------------

  list(ctx: Ctx): ScriptInfo[] {
    this.gm(ctx);
    return (this.db.prepare('SELECT * FROM scripts WHERE campaign_id = ? ORDER BY name').all(ctx.campaignId) as any[]).map(fromRow);
  }

  get(ctx: Ctx, id: string): ScriptInfo {
    this.gm(ctx);
    const row = this.db.prepare('SELECT * FROM scripts WHERE id = ? AND campaign_id = ?').get(id, ctx.campaignId);
    if (!row) throw new HttpError(404, 'Script not found');
    return fromRow(row);
  }

  /** Compiles the source and does a dry run to learn which events and commands it registers. */
  private analyse(source: string): Pick<ScriptInfo, 'subscriptions' | 'commands' | 'error'> {
    try {
      const r = runScript(compile(source), NOT_AT_LOAD);
      return { subscriptions: r.subscriptions, commands: r.commands, error: r.error };
    } catch (err) {
      return { subscriptions: [], commands: [], error: (err as Error).message.split('\n').slice(0, 4).join('\n') };
    }
  }

  create(ctx: Ctx, input: any): ScriptInfo {
    this.gm(ctx);
    const source = str(input.source ?? '', 'source', MAX_SOURCE, 0);
    const info = this.analyse(source);
    const id = newId();
    this.db.prepare(
      'INSERT INTO scripts (id, campaign_id, name, source, enabled, subscriptions, commands, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, ctx.campaignId, str(input.name, 'name', 80), source, input.enabled === false ? 0 : 1,
      JSON.stringify(info.subscriptions), JSON.stringify(info.commands), info.error, Date.now());
    return this.get(ctx, id);
  }

  update(ctx: Ctx, id: string, patch: any): ScriptInfo {
    const before = this.get(ctx, id);
    const source = patch.source === undefined ? before.source : str(patch.source, 'source', MAX_SOURCE, 0);
    const info = this.analyse(source);
    this.db.prepare('UPDATE scripts SET name = ?, source = ?, enabled = ?, subscriptions = ?, commands = ?, error = ?, updated_at = ? WHERE id = ?')
      .run(patch.name === undefined ? before.name : str(patch.name, 'name', 80), source,
        (patch.enabled === undefined ? before.enabled : !!patch.enabled) ? 1 : 0,
        JSON.stringify(info.subscriptions), JSON.stringify(info.commands), info.error, Date.now(), id);
    this.compiled.delete(id);
    return this.get(ctx, id);
  }

  remove(ctx: Ctx, id: string) {
    this.get(ctx, id);
    this.db.prepare('DELETE FROM scripts WHERE id = ?').run(id);
    this.compiled.delete(id);
  }

  logs(ctx: Ctx, id: string): ScriptLog[] {
    this.get(ctx, id);
    return (this.db.prepare('SELECT id, script_id AS scriptId, ts, level, message FROM script_logs WHERE script_id = ? ORDER BY id DESC LIMIT 100')
      .all(id) as ScriptLog[]).reverse();
  }

  // ---- execution ------------------------------------------------------------------------

  private enabled(campaignId: string): ScriptInfo[] {
    return (this.db.prepare('SELECT * FROM scripts WHERE campaign_id = ? AND enabled = 1 AND error IS NULL ORDER BY name').all(campaignId) as any[])
      .map(fromRow);
  }

  private onEvent(event: StoredEvent) {
    const scripts = this.enabled(event.campaignId).filter((s) => s.subscriptions.some((p) => matches(p, event.type)));
    if (!scripts.length) return;
    for (const script of scripts) {
      if (event.depth >= MAX_DEPTH) {
        this.log(script, 'error', `Skipped "${event.type}": scripts triggered each other more than ${MAX_DEPTH} levels deep`);
        continue;
      }
      const { seq, type, payload, actor, ts } = event;
      this.execute(script, { kind: 'event', name: type, payload: { seq, type, payload, actor, ts } }, event.depth + 1);
    }
  }

  private onCommand(ctx: Ctx, name: string, args: string[]): boolean {
    const script = this.enabled(ctx.campaignId).find((s) => s.commands.includes(name));
    if (!script) return false;
    this.execute(script, { kind: 'command', name, payload: { args, ctx: { user: { id: ctx.actor.id, name: ctx.actor.name }, role: ctx.role } } }, ctx.depth + 1);
    return true;
  }

  /** Runs one of a script's commands directly, from the editor's "Run" button or the API. */
  runCommand(ctx: Ctx, id: string, nameIn: unknown, args: unknown): { error: string | null } {
    const script = this.get(ctx, id);
    if (script.error) throw new HttpError(400, `Fix the script first: ${script.error}`);
    const name = str(nameIn, 'command', 80).toLowerCase();
    if (!script.commands.includes(name)) throw new HttpError(400, `This script has no command "${name}"`);
    const list = Array.isArray(args) ? args.map(String) : [];
    return { error: this.execute(script, { kind: 'command', name, payload: { args: list, ctx: { user: { id: ctx.actor.id, name: ctx.actor.name }, role: ctx.role } } }, 1) };
  }

  private log(script: ScriptInfo, level: 'log' | 'error', message: string) {
    this.db.prepare('INSERT INTO script_logs (script_id, ts, level, message) VALUES (?, ?, ?, ?)').run(script.id, Date.now(), level, message.slice(0, 4000));
    this.db.prepare('DELETE FROM script_logs WHERE script_id = ? AND id <= (SELECT MAX(id) FROM script_logs WHERE script_id = ?) - ?')
      .run(script.id, script.id, LOG_KEEP);
  }

  private execute(script: ScriptInfo, invocation: Invocation, depth: number): string | null {
    // Scripts act with game master authority: only GMs can install them.
    const ctx: Ctx = { campaignId: script.campaignId, role: 'gm', userId: null, depth, actor: { type: 'script', id: script.id, name: script.name } };
    let js = this.compiled.get(script.id);
    if (!js || js.updatedAt !== script.updatedAt) {
      js = { updatedAt: script.updatedAt, js: compile(script.source) };
      this.compiled.set(script.id, js);
    }
    const result = runScript(js.js, (op, args) => this.host(ctx, script, op, args ?? {}), invocation);
    if (result.error) {
      this.log(script, 'error', result.error);
      this.engine.emit(ctx, 'script.error', { scriptId: script.id, name: script.name, error: result.error, trigger: invocation.name }, { audience: 'gm' });
    }
    return result.error;
  }

  /** The complete list of things a script can do. Anything not here is unreachable from the sandbox. */
  private host(ctx: Ctx, script: ScriptInfo, op: string, a: any): unknown {
    const e = this.engine;
    switch (op) {
      case 'log': return void this.log(script, 'log', String(a));
      case 'roll': return e.roll(ctx, a.expr, a.opts ?? {});
      case 'chat.send': return void e.chat(ctx, a.text, { gmOnly: a.gmOnly });
      case 'campaign.get': return e.campaign(ctx.campaignId, false);
      case 'campaign.members': return e.members(ctx.campaignId);
      case 'campaign.setActiveMap': return e.updateCampaign(ctx, { activeMapId: a.id });
      case 'entities.list': return e.listEntities(ctx, a.kind);
      case 'entities.get': return e.entity(ctx, a.id);
      case 'entities.create': return e.createEntity(ctx, a);
      case 'entities.update': return e.updateEntity(ctx, a.id, a.patch ?? {});
      case 'entities.remove': return void e.deleteEntity(ctx, a.id);
      case 'maps.list': return e.listMaps(ctx);
      case 'maps.get': return e.map(ctx, a.id);
      case 'maps.active': {
        const id = e.campaign(ctx.campaignId, false).activeMapId;
        return id ? e.map(ctx, id) : null;
      }
      case 'maps.create': return e.createMap(ctx, a);
      case 'maps.update': return e.updateMap(ctx, a.id, a.patch ?? {});
      case 'maps.cells': return e.setCells(ctx, a.id, a.layer, a.cells, !!a.on);
      case 'maps.remove': return void e.deleteMap(ctx, a.id);
      case 'tokens.list': return e.listTokens(ctx, a.mapId);
      case 'tokens.get': return e.token(ctx, a.id);
      case 'tokens.create': return e.createToken(ctx, a);
      case 'tokens.update': return e.updateToken(ctx, a.id, a.patch ?? {});
      case 'tokens.remove': return void e.deleteToken(ctx, a.id);
      case 'combat.get': return e.combat(ctx.campaignId);
      case 'combat.start': return e.startCombat(ctx, a);
      case 'combat.update': return e.updateCombat(ctx, a);
      case 'combat.next': return e.nextTurn(ctx);
      case 'combat.end': return e.endCombat(ctx);
      case 'state.get': {
        const row = this.db.prepare('SELECT value FROM script_state WHERE script_id = ? AND key = ?').get(script.id, String(a.key)) as { value: string } | undefined;
        return row ? JSON.parse(row.value) : null;
      }
      case 'state.set': {
        const value = JSON.stringify(a.value ?? null);
        if (value.length > 100_000) throw new Error('State values are limited to 100 KB');
        this.db.prepare('INSERT INTO script_state (script_id, key, value) VALUES (?, ?, ?) ON CONFLICT(script_id, key) DO UPDATE SET value = excluded.value')
          .run(script.id, str(a.key, 'key', 200), value);
        return;
      }
      default: throw new Error(`Unknown API call "${op}"`);
    }
  }
}
