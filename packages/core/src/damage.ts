/**
 * Damage and healing. The server works out a hit in three steps: it describes the hit, lets
 * scripts change it, and then takes what is left off the target's hit points. Which fields are
 * the hit points is the campaign's choice, because the app does not assume a rule system.
 */

/**
 * The sheet fields a fight reads. All but `hp` may be empty, for systems without them: `armor` is
 * the number an attack roll has to reach, and `initiative` is what a sheet adds to its roll for
 * a place in the order.
 */
export interface CombatRules { hp: string; hpMax: string; tempHp: string; armor: string; initiative: string }
export const DEFAULT_COMBAT_RULES: CombatRules = { hp: 'hp', hpMax: 'hp_max', tempHp: 'temp_hp', armor: 'ac', initiative: 'initiative' };

const FIELD = /^[A-Za-z_][\w]{0,39}$/;

/** Checks the rules a game master typed. Throws with a message for them. */
export function parseCombatRules(input: unknown, before: CombatRules = DEFAULT_COMBAT_RULES): CombatRules {
  const r = (input ?? {}) as Record<string, unknown>;
  const field = (key: keyof CombatRules, label: string, optional: boolean) => {
    const v = r[key] === undefined ? before[key] : r[key];
    if (typeof v !== 'string') throw new Error(`"${key}" must be the name of a sheet field`);
    const name = v.trim();
    if (!name && optional) return '';
    if (!FIELD.test(name)) throw new Error(`The field for ${label} must be a field name such as "${DEFAULT_COMBAT_RULES[key]}": letters, digits and underscores`);
    return name;
  };
  const rules = {
    hp: field('hp', 'hit points', false), hpMax: field('hpMax', 'maximum hit points', true), tempHp: field('tempHp', 'temporary hit points', true),
    armor: field('armor', 'armour', true), initiative: field('initiative', 'initiative', true),
  };
  const used = [rules.hp, rules.hpMax, rules.tempHp].filter(Boolean);
  if (new Set(used).size !== used.length) throw new Error('Hit points, their maximum and temporary hit points must be three different fields');
  return rules;
}

/** Something a sheet carries: another sheet, and whether it is in use. Kept in the sheet's `items` field. */
export interface HeldItem { id: string; equipped: boolean }
export const MAX_ITEMS = 60;

/** The conditions a sheet is under ("prone", "poisoned"), kept in its `conditions` field. */
export const MAX_CONDITIONS = 20;
export function conditionsOf(data: Record<string, unknown> | undefined): string[] {
  const list = data?.conditions;
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((c): c is string => typeof c === 'string' && !!c.trim()).map((c) => c.trim().slice(0, 40)))].slice(0, MAX_CONDITIONS);
}

/** Where a sheet keeps how many rounds each of its conditions has left. A condition without an entry lasts until removed. */
export const CONDITION_ROUNDS = 'condition_rounds';
/** Rounds left for the conditions that are timed. */
export function conditionRounds(data: Record<string, unknown> | undefined): Record<string, number> {
  const raw = data?.[CONDITION_ROUNDS];
  const now = conditionsOf(data);
  const out: Record<string, number> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (now.includes(k) && typeof v === 'number' && v > 0) out[k] = Math.min(1000, Math.floor(v));
  }
  return out;
}
/** A round passes: timed conditions count down, and those that reach nothing end. Null if the sheet has none. */
export function tickConditions(data: Record<string, unknown> | undefined): { changes: Record<string, unknown>; ended: string[] } | null {
  const rounds = conditionRounds(data);
  if (!Object.keys(rounds).length) return null;
  const ended = Object.keys(rounds).filter((k) => rounds[k]! <= 1);
  const left = Object.fromEntries(Object.entries(rounds).filter(([k]) => !ended.includes(k)).map(([k, v]) => [k, v - 1]));
  return { changes: { [CONDITION_ROUNDS]: left, ...(ended.length ? { conditions: conditionsOf(data).filter((c) => !ended.includes(c)) } : {}) }, ended };
}

export function itemsOf(data: Record<string, unknown> | undefined): HeldItem[] {
  const list = data?.items;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: HeldItem[] = [];
  for (const raw of list) {
    const id = raw && typeof raw === 'object' ? (raw as any).id : null;
    if (typeof id !== 'string' || !id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, equipped: (raw as any).equipped !== false });
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

export interface HitParty { id: string; name: string; kind: string; ownerId: string | null }
/** One change a script made to a hit, for the log. */
export interface HitNote { by: string; text: string; from: number; to: number }

/** A hit on its way to a sheet. Scripts see this and may change `amount`. */
export interface Hit {
  target: HitParty;
  /** Who dealt it, when that is known. */
  source: HitParty | null;
  /** What it stands at now. */
  amount: number;
  /** What it was before any script touched it. */
  original: number;
  /** Free text, such as "fire". Empty when nobody said. */
  type: string;
  /** True for healing: the amount is added instead of taken away. */
  heal: boolean;
  /** True when it came from an ability marked as magical. */
  magical: boolean;
  /** The ability that caused it, if one did. */
  ability: string | null;
  /** The names of the items the target has equipped, and the source's. */
  items: string[];
  sourceItems: string[];
  notes: HitNote[];
}

/** What a hit comes to once scripts have had their say: a whole number, never below zero. */
export const finalAmount = (amount: number) => (Number.isFinite(amount) ? Math.max(0, Math.floor(amount + 1e-9)) : 0);

export interface Settled {
  /** False when the sheet has no hit point field, so there was nothing to change. */
  tracked: boolean;
  before: number;
  after: number;
  max: number | null;
  /** How much temporary hit points soaked up. */
  absorbed: number;
  /** The fields to write back. */
  changes: Record<string, number>;
}

/** Applies an amount to a sheet's hit points. Temporary hit points go first; healing stops at the maximum. */
export function settle(data: Record<string, unknown>, rules: CombatRules, amountIn: number, heal: boolean): Settled {
  const amount = finalAmount(amountIn);
  const num = (key: string) => (key && typeof data[key] === 'number' && Number.isFinite(data[key] as number) ? (data[key] as number) : null);
  const hp = num(rules.hp);
  const max = num(rules.hpMax);
  if (hp === null) return { tracked: false, before: 0, after: 0, max, absorbed: 0, changes: {} };
  if (heal) {
    // Healing never lowers hit points that are already above the maximum.
    const after = max === null ? hp + amount : Math.max(hp, Math.min(max, hp + amount));
    return { tracked: true, before: hp, after, max, absorbed: 0, changes: after === hp ? {} : { [rules.hp]: after } };
  }
  const temp = Math.max(0, num(rules.tempHp) ?? 0);
  const absorbed = Math.min(temp, amount);
  const after = Math.max(0, hp - (amount - absorbed));
  const changes: Record<string, number> = {};
  if (absorbed) changes[rules.tempHp] = temp - absorbed;
  if (after !== hp) changes[rules.hp] = after;
  return { tracked: true, before: hp, after, max, absorbed, changes };
}

/** A hit as one line for the log: "Pip takes 5 fire damage (8, less 3 from Ember ward)". */
export function describeHit(p: { target: { name: string }; amount: number; original: number; type: string; heal: boolean; notes: HitNote[]; absorbed?: number }): string {
  const what = p.heal ? `regains ${p.amount} hit point${p.amount === 1 ? '' : 's'}` : p.amount === 0 ? `takes no ${p.type ? `${p.type} ` : ''}damage` : `takes ${p.amount} ${p.type ? `${p.type} ` : ''}damage`;
  const why = p.notes.map((n) => {
    const d = n.to - n.from;
    const label = n.text || n.by;
    return d === 0 ? label : `${d < 0 ? `${-d} less` : `${d} more`} from ${label}`;
  });
  const parts = [...(p.notes.length && p.original !== p.amount ? [`${p.original} rolled`] : []), ...why, ...(p.absorbed ? [`${p.absorbed} soaked by temporary hit points`] : [])];
  return `${p.target.name} ${what}${parts.length ? ` (${parts.join(', ')})` : ''}`;
}
