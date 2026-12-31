import { animationLength } from '@campaign-forge/core';
import type { Hit, ScriptInfo, ScriptLog } from '@campaign-forge/core';
import type { Compendium } from './compendium.js';
import { viewFor, type Ctx, type Engine, type StoredEvent } from './engine.js';
import type { RuleAnswer, RuleName } from './engine.js';
import { compile, runScript, type Invocation } from './sandbox.js';
import { HttpError, newId, oneOf, str } from './util.js';

/** Events caused by a script acting on an event caused by a script... stop here. */
const MAX_DEPTH = 8;
const MAX_SOURCE = 100_000;
const LOG_KEEP = 300;

const fromRow = (r: any): ScriptInfo => ({
  id: r.id, campaignId: r.campaign_id, name: r.name, source: r.source, enabled: !!r.enabled,
  subscriptions: JSON.parse(r.subscriptions), commands: JSON.parse(r.commands), error: r.error, updatedAt: r.updated_at,
  modId: r.mod_id ?? null, authorId: r.author_id, authorName: r.author_name ?? null, runAs: r.run_as, status: r.status, reviewNote: r.review_note,
});
const SELECT = 'SELECT s.*, u.username AS author_name FROM scripts s LEFT JOIN users u ON u.id = s.author_id';

const matches = (pattern: string, type: string) =>
  pattern === '*' || pattern === type || (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)));

const NOT_AT_LOAD = () => {
  throw new Error('The campaign API can only be used inside on(...) and command(...) handlers');
};

export class ScriptRunner {
  /** Compiled JavaScript by script id, invalidated on save. */
  private compiled = new Map<string, { updatedAt: number; js: string }>();

  /** Set by the app when a compendium is available. */
  compendium: Compendium | null = null;

  private needCompendium(): Compendium {
    if (!this.compendium) throw new Error('No compendium is installed on this server');
    return this.compendium;
  }

  constructor(private engine: Engine) {
    engine.scriptHook = (e) => this.onEvent(e);
    engine.commandHook = (ctx, name, args) => this.onCommand(ctx, name, args);
    engine.damageHook = (ctx, hit) => this.onDamage(ctx, hit);
    engine.ruleHook = (ctx, name, facts) => this.onRule(ctx, name, facts);
  }

  private get db() {
    return this.engine.db;
  }

  private gm(ctx: Ctx) {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can do that');
  }

  // ---- management -----------------------------------------------------------------------
  // Game masters manage every script. Players write their own, which run as them once approved.

  async list(ctx: Ctx): Promise<ScriptInfo[]> {
    if (ctx.role === 'spectator') throw new HttpError(403, 'Spectators cannot use scripts');
    const all = (await this.db.all(`${SELECT} WHERE s.campaign_id = ? ORDER BY s.name`, [ctx.campaignId])).map(fromRow);
    return ctx.role === 'gm' ? all : all.filter((s) => s.authorId === ctx.userId);
  }

  async get(ctx: Ctx, id: string): Promise<ScriptInfo> {
    const row = await this.db.get(`${SELECT} WHERE s.id = ? AND s.campaign_id = ?`, [id, ctx.campaignId]);
    const script = row ? fromRow(row) : null;
    // Someone else's script looks exactly like a missing one to a player.
    if (!script || ctx.role === 'spectator' || (ctx.role !== 'gm' && script.authorId !== ctx.userId)) throw new HttpError(404, 'Script not found');
    return script;
  }

  /** Compiles the source and does a dry run to learn which events and commands it registers. */
  private async analyse(source: string): Promise<Pick<ScriptInfo, 'subscriptions' | 'commands' | 'error'>> {
    try {
      const r = await runScript(compile(source), NOT_AT_LOAD);
      return { subscriptions: r.subscriptions, commands: r.commands, error: r.error };
    } catch (err) {
      return { subscriptions: [], commands: [], error: (err as Error).message.split('\n').slice(0, 4).join('\n') };
    }
  }

  /** Set by the mods module: what a mod's script reads with settings.get(key). */
  modSetting: ((modRowId: string, key: string) => Promise<unknown>) | null = null;
  /** Set by the mods module: a mod's script writing to one of its panels. */
  modPanel: ((ctx: Ctx, modRowId: string, input: { id?: unknown; content?: unknown; sheet?: unknown }) => Promise<void>) | null = null;

  async create(ctx: Ctx, input: any, modId: string | null = null): Promise<ScriptInfo> {
    if (ctx.role === 'spectator') throw new HttpError(403, 'Spectators cannot use scripts');
    const isGm = ctx.role === 'gm';
    const source = str(input.source ?? '', 'source', MAX_SOURCE, 0);
    const info = await this.analyse(source);
    const id = newId();
    await this.db.run(
      `INSERT INTO scripts (id, campaign_id, name, source, enabled, subscriptions, commands, error, updated_at, author_id, run_as, status, mod_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, ctx.campaignId, str(input.name, 'name', 80), source, input.enabled === false ? 0 : 1,
        JSON.stringify(info.subscriptions), JSON.stringify(info.commands), info.error, Date.now(),
        ctx.userId, isGm ? 'gm' : 'player', isGm ? 'approved' : 'pending', isGm ? modId : null]);
    const script = await this.get(ctx, id);
    if (!isGm) await this.engine.emit(ctx, 'script.submitted', { scriptId: id, name: script.name, author: ctx.actor.name }, { audience: 'gm' });
    return script;
  }

  async update(ctx: Ctx, id: string, patch: any): Promise<ScriptInfo> {
    const before = await this.get(ctx, id);
    const source = patch.source === undefined ? before.source : str(patch.source, 'source', MAX_SOURCE, 0);
    const info = await this.analyse(source);
    // Approval covers one exact source. When its author changes it, a game master must look again.
    const resubmit = ctx.role !== 'gm' && source !== before.source;
    await this.db.run(
      'UPDATE scripts SET name = ?, source = ?, enabled = ?, subscriptions = ?, commands = ?, error = ?, updated_at = ?, status = ?, review_note = ? WHERE id = ?',
      [patch.name === undefined ? before.name : str(patch.name, 'name', 80), source,
        (patch.enabled === undefined ? before.enabled : !!patch.enabled) ? 1 : 0,
        JSON.stringify(info.subscriptions), JSON.stringify(info.commands), info.error, Date.now(),
        resubmit ? 'pending' : before.status, resubmit ? '' : before.reviewNote, id]);
    this.compiled.delete(id);
    const script = await this.get(ctx, id);
    if (resubmit) await this.engine.emit(ctx, 'script.submitted', { scriptId: id, name: script.name, author: ctx.actor.name }, { audience: 'gm' });
    return script;
  }

  /** A game master approves or rejects a player's script, with an optional note for its author. */
  async review(ctx: Ctx, id: string, input: any): Promise<ScriptInfo> {
    this.gm(ctx);
    const before = await this.get(ctx, id);
    if (before.runAs !== 'player') throw new HttpError(400, 'Only scripts written by players need a review');
    const status = oneOf(input.status, 'status', ['approved', 'rejected'] as const);
    await this.db.run('UPDATE scripts SET status = ?, review_note = ? WHERE id = ?', [status, str(input.note ?? '', 'note', 500, 0), id]);
    const script = await this.get(ctx, id);
    await this.engine.emit(ctx, 'script.reviewed', { scriptId: id, name: script.name, status, note: script.reviewNote },
      { audience: script.authorId ? [script.authorId] : 'gm' });
    return script;
  }

  async remove(ctx: Ctx, id: string) {
    await this.get(ctx, id);
    await this.db.run('DELETE FROM scripts WHERE id = ?', [id]);
    this.compiled.delete(id);
  }

  async logs(ctx: Ctx, id: string): Promise<ScriptLog[]> {
    await this.get(ctx, id);
    return (await this.db.all('SELECT id, script_id AS "scriptId", ts, level, message FROM script_logs WHERE script_id = ? ORDER BY id DESC LIMIT 100', [id]) as ScriptLog[]).reverse();
  }

  // ---- execution ------------------------------------------------------------------------

  private async enabled(campaignId: string): Promise<ScriptInfo[]> {
    return (await this.db.all(`${SELECT} WHERE s.campaign_id = ? AND s.enabled = 1 AND s.error IS NULL AND s.status = 'approved' ORDER BY s.name`, [campaignId]))
      .map(fromRow);
  }

  /** The commands people can type in the log right now, by name. Says nothing else about the scripts behind them. */
  async commands(ctx: Ctx): Promise<{ name: string; script: string }[]> {
    const seen = new Set<string>();
    const out: { name: string; script: string }[] = [];
    // The first enabled script with a command answers it, so later ones with the same name are left out.
    for (const s of await this.enabled(ctx.campaignId))
      for (const name of s.commands) if (!seen.has(name)) { seen.add(name); out.push({ name, script: s.name }); }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  private async onEvent(event: StoredEvent) {
    const scripts = (await this.enabled(event.campaignId)).filter((s) => s.subscriptions.some((p) => matches(p, event.type)));
    if (!scripts.length) return;
    for (const script of scripts) {
      if (event.depth >= MAX_DEPTH) {
        await this.log(script, 'error', `Skipped "${event.type}": scripts triggered each other more than ${MAX_DEPTH} levels deep`);
        continue;
      }
      // A player's script hears only what its author is allowed to see, redacted the same way.
      const ctx = await this.ctxFor(script, event.depth + 1);
      const seen = ctx && (script.runAs === 'gm' ? event : viewFor(event, ctx.role, ctx.userId));
      if (!ctx || !seen) continue;
      const { seq, type, payload, actor, ts } = seen;
      await this.execute(ctx, script, { kind: 'event', name: type, payload: { seq, type, payload, actor, ts } });
    }
  }

  /**
   * Offers a hit to every script with a damage handler, in order of name, each seeing what the
   * one before made of it. Only game masters' scripts are asked: a hit names sheets and items
   * that a player's script has no right to see. A script that fails leaves the hit as it was.
   */
  private async onDamage(ctx: Ctx, hit: Hit): Promise<Hit> {
    const scripts = (await this.enabled(ctx.campaignId)).filter((s) => s.runAs === 'gm' && s.subscriptions.includes('damage.incoming'));
    for (const script of scripts) {
      const runCtx = await this.ctxFor(script, ctx.depth + 1);
      if (!runCtx) continue;
      const out: { output?: string } = {};
      const error = await this.execute({ ...runCtx, filtering: true }, script, { kind: 'filter', name: 'damage', payload: hit }, out);
      if (error || !out.output) continue;
      const answer = JSON.parse(out.output) as { amount: number; notes: { text: string; from: number; to: number }[] };
      if (!Number.isFinite(answer.amount)) continue;
      hit = {
        ...hit, amount: Math.max(0, answer.amount),
        notes: [...hit.notes, ...answer.notes.slice(0, 20).map((n) => ({ by: script.name, text: String(n.text ?? '').slice(0, 80), from: Number(n.from) || 0, to: Number(n.to) || 0 }))],
      };
    }
    return hit;
  }

  /**
   * Offers something about to happen (a roll, a move, a rest) to every game master script with a
   * rule for it, in order of name. Each may change its number, send a move elsewhere, or stop it.
   * A script that fails changes nothing.
   */
  private async onRule(ctx: Ctx, name: RuleName, facts: Record<string, unknown>): Promise<RuleAnswer> {
    let answer: RuleAnswer = { value: typeof facts.value === 'number' ? facts.value : null, to: (facts.to as RuleAnswer['to']) ?? null, stopped: null, notes: [] };
    const scripts = (await this.enabled(ctx.campaignId)).filter((s) => s.runAs === 'gm' && s.subscriptions.includes(`rule.${name}`));
    for (const script of scripts) {
      const runCtx = await this.ctxFor(script, ctx.depth + 1);
      if (!runCtx) continue;
      const out: { output?: string } = {};
      const error = await this.execute({ ...runCtx, filtering: true }, script, { kind: 'filter', name, payload: { ...facts, value: answer.value ?? undefined, to: answer.to ?? undefined } }, out);
      if (error || !out.output) continue;
      const said = JSON.parse(out.output) as RuleAnswer;
      if (said.value !== null && !Number.isFinite(said.value)) continue;
      answer = {
        value: said.value, to: said.to && Number.isFinite(said.to.x) && Number.isFinite(said.to.y) ? said.to : answer.to,
        stopped: said.stopped ? String(said.stopped).slice(0, 200) : null,
        notes: [...answer.notes, ...said.notes.slice(0, 20).map((n) => ({ by: script.name, text: String(n.text ?? '').slice(0, 80), from: Number(n.from) || 0, to: Number(n.to) || 0 }))],
      };
      if (answer.stopped) break;
    }
    return answer;
  }

  private async onCommand(ctx: Ctx, name: string, args: string[]): Promise<boolean> {
    const script = (await this.enabled(ctx.campaignId)).find((s) => s.commands.includes(name));
    if (!script) return false;
    const runCtx = await this.ctxFor(script, ctx.depth + 1);
    if (!runCtx) return false;
    await this.execute(runCtx, script, { kind: 'command', name, payload: { args, ctx: { user: { id: ctx.actor.id, name: ctx.actor.name }, role: ctx.role } } });
    return true;
  }

  /** Runs one of a script's commands directly, from the editor's "Run" button or the API. */
  async runCommand(ctx: Ctx, id: string, nameIn: unknown, args: unknown): Promise<{ error: string | null }> {
    const script = await this.get(ctx, id);
    if (script.error) throw new HttpError(400, `Fix the script first: ${script.error}`);
    if (script.status !== 'approved') throw new HttpError(400, 'A game master has to approve this script before it can run');
    const name = str(nameIn, 'command', 80).toLowerCase();
    if (!script.commands.includes(name)) throw new HttpError(400, `This script has no command "${name}"`);
    const list = Array.isArray(args) ? args.map(String) : [];
    const runCtx = await this.ctxFor(script, 1);
    if (!runCtx) throw new HttpError(400, 'The author of this script is no longer in the campaign');
    return { error: await this.execute(runCtx, script, { kind: 'command', name, payload: { args: list, ctx: { user: { id: ctx.actor.id, name: ctx.actor.name }, role: ctx.role } } }) };
  }

  private async log(script: ScriptInfo, level: 'log' | 'error', message: string) {
    await this.db.run('INSERT INTO script_logs (script_id, ts, level, message) VALUES (?, ?, ?, ?)', [script.id, Date.now(), level, message.slice(0, 4000)]);
    await this.db.run('DELETE FROM script_logs WHERE script_id = ? AND id <= (SELECT MAX(id) FROM script_logs WHERE script_id = ?) - ?', [script.id, script.id, LOG_KEEP]);
  }

  /**
   * Who a script acts as. A game master's script has game master authority. A player's script
   * acts as its author, with the author's current role, so every permission check and every
   * visibility rule applies to it exactly as it would to the author. Null when the author has left.
   */
  private async ctxFor(script: ScriptInfo, depth: number): Promise<Ctx | null> {
    const actor = { type: 'script' as const, id: script.id, name: script.name };
    if (script.runAs === 'gm') return { campaignId: script.campaignId, role: 'gm', userId: null, depth, actor };
    const role = script.authorId ? await this.engine.roleOf(script.campaignId, script.authorId) : null;
    if (!role || role === 'spectator') return null;
    return { campaignId: script.campaignId, role, userId: script.authorId, depth, actor };
  }

  private async execute(ctx: Ctx, script: ScriptInfo, invocation: Invocation, out?: { output?: string }): Promise<string | null> {
    let js = this.compiled.get(script.id);
    if (!js || js.updatedAt !== script.updatedAt) {
      js = { updatedAt: script.updatedAt, js: compile(script.source) };
      this.compiled.set(script.id, js);
    }
    const code = js.js;
    const result = await this.engine.holdScripts(ctx.campaignId, () => runScript(code, (op, args) => this.host(ctx, script, op, args ?? {}), invocation));
    if (out) out.output = result.output;
    if (result.error) {
      await this.log(script, 'error', result.error);
      await this.engine.emit(ctx, 'script.error', { scriptId: script.id, name: script.name, error: result.error, trigger: invocation.name },
        { audience: script.runAs === 'player' && script.authorId ? [script.authorId] : 'gm' });
    }
    return result.error;
  }

  /** The complete list of things a script can do. Anything not here is unreachable from the sandbox. */
  private async host(ctx: Ctx, script: ScriptInfo, op: string, a: any): Promise<unknown> {
    const e = this.engine;
    switch (op) {
      case 'log': return void await this.log(script, 'log', String(a));
      case 'roll': return await e.roll(ctx, a.expr, a.opts ?? {});
      case 'chat.send': return void await e.chat(ctx, a.text, { gmOnly: a.gmOnly });
      case 'campaign.get': return await e.campaign(ctx.campaignId, false);
      case 'me': return { role: ctx.role, userId: ctx.userId };
      case 'campaign.members': return await e.members(ctx.campaignId);
      case 'campaign.setActiveMap': return await e.updateCampaign(ctx, { activeMapId: a.id });
      case 'entities.list': return await e.listEntities(ctx, a.kind);
      case 'entities.get': return await e.entity(ctx, a.id);
      case 'entities.create': return await e.createEntity(ctx, a);
      case 'entities.update': return await e.updateEntity(ctx, a.id, a.patch ?? {});
      case 'entities.use': return await e.useAbility(ctx, a.id, { ability: a.ability, ...(a.options ?? {}) });
      case 'entities.plan': return await e.progress.plan(ctx, a.id, { path: a.path, picks: a.picks });
      case 'entities.levelUp': return await e.progress.levelUp(ctx, a.id, { path: a.path, ...(a.options ?? {}) });
      case 'entities.rest': return await e.progress.rest(ctx, { entityId: a.id, kind: a.kind });
      case 'party.rest': return await e.progress.rest(ctx, { kind: a.kind });
      case 'party.xp': return await e.progress.awardXp(ctx, { amount: a.amount, ...(a.options ?? {}) }, a.options?.reason ?? '');
      case 'party.milestone': return await e.progress.milestone(ctx, { level: a.level });
      case 'party.progression': return (await e.campaign(ctx.campaignId, false)).progression;
      case 'party.treasury': return await e.progress.treasury(ctx);
      case 'party.loot': return await e.progress.loot(ctx, a);
      case 'party.split': return await e.progress.split(ctx);
      case 'party.give': return await e.progress.give(ctx, a);
      case 'quests.list': return await e.listEntities(ctx, 'quest');
      case 'quests.objective': return await e.progress.objective(ctx, a.quest, { ...(typeof a.objective === 'number' ? { index: a.objective } : { text: a.objective }), done: a.done });
      case 'quests.status': return await e.progress.questStatus(ctx, a.quest, { status: a.status, reward: a.reward });
      case 'animations.list': return await e.listAnimations(ctx);
      case 'animations.length': return animationLength((await e.animation(ctx, a.animation)).steps);
      case 'animations.play': return await e.playAnimation(ctx, a.animation, a.options);
      case 'entities.remove': return void await e.deleteEntity(ctx, a.id);
      case 'compendium.search': return await this.needCompendium().search({ query: a.query, kind: a.kind, packId: a.pack, limit: a.limit });
      case 'compendium.get': return await this.needCompendium().entry(a.id);
      case 'compendium.add': return await this.needCompendium().addToCampaign(ctx, a.id, a.overrides ?? {});
      case 'templates.list': return await e.listTemplates(ctx);
      case 'maps.list': return await e.listMaps(ctx);
      case 'maps.get': return await e.map(ctx, a.id);
      case 'maps.active': {
        const id = (await e.campaign(ctx.campaignId, false)).activeMapId;
        return id ? await e.map(ctx, id) : null;
      }
      case 'maps.create': return await e.createMap(ctx, a);
      case 'maps.update': return await e.updateMap(ctx, a.id, a.patch ?? {});
      case 'maps.edges': return await e.setEdges(ctx, a.id, a.edges, !!a.on);
      case 'maps.cells': return await e.setCells(ctx, a.id, a.layer, a.cells, !!a.on);
      case 'maps.tiles': return await e.paintTiles(ctx, a.id, a.tile, a.cells);
      case 'maps.areas': return await e.listAreas(ctx, a.id);
      case 'maps.saveArea': return await e.saveArea(ctx, a.id, a.area, a.ref);
      case 'maps.removeArea': return void await e.deleteArea(ctx, a.id, a.ref);
      case 'maps.resetArea': return await e.resetArea(ctx, a.id, a.ref);
      case 'maps.clickArea': return await e.clickArea(ctx, a.id, a.ref);
      case 'tiles.list': return await e.listTiles(ctx.campaignId);
      case 'maps.remove': return void await e.deleteMap(ctx, a.id);
      case 'maps.draw': return await e.addDrawing(ctx, a.id, a.drawing);
      case 'maps.erase': return void await e.removeDrawing(ctx, a.id, a.drawingId ?? null);
      case 'maps.distance': return await e.mapDistance(ctx, a.id, a.from, a.to);
      case 'maps.lineOfSight': return await e.mapLineOfSight(ctx, a.id, a.from, a.to);
      case 'tokens.list': return await e.listTokens(ctx, a.mapId);
      case 'tokens.get': return await e.token(ctx, a.id);
      case 'tokens.create': return await e.createToken(ctx, a);
      case 'tokens.update': return await e.updateToken(ctx, a.id, a.patch ?? {});
      case 'tokens.remove': return void await e.deleteToken(ctx, a.id);
      case 'calendar.now': return await e.now(ctx.campaignId);
      case 'calendar.advance': return await e.setTime(ctx, a.amount ?? {});
      case 'calendar.set': return await e.setTime(ctx, { time: a.time });
      case 'sessions.list': return await e.listSessions(ctx);
      case 'audio.tracks': return await e.listTracks(ctx);
      case 'audio.current': return await e.nowPlaying(ctx);
      case 'audio.play': return await e.playTrack(ctx, a.track, a.options);
      case 'audio.effect': return await e.playEffect(ctx, a.track, a.options);
      case 'audio.stop': return await e.stopAudio(ctx, a.options);
      case 'audio.ambience': return await e.playAmbience(ctx, a.options);
      case 'combat.get': return await e.viewCombat(ctx);
      case 'combat.start': return await e.startCombat(ctx, a);
      case 'combat.update': return await e.updateCombat(ctx, a);
      case 'combat.next': return await e.nextTurn(ctx);
      case 'combat.end': return await e.endCombat(ctx);
      case 'encounter.start': return await e.startEncounter(ctx, { ...(a.options ?? {}), monsters: a.monsters });
      case 'encounter.clear': return await e.clearEncounter(ctx);
      case 'tables.roll': {
        const sheet = (await e.listEntities(ctx)).find((x) => x.id === a.sheet || x.name.toLowerCase() === String(a.sheet).toLowerCase());
        if (!sheet) throw new HttpError(404, `No sheet called "${a.sheet}"`);
        return await e.rollTable(ctx, sheet.id, a.index ?? 0);
      }
      case 'combat.rules': return (await e.campaign(ctx.campaignId, false)).combatRules;
      case 'combat.damage': {
        // The target and the source may be given as a sheet's id or its name.
        const sheets = await e.listEntities(ctx);
        const find = (ref: unknown) => (typeof ref === 'string' ? sheets.find((s) => s.id === ref) ?? sheets.find((s) => s.name.toLowerCase() === ref.toLowerCase()) : undefined);
        const target = find(a.target);
        if (!target) throw new HttpError(404, `There is no sheet called "${a.target}" to take that`);
        const o = a.options ?? {};
        return await e.dealDamage(ctx, { target: target.id, amount: a.amount, heal: a.heal, type: o.type, sourceId: find(o.source)?.id, ability: o.ability });
      }
      case 'settings.get': return script.modId && this.modSetting ? this.modSetting(script.modId, String(a.key)) : null;
      case 'panels.set': {
        if (!script.modId || !this.modPanel) throw new Error('Only a script that came with a mod has panels');
        return this.modPanel(ctx, script.modId, a);
      }
      case 'state.get': {
        const row = await this.db.get('SELECT value FROM script_state WHERE script_id = ? AND key = ?', [script.id, String(a.key)]) as { value: string } | undefined;
        return row ? JSON.parse(row.value) : null;
      }
      case 'state.set': {
        const value = JSON.stringify(a.value ?? null);
        if (value.length > 100_000) throw new Error('State values are limited to 100 KB');
        await this.db.run('INSERT INTO script_state (script_id, key, value) VALUES (?, ?, ?) ON CONFLICT(script_id, key) DO UPDATE SET value = excluded.value', [script.id, str(a.key, 'key', 200), value]);
        return;
      }
      default: throw new Error(`Unknown API call "${op}"`);
    }
  }
}
