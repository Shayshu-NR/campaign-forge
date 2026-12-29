import { roll } from './dice.js';
import type { Data, Json } from './types.js';

/**
 * How characters grow, and what the party is working towards. None of it assumes a rule system:
 *
 *   - A campaign says how levels are earned (experience or milestones) and which coins exist.
 *   - A path is a sheet that hands out things level by level: a class, a species, a background,
 *     a faction rank, a ship upgrade path. It lives in the sheet's `path` field.
 *   - A character's sheet remembers which paths it has taken (`paths`), what they gave it
 *     (`features`), and pools that are spent and rested back (`resources`).
 *   - A quest is a sheet of kind "quest" with a status, objectives and rewards.
 */

// ---- campaign settings ------------------------------------------------------------------

export interface Progression {
  /** 'xp': a character may level once its `xp` reaches the next threshold. 'milestone': while its level is below `partyLevel`. */
  mode: 'xp' | 'milestone';
  /** Experience needed to BE each level: thresholds[0] is level 1 (0), thresholds[1] is level 2, and so on. */
  thresholds: number[];
  /** The level the game master has said the party has reached, for milestone play. */
  partyLevel: number;
  /** Coin fields on sheets and in the treasury, most valuable first. */
  coins: string[];
  /** For the character builder: the fields that hold scores, a spread to assign, and a roll for each. Any may be empty. */
  scores: { fields: string[]; array: number[]; roll: string };
  /** Whether a long rest brings hit points back to their maximum. */
  longRestHeals: boolean;
}

export const DEFAULT_PROGRESSION: Progression = {
  mode: 'milestone',
  thresholds: [0, 300, 900, 2700, 6500, 14000, 23000, 34000, 48000, 64000, 85000, 100000, 120000, 140000, 165000, 195000, 225000, 265000, 305000, 355000],
  partyLevel: 1,
  coins: ['gp', 'sp', 'cp'],
  scores: { fields: ['str', 'dex', 'con', 'int', 'wis', 'cha'], array: [15, 14, 13, 12, 10, 8], roll: '4d6kh3' },
  longRestHeals: true,
};

const FIELD = /^[A-Za-z_][\w]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v: unknown, min: number, max: number, otherwise: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : otherwise);
const fieldList = (v: unknown, label: string, max: number): string[] => {
  const list = typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v : [];
  const out = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  for (const f of out) if (!FIELD.test(f)) throw new Error(`"${f}" cannot be ${label}: use letters, digits and underscores`);
  if (out.length > max) throw new Error(`At most ${max} ${label}s`);
  return out;
};

/** Checks the settings a game master typed. Throws with a message for them. */
export function parseProgression(input: unknown, before: Progression = DEFAULT_PROGRESSION): Progression {
  const r = isObj(input) ? input : {};
  const thresholds = r.thresholds === undefined ? before.thresholds
    : (Array.isArray(r.thresholds) ? r.thresholds : String(r.thresholds).split(/[\s,]+/).filter(Boolean)).map(Number);
  if (thresholds.some((n) => !Number.isFinite(n) || n < 0) || thresholds.length > 100) throw new Error('The experience for each level must be a list of up to 100 numbers');
  if (thresholds.some((n, i) => i > 0 && n < thresholds[i - 1]!)) throw new Error('Each level must need at least as much experience as the one before');
  const s = isObj(r.scores) ? r.scores : {};
  const array = s.array === undefined ? before.scores.array : (Array.isArray(s.array) ? s.array : String(s.array).split(/[\s,]+/).filter(Boolean)).map(Number);
  if (array.some((n) => !Number.isFinite(n)) || array.length > 20) throw new Error('The spread of scores must be a list of up to 20 numbers');
  const rollExpr = s.roll === undefined ? before.scores.roll : text(s.roll, 60).trim();
  if (rollExpr) try { roll(rollExpr, { rng: () => 0.5 }); } catch (e) { throw new Error(`The roll for a score cannot be used: ${e instanceof Error ? e.message : 'invalid'}`); }
  return {
    mode: r.mode === undefined ? before.mode : r.mode === 'xp' ? 'xp' : 'milestone',
    thresholds: thresholds.length ? thresholds.map((n) => Math.round(n)) : [0],
    partyLevel: r.partyLevel === undefined ? before.partyLevel : int(r.partyLevel, 1, 100, 1),
    coins: r.coins === undefined ? before.coins : fieldList(r.coins, 'a coin', 8),
    scores: { fields: s.fields === undefined ? before.scores.fields : fieldList(s.fields, 'a score field', 12), array, roll: rollExpr },
    longRestHeals: r.longRestHeals === undefined ? before.longRestHeals : !!r.longRestHeals,
  };
}

/** The level a total of experience has earned. */
export function levelForXp(p: Progression, xp: number): number {
  let level = 1;
  for (let i = 1; i < p.thresholds.length; i++) if (xp >= p.thresholds[i]!) level = i + 1;
  return level;
}
/** Experience needed to be `level`, or null past the end of the table. */
export const xpForLevel = (p: Progression, level: number): number | null => p.thresholds[level - 1] ?? null;
const num = (data: Record<string, unknown> | undefined, key: string) => (typeof data?.[key] === 'number' && Number.isFinite(data[key] as number) ? (data[key] as number) : 0);
/** The level a sheet may rise to right now under the campaign's rules. */
export function levelAllowed(p: Progression, data: Record<string, unknown> | undefined): number {
  return p.mode === 'xp' ? levelForXp(p, num(data, 'xp')) : p.partyLevel;
}

// ---- pools that are spent and rested back -------------------------------------------------

export type RestKind = 'short' | 'long';
export interface Resource { name: string; max: number; spent: number; per: RestKind | 'never' }
export const MAX_RESOURCES = 40;
/** Reads the pools out of a sheet's `resources` field, ignoring anything malformed. */
export function resourcesOf(data: Record<string, unknown> | undefined): Resource[] {
  const list = data?.resources;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Resource[] = [];
  for (const r of list) {
    if (!isObj(r)) continue;
    const name = text(r.name, 60).trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const max = int(r.max, 0, 9999, 0);
    out.push({ name, max, spent: int(r.spent, 0, max, 0), per: r.per === 'short' || r.per === 'never' ? r.per : 'long' });
    if (out.length >= MAX_RESOURCES) break;
  }
  return out;
}
export const resourceLeft = (r: Resource) => Math.max(0, r.max - r.spent);
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The pools after spending from one, or null when it does not have that much left (or does not exist). */
export function spendResource(pools: Resource[], name: string, amount = 1): Resource[] | null {
  const pool = pools.find((r) => sameName(r.name, name));
  if (!pool || resourceLeft(pool) < amount) return null;
  return pools.map((r) => (r === pool ? { ...r, spent: Math.max(0, Math.min(r.max, r.spent + amount)) } : r));
}
/** The pools after a rest: a long rest also brings back what a short one does. */
export function restResources(pools: Resource[], kind: RestKind): Resource[] {
  return pools.map((r) => (r.per === 'short' || (r.per === 'long' && kind === 'long') ? { ...r, spent: 0 } : r));
}

// ---- what a sheet has been given ----------------------------------------------------------

export interface Feature { name: string; text: string; source: string }
export const MAX_FEATURES = 150;
export function featuresOf(data: Record<string, unknown> | undefined): Feature[] {
  const list = data?.features;
  if (!Array.isArray(list)) return [];
  return list.filter(isObj).map((f) => ({ name: text(f.name, 80).trim(), text: text(f.text, 2000), source: text(f.source, 80) })).filter((f) => f.name).slice(0, MAX_FEATURES);
}

export interface PathEntry { name: string; level: number }
/** The paths a sheet has taken and how far along each it is. */
export function pathsOf(data: Record<string, unknown> | undefined): PathEntry[] {
  const list = data?.paths;
  if (!Array.isArray(list)) return [];
  return list.filter(isObj).map((t) => ({ name: text(t.name, 120).trim(), level: int(t.level, 0, 100, 0) })).filter((t) => t.name).slice(0, 20);
}

// ---- paths -------------------------------------------------------------------------------

export type Grant =
  /** Changes number fields: `fields` is one name or several separated by commas, `value` a formula that may roll dice. */
  | { type: 'field'; fields: string; op: 'add' | 'set' | 'max'; value: string; label: string }
  /** Sets a text field, or adds to a comma-separated list in it. */
  | { type: 'text'; field: string; op: 'append' | 'set'; value: string }
  | { type: 'feature'; name: string; text: string }
  /** Adds a button to the sheet. Any of an ability's settings may be given. */
  | { type: 'ability'; ability: Record<string, Json> & { name: string } }
  /** Creates a pool or changes how much it holds. */
  | { type: 'resource'; name: string; max: string; per: RestKind | 'never' }
  /** Starts another path alongside this one: a subclass, a specialisation. */
  | { type: 'path'; name: string }
  | { type: 'choice'; name: string; pick: number; repeat: boolean; options: GrantOption[] };
export interface GrantOption { name: string; text: string; grants: Grant[] }
export interface PathLevel { level: number; grants: Grant[] }
export interface Path {
  /** What kind of path it is, as the builder groups them: "Class", "Species", "Background". */
  group: string;
  /** Whether its levels add to the character's level. A species does not. */
  counts: boolean;
  /** The name of the path whose level this one keeps pace with, such as the class a subclass belongs to. Empty for none. */
  follows: string;
  levels: PathLevel[];
}
export const GRANT_TYPES = ['field', 'text', 'feature', 'ability', 'resource', 'path', 'choice'] as const;
const MAX_LEVELS = 40;
const MAX_GRANTS = 40;
const MAX_OPTIONS = 80;

function parseGrant(input: unknown, where: string, depth = 0): Grant {
  if (!isObj(input)) throw new Error(`${where}: each thing gained must be an object with a "type"`);
  const need = (key: string, max: number) => {
    const v = text(input[key], max).trim();
    if (!v) throw new Error(`${where}: a "${input.type}" needs "${key}"`);
    return v;
  };
  switch (input.type) {
    case 'field': {
      const fields = fieldList(need('fields', 200), 'a field', 6).join(', ');
      const value = typeof input.value === 'number' ? String(input.value) : need('value', 120);
      try { evaluate(value, {}, { level: 1, character_level: 1 }, 'average', () => 0.5); } catch (e) { throw new Error(`${where}: "${value}" cannot be worked out: ${e instanceof Error ? e.message : 'invalid'}`); }
      return { type: 'field', fields, op: input.op === 'set' || input.op === 'max' ? input.op : 'add', value, label: text(input.label, 80) };
    }
    case 'text': {
      const field = need('field', 40);
      if (!FIELD.test(field)) throw new Error(`${where}: "${field}" is not a field name`);
      return { type: 'text', field, op: input.op === 'set' ? 'set' : 'append', value: need('value', 500) };
    }
    case 'feature': return { type: 'feature', name: need('name', 80), text: text(input.text, 2000) };
    case 'ability': {
      if (!isObj(input.ability) || !text(input.ability.name, 60).trim()) throw new Error(`${where}: an "ability" needs an ability with a name`);
      return { type: 'ability', ability: { ...(input.ability as Record<string, Json>), name: text(input.ability.name, 60).trim() } };
    }
    case 'resource': {
      const max = typeof input.max === 'number' ? String(input.max) : need('max', 120);
      try { evaluate(max, {}, { level: 1, character_level: 1 }, 'average', () => 0.5); } catch (e) { throw new Error(`${where}: "${max}" cannot be worked out: ${e instanceof Error ? e.message : 'invalid'}`); }
      return { type: 'resource', name: need('name', 60), max, per: input.per === 'short' || input.per === 'never' ? input.per : 'long' };
    }
    case 'path': return { type: 'path', name: need('name', 120) };
    case 'choice': {
      if (depth > 2) throw new Error(`${where}: choices can nest three deep at most`);
      const options = Array.isArray(input.options) ? input.options : [];
      if (!options.length || options.length > MAX_OPTIONS) throw new Error(`${where}: a choice needs between 1 and ${MAX_OPTIONS} options`);
      const name = need('name', 80);
      return {
        type: 'choice', name, pick: int(input.pick, 1, 20, 1), repeat: !!input.repeat,
        options: options.map((o, i) => {
          if (!isObj(o) || !text(o.name, 80).trim()) throw new Error(`${where}: option ${i + 1} of "${name}" needs a name`);
          const grants = Array.isArray(o.grants) ? o.grants : [];
          if (grants.length > MAX_GRANTS) throw new Error(`${where}: an option gives at most ${MAX_GRANTS} things`);
          return { name: text(o.name, 80).trim(), text: text(o.text, 600), grants: grants.map((g) => parseGrant(g, `${where}, ${text(o.name, 80)}`, depth + 1)) };
        }),
      };
    }
    default: throw new Error(`${where}: "${String(input.type)}" is not something a path can give. Use one of: ${GRANT_TYPES.join(', ')}`);
  }
}

/** Checks a path someone wrote. Throws with a message for them. */
export function parsePath(input: unknown): Path {
  if (!isObj(input)) throw new Error('A path must be an object with "levels"');
  const levels = Array.isArray(input.levels) ? input.levels : [];
  if (levels.length > MAX_LEVELS) throw new Error(`A path has at most ${MAX_LEVELS} levels`);
  const seen = new Set<number>();
  const parsed = levels.map((l, i) => {
    if (!isObj(l)) throw new Error(`Level ${i + 1} must be an object`);
    const level = int(l.level, 1, 100, i + 1);
    if (seen.has(level)) throw new Error(`Level ${level} is listed twice`);
    seen.add(level);
    const grants = Array.isArray(l.grants) ? l.grants : [];
    if (grants.length > MAX_GRANTS) throw new Error(`Level ${level} gives at most ${MAX_GRANTS} things`);
    return { level, grants: grants.map((g) => parseGrant(g, `Level ${level}`)) };
  });
  return { group: text(input.group, 40).trim() || 'Class', counts: input.counts !== false, follows: text(input.follows, 120).trim(), levels: parsed.sort((a, b) => a.level - b.level) };
}

/** The path a sheet defines, or null when it does not define one (or it is malformed). */
export function pathOf(data: Record<string, unknown> | undefined): Path | null {
  if (!isObj(data?.path)) return null;
  try { return parsePath(data!.path); } catch { return null; }
}
/** The highest level a path goes to. */
export const pathTop = (t: Path) => t.levels.reduce((top, l) => Math.max(top, l.level), 0);

// ---- levelling ----------------------------------------------------------------------------

export type DiceMode = 'roll' | 'average' | 'max';
function evaluate(expr: string, data: Record<string, unknown>, extra: Record<string, number>, dice: DiceMode, rng: () => number): number {
  const vars: Record<string, number> = {};
  // A field the sheet does not have yet counts as 0, so a path can be written before the sheet is complete.
  for (const m of expr.matchAll(/@([A-Za-z_]\w*)/g)) vars[m[1]!] = 0;
  for (const [k, v] of Object.entries(data)) if (typeof v === 'number') vars[k] = v;
  Object.assign(vars, extra);
  return roll(expr, { rng: dice === 'roll' ? rng : dice === 'max' ? () => 0.999999 : () => 0.5, vars }).total;
}

export interface Choice {
  /** Stable for one level-up: which path, which level, which choice. */
  id: string;
  name: string;
  pick: number;
  repeat: boolean;
  options: { name: string; text: string }[];
  from: string;
}
export interface PlannedGrant { from: string; grant: Exclude<Grant, { type: 'choice' }> }
export interface Plan {
  path: string;
  /** The level of the path the sheet will be at afterwards. */
  level: number;
  /** Everything gained, with the choices made so far already resolved into what they give. */
  grants: PlannedGrant[];
  /** Every choice on offer, including those opened up by earlier picks. */
  choices: Choice[];
  /** Choices that still need picks before the plan can be applied. */
  open: string[];
}
export type Picks = Record<string, string[]>;
export type Library = Record<string, Path>;
const find = (library: Library, name: string): [string, Path] | undefined => Object.entries(library).find(([n]) => sameName(n, name));

/**
 * What taking the next level of a path gives a sheet, given the picks made so far. Call it again
 * as picks are made: choosing an option can open up further choices.
 */
export function planLevel(data: Record<string, unknown> | undefined, pathName: string, library: Library, picks: Picks = {}): Plan {
  const found = find(library, pathName);
  if (!found) throw new Error(`There is no path called "${pathName}"`);
  const [name, path] = found;
  const have = pathsOf(data);
  const level = (have.find((t) => sameName(t.name, name))?.level ?? 0) + 1;
  if (level > pathTop(path)) throw new Error(`${name} goes no further than level ${pathTop(path)}`);
  const plan: Plan = { path: name, level, grants: [], choices: [], open: [] };
  const started = new Set(have.map((t) => t.name.toLowerCase()));
  const walk = (from: string, grants: Grant[], path: string) => {
    for (const g of grants) {
      if (g.type === 'choice') {
        const id = `${path}/${g.name}`;
        plan.choices.push({ id, name: g.name, pick: g.pick, repeat: g.repeat, options: g.options.map((o) => ({ name: o.name, text: o.text })), from });
        const chosen = (picks[id] ?? []).filter((p) => g.options.some((o) => o.name === p)).slice(0, g.pick);
        const valid = g.repeat ? chosen : [...new Set(chosen)];
        if (valid.length < Math.min(g.pick, g.repeat ? g.pick : g.options.length)) plan.open.push(id);
        valid.forEach((p, i) => walk(from, g.options.find((o) => o.name === p)!.grants, `${id}/${p}${g.repeat ? `#${i}` : ''}`));
      } else {
        plan.grants.push({ from, grant: g });
        if (g.type === 'path' && !started.has(g.name.toLowerCase())) {
          started.add(g.name.toLowerCase());
          const other = find(library, g.name);
          // A path that starts partway through gets what it gives at that level, not the levels before.
          if (other) walk(other[0], other[1].levels.find((l) => l.level === level)?.grants ?? [], `${other[0]}@${level}`);
        }
      }
    }
  };
  walk(name, path.levels.find((l) => l.level === level)?.grants ?? [], `${name}@${level}`);
  // Tracks that keep pace with this one, and were started at an earlier level.
  for (const t of have) {
    const follower = find(library, t.name);
    if (follower && sameName(follower[1].follows, name) && t.level < level) walk(follower[0], follower[1].levels.find((l) => l.level === level)?.grants ?? [], `${follower[0]}@${level}`);
  }
  return plan;
}

export interface Applied { data: Data; gained: string[] }
/** The sheet after a plan is carried out, and a line for each thing it gained. */
export function applyPlan(dataIn: Record<string, unknown> | undefined, plan: Plan, library: Library, dice: DiceMode = 'average', rng: () => number = Math.random): Applied {
  if (plan.open.length) throw new Error(`Still to choose: ${plan.open.map((id) => plan.choices.find((c) => c.id === id)!.name).join(', ')}`);
  const data = { ...(dataIn ?? {}) } as Data;
  const gained: string[] = [];
  let paths = pathsOf(data);
  const setLevel = (name: string, level: number) => {
    paths = paths.some((t) => sameName(t.name, name)) ? paths.map((t) => (sameName(t.name, name) ? { ...t, level } : t)) : [...paths, { name, level }];
  };
  setLevel(plan.path, plan.level);
  for (const t of paths) {
    const follower = find(library, t.name);
    if (follower && sameName(follower[1].follows, plan.path)) setLevel(t.name, plan.level);
  }
  const characterLevel = () => paths.reduce((sum, t) => sum + (find(library, t.name)?.[1].counts === false ? 0 : find(library, t.name) ? t.level : 0), 0);
  let features = featuresOf(data);
  // A sheet written before features were a list may hold them as prose. Keep what was written.
  if (typeof data.features === 'string' && data.features.trim()) features = [{ name: 'Earlier notes', text: data.features.slice(0, 4000), source: '' }];
  let pools = resourcesOf(data);
  let abilities = Array.isArray(data.abilities) ? [...data.abilities] : [];
  for (const { from, grant: g } of plan.grants) {
    const source = `${from} ${plan.level}`;
    const extra = { level: plan.level, character_level: characterLevel() };
    if (g.type === 'field') {
      const value = evaluate(g.value, data, extra, dice, rng);
      const fields = g.fields.split(',').map((f) => f.trim());
      for (const f of fields) data[f] = g.op === 'set' ? value : g.op === 'max' ? Math.max(num(data, f), value) : num(data, f) + value;
      gained.push(`${g.label || fields[0]}: ${g.op === 'add' ? (value >= 0 ? `+${value}` : value) : value}`);
    } else if (g.type === 'text') {
      const old = typeof data[g.field] === 'string' ? (data[g.field] as string) : '';
      const parts = old.split(',').map((s) => s.trim()).filter(Boolean);
      data[g.field] = g.op === 'set' ? g.value : [...parts, ...g.value.split(',').map((s) => s.trim()).filter((s) => s && !parts.some((p) => sameName(p, s)))].join(', ');
      gained.push(`${g.field.replace(/_/g, ' ')}: ${g.value}`);
    } else if (g.type === 'feature') {
      features = [...features.filter((f) => !sameName(f.name, g.name)), { name: g.name, text: g.text, source }];
      gained.push(g.name);
    } else if (g.type === 'ability') {
      abilities = [...abilities.filter((a) => !(isObj(a) && sameName(text(a.name, 60), g.ability.name))), g.ability];
      gained.push(`Ability: ${g.ability.name}`);
    } else if (g.type === 'resource') {
      const max = Math.max(0, Math.round(evaluate(g.max, data, extra, 'average', rng)));
      const old = pools.find((r) => sameName(r.name, g.name));
      pools = old ? pools.map((r) => (r === old ? { ...r, max, per: g.per, spent: Math.min(r.spent, max) } : r)) : [...pools, { name: g.name, max, spent: 0, per: g.per }];
      if (!old || old.max !== max) gained.push(`${g.name}: ${max}`);
    } else if (g.type === 'path') {
      if (!paths.some((t) => sameName(t.name, g.name))) {
        setLevel(find(library, g.name)?.[0] ?? g.name, plan.level);
        gained.push(g.name);
      }
    }
  }
  data.paths = paths as unknown as Json;
  if (features.length) data.features = features.slice(0, MAX_FEATURES) as unknown as Json;
  if (pools.length) data.resources = pools.slice(0, MAX_RESOURCES) as unknown as Json;
  if (abilities.length) data.abilities = abilities as Json;
  const level = characterLevel();
  if (level > 0) data.level = level;
  return { data, gained };
}

// ---- quests and coins -----------------------------------------------------------------------

export interface Objective { text: string; done: boolean; optional: boolean }
export type QuestStatus = 'open' | 'done' | 'failed';
export interface Quest {
  status: QuestStatus;
  objectives: Objective[];
  /** Who asked for it. A sheet's name links to that sheet. */
  giver: string;
  /** Experience for finishing it. */
  xp: number;
  /** Coins for finishing it, by coin field. */
  coins: Record<string, number>;
  /** Anything else promised, in words. */
  reward: string;
}
export const QUEST_STATUSES: readonly QuestStatus[] = ['open', 'done', 'failed'];
export const MAX_OBJECTIVES = 30;
/** Reads a quest out of a sheet's data, ignoring anything malformed. */
export function questOf(data: Record<string, unknown> | undefined): Quest {
  const list = Array.isArray(data?.objectives) ? (data!.objectives as unknown[]) : [];
  const coins: Record<string, number> = {};
  if (isObj(data?.coins)) for (const [k, v] of Object.entries(data!.coins as object)) if (FIELD.test(k) && typeof v === 'number' && v > 0) coins[k] = Math.round(v);
  return {
    status: data?.status === 'done' || data?.status === 'failed' ? data.status : 'open',
    objectives: list.filter(isObj).map((o) => ({ text: text(o.text, 300).trim(), done: !!o.done, optional: !!o.optional })).filter((o) => o.text).slice(0, MAX_OBJECTIVES),
    giver: text(data?.giver, 120).trim(),
    xp: int(data?.xp, 0, 10_000_000, 0),
    coins,
    reward: text(data?.reward, 500),
  };
}
/** How far along a quest is: objectives that must be done, and how many are. */
export function questProgress(q: Quest): { done: number; of: number } {
  const needed = q.objectives.filter((o) => !o.optional);
  return { done: needed.filter((o) => o.done).length, of: needed.length };
}

/** Coins as a short line: "12 gp, 5 sp". */
export function coinLine(coins: Record<string, unknown> | undefined, order: string[]): string {
  const keys = [...order, ...Object.keys(coins ?? {}).filter((k) => !order.includes(k))];
  return keys.filter((k) => num(coins, k) > 0).map((k) => `${num(coins, k)} ${k}`).join(', ');
}
/** Shares coins between `ways` people: what each gets, and what is left over. */
export function splitCoins(coins: Record<string, number>, ways: number): { each: Record<string, number>; left: Record<string, number> } {
  const each: Record<string, number> = {};
  const left: Record<string, number> = {};
  for (const [k, v] of Object.entries(coins)) {
    const share = ways > 0 ? Math.floor(v / ways) : 0;
    if (share > 0) each[k] = share;
    if (v - share * ways > 0) left[k] = v - share * ways;
  }
  return { each, left };
}
