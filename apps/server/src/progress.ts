import {
  applyPlan, coinLine, itemsOf, levelAllowed, levelForXp, party, pathOf, pathsOf, planLevel, questOf, questProgress, resourcesOf, restResources, splitCoins, USES_FIELD,
  type Data, type DiceMode, type Entity, type Json, type Library, type Picks, type Plan, type RestKind,
} from '@campaign-forge/core';
import type { Ctx, Engine } from './engine.js';
import { HttpError, obj, oneOf, str } from './util.js';

const SYSTEM = { type: 'system', id: 'system', name: 'Campaign Forge' } as const;
const number = (data: Record<string, unknown>, key: string) => (typeof data[key] === 'number' && Number.isFinite(data[key] as number) ? (data[key] as number) : 0);
const who = (e: Entity) => ({ id: e.id, name: e.name, kind: e.kind, ownerId: e.ownerId });
const list = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Levels, rests, experience, quests and the party's treasury: everything about a campaign moving forward. */
export class Progress {
  constructor(private engine: Engine) {}

  /** The same request, with the authority to change sheets the asker may not edit directly. Used after the asker's own right to ask has been checked. */
  private trusted = (ctx: Ctx): Ctx => ({ ...ctx, role: 'gm' });
  private async say(ctx: Ctx, text: string, shared = true) {
    await this.engine.emit({ ...ctx, actor: SYSTEM }, 'chat.message', { text }, { audience: shared ? 'all' : 'gm' });
  }
  private gm(ctx: Ctx) {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can do that');
  }
  private writer(ctx: Ctx) {
    if (ctx.role === 'spectator') throw new HttpError(403, 'Spectators can only watch');
  }
  private async sheet(ctx: Ctx, ref: unknown, what = 'sheet'): Promise<Entity> {
    const all = await this.engine.listEntities(ctx);
    const found = typeof ref === 'string' ? all.find((e) => e.id === ref) ?? all.find((e) => e.name.toLowerCase() === ref.trim().toLowerCase()) : undefined;
    if (!found) throw new HttpError(404, `There is no ${what} "${String(ref ?? '')}"`);
    return found;
  }
  /** The characters the players play. */
  private async characters(ctx: Ctx): Promise<Entity[]> {
    const snap = { members: await this.engine.members(ctx.campaignId), entities: await this.engine.listEntities(this.trusted(ctx)) };
    return party(snap).seats.flatMap((s) => s.sheets);
  }

  // ---- paths and levels -------------------------------------------------------------------

  /** Every path the asker can see, by name. */
  async library(ctx: Ctx): Promise<Library> {
    const lib: Library = {};
    for (const e of await this.engine.listEntities(ctx)) {
      const path = pathOf(e.data);
      if (path && !(e.name in lib)) lib[e.name] = path;
    }
    return lib;
  }

  private async planFor(ctx: Ctx, sheet: Entity, input: any): Promise<{ plan: Plan; lib: Library }> {
    const lib = await this.library(ctx);
    try {
      return { plan: planLevel(sheet.data, str(input.path, 'path', 120), lib, (input.picks ?? {}) as Picks), lib };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, e instanceof Error ? e.message : 'That level cannot be planned');
    }
  }

  /** What the next level of a path would give a sheet, and what still has to be chosen. Changes nothing. */
  async plan(ctx: Ctx, entityId: string, input: any): Promise<Plan> {
    return (await this.planFor(ctx, await this.engine.entity(ctx, entityId), obj(input, 'body'))).plan;
  }

  async levelUp(ctx: Ctx, entityId: string, inputIn: any, creating = false) {
    this.writer(ctx);
    const input = obj(inputIn, 'body');
    const sheet = await this.engine.entity(ctx, entityId);
    const isGm = ctx.role === 'gm';
    if (!isGm && sheet.ownerId !== ctx.userId) throw new HttpError(403, 'You can only level up sheets you own');
    const { plan, lib } = await this.planFor(ctx, sheet, input);
    const path = lib[plan.path]!;
    if (path.follows) throw new HttpError(400, `${plan.path} keeps pace with ${path.follows}. Level up ${path.follows} instead.`);
    const campaign = await this.engine.campaign(ctx.campaignId, false);
    await this.engine.rule(ctx, 'levelup', { path: plan.path, level: plan.level, characterLevel: number(sheet.data, 'level'), creating, ...(await this.engine.ruleSheet(ctx.campaignId, sheet.id)) });
    if (!isGm) {
      if (path.counts) {
        const allowed = creating ? 1 : levelAllowed(campaign.progression, sheet.data);
        if (number(sheet.data, 'level') >= allowed) {
          throw new HttpError(403, campaign.progression.mode === 'xp'
            ? `${sheet.name} needs ${campaign.progression.thresholds[number(sheet.data, 'level')] ?? 'more'} experience for the next level and has ${number(sheet.data, 'xp')}.`
            : `The party is level ${campaign.progression.partyLevel}. The game master raises it when the party reaches a milestone.`);
        }
      } else if (plan.level > 1 || pathsOf(sheet.data).some((p) => lib[p.name]?.group === path.group)) {
        throw new HttpError(403, `${sheet.name} already has a ${path.group.toLowerCase()}. Only the game master can change it.`);
      }
    }
    const dice: DiceMode = oneOf(input.dice ?? 'average', 'dice', isGm ? ['roll', 'average', 'max'] as const : ['roll', 'average'] as const);
    let applied;
    try { applied = applyPlan(sheet.data, plan, lib, dice); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'That level cannot be taken'); }
    await this.engine.updateEntity(this.trusted(ctx), sheet.id, { data: applied.data });
    const shared = sheet.visibility === 'party';
    const payload = { entity: who(sheet), path: plan.path, level: plan.level, characterLevel: number(applied.data, 'level'), gained: applied.gained, dice };
    await this.engine.emit(ctx, 'entity.leveled', payload, { audience: shared ? 'all' : 'gm' });
    if (!creating) await this.say(ctx, `${sheet.name} reaches level ${plan.level} of ${plan.path}${applied.gained.length ? `: ${applied.gained.join(', ')}` : ''}.`, shared);
    return { ...payload, entity: await this.engine.entity(ctx, sheet.id) };
  }

  /** Makes a sheet and gives it the first level of each path chosen for it: a species, a background, a class. */
  async createCharacter(ctx: Ctx, inputIn: any) {
    this.writer(ctx);
    const input = obj(inputIn, 'body');
    const paths: any[] = Array.isArray(input.paths) ? input.paths : [];
    if (paths.length > 8) throw new HttpError(400, 'A character starts with at most 8 paths');
    const lib = await this.library(ctx);
    for (const p of paths) if (!Object.keys(lib).some((n) => n.toLowerCase() === String(p?.path ?? '').toLowerCase())) throw new HttpError(404, `There is no path called "${String(p?.path ?? '')}"`);
    const created = await this.engine.createEntity(ctx, { kind: input.kind ?? 'character', name: input.name, data: input.data ?? {}, body: input.body ?? '', visibility: 'party', ownerId: input.ownerId });
    const gained: string[] = [];
    try {
      for (const p of paths) gained.push(...(await this.levelUp(ctx, created.id, { path: p.path, picks: p.picks, dice: input.dice }, true)).gained);
    } catch (e) {
      await this.engine.deleteEntity(this.trusted(ctx), created.id);
      throw e;
    }
    const entity = await this.engine.entity(ctx, created.id);
    await this.say(ctx, `${entity.name} joins the campaign${paths.length ? `: ${list(paths.map((p) => String(p.path)))}` : ''}.`);
    return { entity, gained };
  }

  // ---- rests and experience ---------------------------------------------------------------

  /** A rest for one sheet, or, from the game master with no sheet named, for every character in the party. */
  async rest(ctx: Ctx, inputIn: any) {
    this.writer(ctx);
    const input = obj(inputIn ?? {}, 'body');
    const kind: RestKind = oneOf(input.kind ?? 'long', 'kind', ['short', 'long'] as const);
    let sheets: Entity[];
    if (input.entityId ?? input.entity) {
      const sheet = await this.sheet(ctx, input.entityId ?? input.entity);
      if (ctx.role !== 'gm' && sheet.ownerId !== ctx.userId) throw new HttpError(403, 'You can only rest sheets you own');
      sheets = [sheet];
    } else {
      this.gm(ctx);
      sheets = await this.characters(ctx);
    }
    const campaign = await this.engine.campaign(ctx.campaignId, false);
    const { hp, hpMax } = campaign.combatRules;
    // A rule may refuse a rest: one sheet's when it was asked for by name, the whole party's otherwise.
    for (const sheet of sheets) await this.engine.rule(ctx, 'rest', { kind, ...(await this.engine.ruleSheet(ctx.campaignId, sheet.id)) });
    for (const sheet of sheets) {
      const patch: Record<string, Json> = {};
      const pools = resourcesOf(sheet.data);
      if (pools.length) patch.resources = restResources(pools, kind) as unknown as Json;
      if (kind === 'long') {
        if (sheet.data[USES_FIELD]) patch[USES_FIELD] = {};
        if (campaign.progression.longRestHeals && hpMax && number(sheet.data, hpMax) > 0) patch[hp] = number(sheet.data, hpMax);
      }
      if (Object.keys(patch).length) await this.engine.updateEntity(this.trusted(ctx), sheet.id, { data: patch });
      await this.engine.emit(ctx, 'entity.rested', { entity: who(sheet), kind }, { audience: sheet.visibility === 'party' ? 'all' : 'gm' });
    }
    if (sheets.length) await this.say(ctx, `${list(sheets.map((s) => s.name))} ${sheets.length === 1 ? 'takes' : 'take'} a ${kind} rest.`, sheets.some((s) => s.visibility === 'party'));
    return { kind, rested: sheets.map(who) };
  }

  /** Experience for the party's characters, or for the sheets named. Shared out evenly unless `split` is false. */
  async awardXp(ctx: Ctx, inputIn: any, reason = '') {
    this.gm(ctx);
    const input = obj(inputIn, 'body');
    if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 10_000_000) throw new HttpError(400, '"amount" must be a number above 0');
    const sheets = Array.isArray(input.to) ? await Promise.all(input.to.map((ref: unknown) => this.sheet(ctx, ref))) : await this.characters(ctx);
    if (!sheets.length) throw new HttpError(400, 'There is nobody to give experience to. Players need a character sheet they own.');
    const each = input.split === false ? Math.round(input.amount) : Math.floor(input.amount / sheets.length);
    const campaign = await this.engine.campaign(ctx.campaignId, false);
    const recipients = [];
    for (const sheet of sheets) {
      const xp = number(sheet.data, 'xp') + each;
      await this.engine.updateEntity(ctx, sheet.id, { data: { xp } });
      recipients.push({ ...who(sheet), xp, canLevel: campaign.progression.mode === 'xp' && levelForXp(campaign.progression, xp) > Math.max(1, number(sheet.data, 'level')) });
    }
    const ready = recipients.filter((r) => r.canLevel).map((r) => r.name);
    await this.engine.emit(ctx, 'xp.awarded', { amount: input.amount, each, recipients, reason });
    await this.say(ctx, `${list(recipients.map((r) => r.name))} ${recipients.length === 1 ? 'gains' : 'each gain'} ${each} experience${reason ? ` for ${reason}` : ''}.${ready.length ? ` ${list(ready)} can level up.` : ''}`);
    return { each, recipients };
  }

  /** Milestone play: the game master says what level the party has reached. */
  async milestone(ctx: Ctx, inputIn: any) {
    this.gm(ctx);
    const before = (await this.engine.campaign(ctx.campaignId, false)).progression.partyLevel;
    const level = typeof inputIn?.level === 'number' ? inputIn.level : before + 1;
    const campaign = await this.engine.updateCampaign(ctx, { progression: { partyLevel: level } });
    if (campaign.progression.partyLevel > before) await this.say(ctx, `The party reaches level ${campaign.progression.partyLevel}. Everyone can level up.`);
    return campaign.progression;
  }

  // ---- quests -----------------------------------------------------------------------------

  private async quest(ctx: Ctx, ref: unknown): Promise<Entity> {
    const sheet = await this.sheet(ctx, ref, 'quest');
    if (sheet.kind !== 'quest') throw new HttpError(400, `${sheet.name} is not a quest`);
    return sheet;
  }

  /** Ticks an objective, by its place in the list (from 0) or its text. */
  async objective(ctx: Ctx, ref: string, inputIn: any) {
    this.gm(ctx);
    const input = obj(inputIn, 'body');
    const sheet = await this.quest(ctx, ref);
    const quest = questOf(sheet.data);
    const index = typeof input.index === 'number' ? input.index
      : quest.objectives.findIndex((o) => o.text.toLowerCase() === String(input.text ?? input.objective ?? '').trim().toLowerCase());
    const objective = quest.objectives[index];
    if (!objective) throw new HttpError(404, `${sheet.name} has no such objective`);
    const done = input.done !== false;
    const objectives = quest.objectives.map((o, i) => (i === index ? { ...o, done } : o));
    await this.engine.updateEntity(ctx, sheet.id, { data: { objectives } });
    const progress = questProgress({ ...quest, objectives });
    const shared = sheet.visibility === 'party';
    await this.engine.emit(ctx, 'quest.updated', { quest: who(sheet), objective: { index, text: objective.text, done }, progress }, { audience: shared ? 'all' : 'gm' });
    if (done !== objective.done) await this.say(ctx, `${sheet.name}: ${done ? 'done' : 'not done after all'}: ${objective.text}${progress.of ? ` (${progress.done} of ${progress.of})` : ''}`, shared);
    return { quest: await this.engine.entity(ctx, sheet.id), progress };
  }

  /** Finishes, fails or reopens a quest. Finishing pays its reward unless `reward` is false. */
  async questStatus(ctx: Ctx, ref: string, inputIn: any) {
    this.gm(ctx);
    const input = obj(inputIn, 'body');
    const status = oneOf(input.status ?? 'done', 'status', ['open', 'done', 'failed'] as const);
    const sheet = await this.quest(ctx, ref);
    const quest = questOf(sheet.data);
    if (quest.status === status) return { quest: sheet, paid: false };
    await this.engine.updateEntity(ctx, sheet.id, { data: { status } });
    const shared = sheet.visibility === 'party';
    const type = status === 'done' ? 'quest.completed' : status === 'failed' ? 'quest.failed' : 'quest.reopened';
    await this.engine.emit(ctx, type, { quest: who(sheet), status, xp: quest.xp, coins: quest.coins }, { audience: shared ? 'all' : 'gm' });
    await this.say(ctx, status === 'done' ? `Quest complete: ${sheet.name}.` : status === 'failed' ? `Quest failed: ${sheet.name}.` : `Quest reopened: ${sheet.name}.`, shared);
    const pay = status === 'done' && input.reward !== false;
    if (pay && quest.xp && (await this.characters(ctx)).length) await this.awardXp(ctx, { amount: quest.xp }, sheet.name);
    if (pay && Object.keys(quest.coins).length) await this.loot(ctx, { coins: quest.coins, note: sheet.name });
    return { quest: await this.engine.entity(ctx, sheet.id), paid: pay };
  }

  // ---- the party's treasury -----------------------------------------------------------------

  /** The sheet that holds what the party owns together. Made the first time it is needed. */
  async treasury(ctx: Ctx): Promise<Entity> {
    const found = (await this.engine.listEntities(this.trusted(ctx), 'treasury'))[0];
    const sheet = found ?? await this.engine.createEntity(this.trusted(ctx), { kind: 'treasury', name: 'Party treasury', visibility: 'party', data: { loot: [] } });
    if (ctx.role !== 'gm' && sheet.visibility !== 'party') throw new HttpError(404, 'The party has no treasury');
    return ctx.role === 'gm' ? sheet : this.engine.entity(ctx, sheet.id);
  }
  private lootOf(data: Data): { name: string; qty: number; note: string }[] {
    return (Array.isArray(data.loot) ? data.loot : []).filter((x): x is Record<string, Json> => !!x && typeof x === 'object' && !Array.isArray(x) && typeof x.name === 'string' && !!x.name.trim())
      .map((x) => ({ name: String(x.name).trim().slice(0, 120), qty: typeof x.qty === 'number' && x.qty > 0 ? Math.round(x.qty) : 1, note: typeof x.note === 'string' ? x.note.slice(0, 200) : '' })).slice(0, 200);
  }
  private coins(input: unknown, allowNegative: boolean): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj(input ?? {}, 'coins'))) {
      if (!/^[A-Za-z_]\w{0,39}$/.test(k)) throw new HttpError(400, `"${k}" is not a coin`);
      if (typeof v !== 'number' || !Number.isFinite(v) || (!allowNegative && v < 0)) throw new HttpError(400, `The amount of ${k} must be a number`);
      if (Math.round(v)) out[k] = Math.round(v);
    }
    return out;
  }

  /** Puts coins and things into the treasury. A negative amount of coins takes them out. */
  async loot(ctx: Ctx, inputIn: any) {
    this.writer(ctx);
    const input = obj(inputIn, 'body');
    const sheet = await this.treasury(ctx);
    const campaign = await this.engine.campaign(ctx.campaignId, false);
    const coins = this.coins(input.coins, true);
    const patch: Record<string, Json> = {};
    for (const [k, v] of Object.entries(coins)) {
      if (number(sheet.data, k) + v < 0) throw new HttpError(400, `The treasury holds only ${number(sheet.data, k)} ${k}`);
      patch[k] = number(sheet.data, k) + v;
    }
    const items = (Array.isArray(input.items) ? input.items : []).map((i: unknown) => (typeof i === 'string' ? { name: i } : i));
    const added = this.lootOf({ loot: items as Json });
    if (added.length) {
      const held = this.lootOf(sheet.data);
      for (const a of added) {
        const same = held.find((h) => h.name.toLowerCase() === a.name.toLowerCase());
        if (same) same.qty += a.qty; else held.push(a);
      }
      patch.loot = held;
    }
    if (!Object.keys(patch).length) throw new HttpError(400, 'Send "coins" such as { "gp": 50 } or "items" such as ["Silver key"]');
    await this.engine.updateEntity(this.trusted(ctx), sheet.id, { data: patch });
    const gain = Object.fromEntries(Object.entries(coins).filter(([, v]) => v > 0));
    const paid = Object.fromEntries(Object.entries(coins).filter(([, v]) => v < 0).map(([k, v]) => [k, -v]));
    const parts = [coinLine(gain, campaign.progression.coins), ...added.map((a) => (a.qty > 1 ? `${a.qty} × ${a.name}` : a.name))].filter(Boolean);
    const note = input.note ? ` (${str(input.note, 'note', 120)})` : '';
    if (parts.length) await this.say(ctx, `The party's treasury gains ${list(parts)}${note}.`);
    if (Object.keys(paid).length) await this.say(ctx, `${coinLine(paid, campaign.progression.coins)} leaves the party's treasury${note}.`);
    await this.engine.emit(ctx, 'treasury.changed', { coins, items: added, by: ctx.actor.name });
    return this.treasury(ctx);
  }

  /** Shares the treasury's coins evenly between the party's characters. What does not divide stays. */
  async split(ctx: Ctx) {
    this.writer(ctx);
    const sheet = await this.treasury(ctx);
    const campaign = await this.engine.campaign(ctx.campaignId, false);
    const characters = await this.characters(ctx);
    if (!characters.length) throw new HttpError(400, 'There is nobody to share with. Players need a character sheet they own.');
    const held = Object.fromEntries(Object.entries(sheet.data).filter(([k, v]) => typeof v === 'number' && v > 0 && (campaign.progression.coins.includes(k))) as [string, number][]);
    const { each, left } = splitCoins(held, characters.length);
    if (!Object.keys(each).length) throw new HttpError(400, 'There are not enough coins in the treasury to share');
    for (const c of characters) await this.engine.updateEntity(this.trusted(ctx), c.id, { data: Object.fromEntries(Object.entries(each).map(([k, v]) => [k, number(c.data, k) + v])) });
    await this.engine.updateEntity(this.trusted(ctx), sheet.id, { data: Object.fromEntries(Object.keys(held).map((k) => [k, left[k] ?? 0])) });
    await this.say(ctx, `The treasury is shared out: ${coinLine(each, campaign.progression.coins)} each for ${list(characters.map((c) => c.name))}.`);
    await this.engine.emit(ctx, 'treasury.split', { each, left, recipients: characters.map(who) });
    return { each, left, recipients: characters.map(who) };
  }

  /** Hands one thing from the treasury to a sheet: into its inventory when a sheet of that name exists, otherwise onto its equipment list. */
  async give(ctx: Ctx, inputIn: any) {
    this.writer(ctx);
    const input = obj(inputIn, 'body');
    const sheet = await this.treasury(ctx);
    const to = await this.sheet(ctx, input.to, 'sheet to give it to');
    const held = this.lootOf(sheet.data);
    const wanted = str(input.item, 'item', 120).toLowerCase();
    const item = held.find((h) => h.name.toLowerCase() === wanted);
    if (!item) throw new HttpError(404, `The treasury holds no "${wanted}"`);
    const loot = item.qty > 1 ? held.map((h) => (h === item ? { ...h, qty: h.qty - 1 } : h)) : held.filter((h) => h !== item);
    const known = (await this.engine.listEntities(ctx)).find((e) => e.id !== to.id && e.name.toLowerCase() === wanted && e.kind !== 'quest');
    const carried = itemsOf(to.data);
    const patch: Record<string, Json> = known
      ? { items: (carried.some((i) => i.id === known.id) ? carried : [...carried, { id: known.id, equipped: false }]) as unknown as Json }
      : { equipment: [typeof to.data.equipment === 'string' ? to.data.equipment : '', item.name].filter(Boolean).join(', ') };
    await this.engine.updateEntity(this.trusted(ctx), to.id, { data: patch });
    await this.engine.updateEntity(this.trusted(ctx), sheet.id, { data: { loot } });
    await this.say(ctx, `${to.name} takes ${item.name} from the party's treasury.`);
    return this.treasury(ctx);
  }
}
