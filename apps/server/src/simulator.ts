import type { Combat, Entity, User } from '@campaign-forge/core';
import { openDb } from './db.js';
import { Engine, type Ctx } from './engine.js';
import { ScriptRunner } from './scripts.js';
import { HttpError, int } from './util.js';

/** The same script as examples/scripts/auto-battle.ts (a test keeps the two identical). */
export const AUTO_BATTLE = "export {};\n\n// Plays a fight on its own. On each turn the creature whose turn it is attacks a random living\n// enemy: 1d20 + bonus against the target's `ac`, then damage off the target's `hp`.\n//\n// This is the script the encounter simulator adds to every simulated fight. Install it in a\n// campaign to watch a fight play out as you press \"Next turn\", or copy it and teach it your\n// own tactics, then simulate with the built-in one turned off.\n//\n// Sheets need `hp` and `ac`. Attacks come from `attacks` (a list of { name, bonus, damage }, as\n// compendium monsters have) or else from `attack_bonus` and `damage`. A sheet's `side` field\n// names its side; without one, sheets owned by players and \"character\" sheets are the party.\n\ninterface Attack { name: string; bonus: number; damage: string }\n\nconst num = (value: Json | undefined, fallback: number) => (typeof value === 'number' ? value : fallback);\nconst sideOf = (e: Entity) => (typeof e.data.side === 'string' ? e.data.side : e.ownerId || e.kind === 'character' ? 'party' : 'monsters');\nconst pick = <T>(list: T[]): T => list[roll(`1d${list.length}`, { silent: true }).total - 1]!;\n\nfunction attacksOf(e: Entity): Attack[] {\n  const listed = e.data.attacks;\n  if (Array.isArray(listed) && listed.length) return listed as unknown as Attack[];\n  return [{\n    name: 'Attack',\n    bonus: num(e.data.attack_bonus, num(e.data.str_mod, 0) + num(e.data.prof, 2)),\n    damage: typeof e.data.damage === 'string' ? e.data.damage : '1d8',\n  }];\n}\n\non('turn.started', (event) => {\n  const me = event.payload.combatant;\n  if (!me || !me.entityId) return;\n  const inFight = new Set(event.payload.combat.combatants.map((c) => c.entityId));\n  const everyone = entities.list().filter((e) => inFight.has(e.id));\n  const self = everyone.find((e) => e.id === me.entityId);\n  if (!self || num(self.data.hp, 0) <= 0) return;\n  const foes = everyone.filter((e) => sideOf(e) !== sideOf(self) && num(e.data.hp, 0) > 0);\n  if (!foes.length) return;\n\n  const target = pick(foes);\n  const attack = pick(attacksOf(self));\n  const die = roll('1d20', { silent: true }).total;\n  const critical = die === 20;\n  if (die === 1 || (!critical && die + attack.bonus < num(target.data.ac, 10))) {\n    chat.send(`${self.name} misses ${target.name} with ${attack.name}.`);\n    return;\n  }\n  let damage = roll(attack.damage, { silent: true }).total;\n  if (critical) damage += roll(attack.damage, { silent: true }).total;\n  const hp = Math.max(0, num(target.data.hp, 0) - Math.max(0, damage));\n  entities.update(target.id, { data: { hp } });\n  chat.send(`${self.name} hits ${target.name} with ${attack.name} for ${damage}.${hp === 0 ? ` ${target.name} is down.` : ''}`);\n});\n";

const SIM_USER: User = { id: 'simulator', username: 'simulator' };
const sideOf = (e: Entity) => (typeof e.data.side === 'string' ? e.data.side : e.ownerId || e.kind === 'character' ? 'party' : 'monsters');
const hpOf = (e: Entity | undefined) => (typeof e?.data.hp === 'number' ? e.data.hp : 0);

interface Setup { file: any; runs: number; maxRounds: number; rerollInitiative: boolean; autoBattle: boolean }
export interface SimulationReport {
  runs: number;
  maxRounds: number;
  /** Fights that reached the round limit with both sides standing. */
  draws: number;
  averageRounds: number;
  sides: { side: string; wins: number; winRate: number }[];
  combatants: { name: string; side: string; survivalRate: number; averageHp: number; startingHp: number }[];
  /** The chat log of the first fight, to check the scripts do what you expect. */
  sampleLog: string[];
  /** Script errors seen during the runs. Any entry here means the numbers are not to be trusted. */
  errors: string[];
  ms: number;
}

/**
 * Plays out the current combat many times in a scratch copy of the campaign and reports how it
 * tends to go. The copy lives in a throwaway in-memory database with the campaign's own game
 * master scripts, so traps, auras and house rules written as scripts take part. Nothing in the
 * real campaign changes.
 */
export class Simulator {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private engine: Engine) {}

  /** Gathers what the simulation needs. Call under the campaign lock. */
  async prepare(ctx: Ctx, input: any): Promise<Setup> {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can run simulations');
    const combat = await this.engine.combat(ctx.campaignId);
    const fighters = combat.combatants.filter((c) => c.entityId);
    if (!combat.active || fighters.length < 2) throw new HttpError(400, 'Start combat with at least two combatants that are linked to sheets, then simulate');
    const entities = new Map((await this.engine.listEntities(ctx)).map((e) => [e.id, e]));
    const sides = new Set<string>();
    for (const c of fighters) {
      const e = entities.get(c.entityId!);
      if (!e || typeof e.data.hp !== 'number') throw new HttpError(400, `"${c.name}" needs a sheet with a number field "hp" to take part`);
      sides.add(sideOf(e));
    }
    if (sides.size < 2) throw new HttpError(400, 'Everyone in this fight is on the same side. Give sheets a "side" field, or let players own their characters.');
    const file = await this.engine.exportCampaign(ctx);
    // Sides depend on who owns a sheet, and owners do not travel with an export: pin them down.
    for (const e of file.entities) e.data = { ...e.data, side: sideOf(entities.get(e.id)!) };
    return {
      file, runs: int(input.runs ?? 20, 'runs', 1, 200), maxRounds: int(input.maxRounds ?? 20, 'maxRounds', 1, 100),
      rerollInitiative: input.rerollInitiative !== false, autoBattle: input.autoBattle !== false,
    };
  }

  /** Runs the fights. One simulation at a time per server; others wait their turn. */
  run(setup: Setup): Promise<SimulationReport> {
    const result = this.queue.then(() => this.simulate(setup));
    this.queue = result.catch(() => {});
    return result;
  }

  private async simulate(setup: Setup): Promise<SimulationReport> {
    const started = Date.now();
    const db = await openDb(':memory:');
    try {
      await db.run('INSERT INTO users (id, username, username_key, password_hash, created_at) VALUES (?, ?, ?, ?, ?)', [SIM_USER.id, SIM_USER.username, SIM_USER.username, '', 0]);
      const engine = new Engine(db);
      const scripts = new ScriptRunner(engine);
      const errors = new Set<string>();
      const chat: string[] = [];
      let recording = true;
      engine.listeners.add((e) => {
        if (e.type === 'script.error') errors.add(`${(e.payload as any).name}: ${(e.payload as any).error}`);
        else if (e.type === 'chat.message' && recording && chat.length < 200) chat.push((e.payload as any).text);
      });
      const file = { ...setup.file, scripts: setup.file.scripts.filter((s: any) => s.enabled && s.runAs !== 'player') };
      if (setup.autoBattle) file.scripts = [...file.scripts, { name: 'Auto battle', source: AUTO_BATTLE, enabled: true }];

      const wins = new Map<string, number>();
      const totals = new Map<string, { name: string; side: string; alive: number; hp: number; startingHp: number }>();
      let draws = 0;
      let rounds = 0;
      for (let run = 0; run < setup.runs; run++) {
        const ids = new Map<string, string>();
        const campaign = await engine.importCampaign(SIM_USER, file, (c, s) => scripts.create(c, s), ids);
        const ctx = await engine.ctxForUser(campaign.id, SIM_USER);
        const combatants: { name: string; initiative: number; entityId: string | null; tokenId: string | null }[] = [];
        for (const c of (setup.file.combat as Combat).combatants) {
          const entityId = c.entityId ? ids.get(c.entityId) ?? null : null;
          let initiative = c.initiative;
          if (setup.rerollInitiative && entityId) {
            const data = (await engine.entity(ctx, entityId)).data;
            const bonus = typeof data.dex_mod === 'number' ? data.dex_mod : 0;
            initiative = (await engine.roll({ ...ctx, actor: { type: 'script', id: 'sim', name: 'sim' } }, `1d20 + ${bonus}`, { silent: true })).total;
          }
          combatants.push({ name: c.name, initiative, entityId, tokenId: c.tokenId ? ids.get(c.tokenId) ?? null : null });
        }
        const standing = async () => {
          const alive = new Set<string>();
          const all = new Map((await engine.listEntities(ctx)).map((e) => [e.id, e]));
          for (const c of combatants) if (c.entityId && hpOf(all.get(c.entityId)) > 0) alive.add(String(all.get(c.entityId)!.data.side));
          return { alive, all };
        };
        let combat = await engine.startCombat(ctx, { combatants });
        let state = await standing();
        for (let turns = 0; state.alive.size > 1 && combat.round <= setup.maxRounds && turns < setup.maxRounds * combatants.length; turns++) {
          combat = await engine.nextTurn(ctx);
          state = await standing();
        }
        rounds += Math.min(combat.round, setup.maxRounds);
        if (state.alive.size === 1) wins.set([...state.alive][0]!, (wins.get([...state.alive][0]!) ?? 0) + 1);
        else draws++;
        combatants.forEach((c, i) => {
          if (!c.entityId) return;
          const e = state.all.get(c.entityId)!;
          const original = setup.file.entities.find((x: any) => ids.get(x.id) === c.entityId);
          const t = totals.get(String(i)) ?? { name: c.name, side: String(e.data.side), alive: 0, hp: 0, startingHp: hpOf(original) };
          t.alive += hpOf(e) > 0 ? 1 : 0;
          t.hp += hpOf(e);
          totals.set(String(i), t);
        });
        recording = false;
        await engine.deleteCampaign(ctx);
      }
      const round = (n: number) => Math.round(n * 100) / 100;
      const sides = [...new Set([...totals.values()].map((t) => t.side))].sort();
      return {
        runs: setup.runs, maxRounds: setup.maxRounds, draws, averageRounds: round(rounds / setup.runs),
        sides: sides.map((side) => ({ side, wins: wins.get(side) ?? 0, winRate: round((wins.get(side) ?? 0) / setup.runs) })),
        combatants: [...totals.values()].map((t) => ({ name: t.name, side: t.side, survivalRate: round(t.alive / setup.runs), averageHp: round(t.hp / setup.runs), startingHp: t.startingHp })),
        sampleLog: chat, errors: [...errors].slice(0, 20), ms: Date.now() - started,
      };
    } finally {
      await db.close();
    }
  }
}
