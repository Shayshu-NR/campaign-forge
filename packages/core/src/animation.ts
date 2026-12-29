/**
 * Animations and abilities.
 *
 * An animation is a short effect drawn on the map between two points: where it starts ("from",
 * usually the token of whoever is acting) and where it lands ("to"). It is a list of steps played
 * one after another, or together. It is data, not code, so it can be made in a form, stored,
 * exported, and drawn the same way in every browser.
 *
 * An ability is something a sheet can do, shown as a button on it. Using one raises the
 * `ability.used` event, which scripts listen for.
 */
export const STEP_TYPES = {
  projectile: 'Something flying from the start to the target',
  beam: 'A line between the start and the target',
  burst: 'A filled circle that grows and fades',
  ring: 'An outline that grows and fades',
  glow: 'A soft light that swells and fades in place',
} as const;
export type StepType = keyof typeof STEP_TYPES;

export interface AnimationStep {
  type: StepType;
  color: string;
  /** In cells: how wide a projectile or beam is, or how far a burst, ring or glow reaches. */
  size: number;
  /** Seconds. */
  duration: number;
  /** Where a burst, ring or glow happens. Projectiles and beams always run from the start to the target. */
  at: 'from' | 'to';
  /** Projectiles only: leave a fading streak behind. */
  trail: boolean;
  /** Start at the same moment as the step before, instead of after it. */
  together: boolean;
}

export interface Animation {
  id: string;
  campaignId: string;
  name: string;
  steps: AnimationStep[];
  /** The name of a sound effect track to play with it, or ''. */
  sound: string;
}

export const MAX_STEPS = 8;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Checks and tidies the steps of an animation. Throws with a message for the person who made it. */
export function parseSteps(input: unknown): AnimationStep[] {
  if (!Array.isArray(input) || !input.length) throw new Error('An animation needs at least one step');
  if (input.length > MAX_STEPS) throw new Error(`An animation can have ${MAX_STEPS} steps`);
  return input.map((raw, i) => {
    const s = (raw ?? {}) as Record<string, unknown>;
    const where = `Step ${i + 1}`;
    if (typeof s.type !== 'string' || !(s.type in STEP_TYPES)) throw new Error(`${where}: "type" must be one of ${Object.keys(STEP_TYPES).join(', ')}`);
    const color = s.color ?? '#ff8a1f';
    if (typeof color !== 'string' || !HEX_COLOR.test(color)) throw new Error(`${where}: "color" must be written like #ff8a1f`);
    const number = (key: 'size' | 'duration', fallback: number, min: number, max: number) => {
      const v = s[key] ?? fallback;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${where}: "${key}" must be between ${min} and ${max}`);
      return v;
    };
    const moving = s.type === 'projectile' || s.type === 'beam';
    return {
      type: s.type as StepType, color: color.toLowerCase(),
      size: number('size', moving ? 0.5 : 2, 0.05, 30),
      duration: number('duration', 0.6, 0.05, 10),
      at: s.at === 'from' ? 'from' : 'to',
      trail: !!s.trail && s.type === 'projectile',
      together: !!s.together && i > 0,
    };
  });
}

/** When each step starts and ends, in seconds from the start of the animation. */
export function timeline(steps: AnimationStep[]): { step: AnimationStep; start: number; end: number }[] {
  const out: { step: AnimationStep; start: number; end: number }[] = [];
  let cursor = 0;
  for (const step of steps) {
    const previous = out[out.length - 1];
    const start = step.together && previous ? previous.start : cursor;
    out.push({ step, start, end: start + step.duration });
    cursor = Math.max(cursor, start + step.duration);
  }
  return out;
}
export const animationLength = (steps: AnimationStep[]) => Math.max(0, ...timeline(steps).map((t) => t.end));

const step = (type: StepType, color: string, size: number, duration: number, extra: Partial<AnimationStep> = {}): AnimationStep =>
  ({ type, color, size, duration, at: 'to', trail: false, together: false, ...extra });

/** Starting points for new animations. */
export const ANIMATION_PRESETS: { name: string; steps: AnimationStep[] }[] = [
  { name: 'Fireball', steps: [step('projectile', '#ff7a1a', 0.6, 0.55, { trail: true }), step('burst', '#ff5a00', 3.5, 0.6), step('ring', '#ffd166', 4, 0.7, { together: true })] },
  { name: 'Magic missile', steps: [step('projectile', '#9b8cff', 0.3, 0.35, { trail: true }), step('glow', '#c9c2ff', 0.8, 0.3)] },
  { name: 'Lightning bolt', steps: [step('beam', '#bfe9ff', 0.35, 0.35), step('glow', '#ffffff', 1.2, 0.3, { together: true })] },
  { name: 'Arrow', steps: [step('projectile', '#d9c7a3', 0.18, 0.3)] },
  { name: 'Healing light', steps: [step('glow', '#7dffb0', 1.6, 1.1), step('ring', '#d4ffe6', 1.8, 0.9, { together: true })] },
  { name: 'Shockwave', steps: [step('ring', '#e8eef4', 5, 0.7, { at: 'from' }), step('ring', '#e8eef4', 3.5, 0.6, { at: 'from', together: true })] },
];

/** Something a sheet can do. Kept in the sheet's `abilities` field. */
export interface Ability {
  name: string;
  description: string;
  /** 'cell' asks the person to pick a place on the map before the ability goes off. */
  target: 'none' | 'cell';
  /** The name of an animation to play from the sheet's token to the target, or ''. */
  animation: string;
  /** A dice expression to roll when it is used, or ''. */
  roll: string;
  /** What the roll does: nothing, damage to whoever stands on the target, or healing (to them, or to the user when there is no target). */
  effect: 'none' | 'damage' | 'heal';
  /** For damage: its type, such as "fire". Scripts can react to it. */
  damageType: string;
  /**
   * For damage: what the user adds to a d20 to hit, such as "5" or "@prof + @str_mod". The roll
   * has to reach the target's armour. Empty means the ability always lands.
   */
  attack: string;
  /** For damage: the field of the target's sheet it adds to a d20 to save, such as "dex_mod". Empty means no save. */
  save: string;
  /** What that save has to reach. */
  saveDc: number;
  /** Whether a target that saves takes half (true) or nothing. */
  saveHalf: boolean;
  /** Whether its damage counts as magical. Scripts see it on the hit, for resistances that only magic gets past. */
  magical: boolean;
  /** How many times it strikes when used once: 2 for a creature that attacks twice. Each strike rolls on its own. */
  times: number;
  /** How many times it can be used before a rest. 0 means as often as wanted. */
  uses: number;
  /** For an ability that comes back by itself: at the start of each of the sheet's turns a d6 is rolled, and this or higher restores it. 0 means it does not. */
  recharge: number;
  /** The name of a pool on the sheet that each use spends from, such as "Spell slots (1st)". Empty for none. */
  resource: string;
  /** How much of the pool one use spends. */
  cost: number;
}
/** The sheet field that counts how often each limited ability has been used: `{ "Fire Breath": 1 }`. */
export const USES_FIELD = 'uses_spent';
/** How many uses of an ability are gone. */
export function usesSpent(data: Record<string, unknown> | undefined, ability: string): number {
  const spent = data?.[USES_FIELD];
  const n = spent && typeof spent === 'object' && !Array.isArray(spent) ? (spent as Record<string, unknown>)[ability] : 0;
  return typeof n === 'number' && n > 0 ? Math.floor(n) : 0;
}
/** How often an ability can be used in all: a recharging ability with no number has one use. */
export const usesOf = (a: Ability): number => a.uses || (a.recharge ? 1 : 0);
export const MAX_ABILITIES = 40;
const FIELD_NAME = /^[A-Za-z_][\w]{0,39}$/;

const whole = (v: unknown, min: number, max: number, otherwise: number) => (typeof v === 'number' && Number.isFinite(v) && Math.round(v) >= min ? Math.min(max, Math.round(v)) : otherwise);
/** Reads the abilities out of a sheet's data, ignoring anything malformed. */
export function abilitiesOf(data: Record<string, unknown> | undefined): Ability[] {
  const list = data?.abilities;
  if (!Array.isArray(list)) return [];
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  return list.slice(0, MAX_ABILITIES)
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object' && typeof (a as any).name === 'string' && !!(a as any).name.trim())
    .map((a) => ({ name: text(a.name, 60).trim(), description: text(a.description, 500), target: a.target === 'cell' ? 'cell' : 'none', animation: text(a.animation, 60), roll: text(a.roll, 100),
      effect: a.effect === 'damage' || a.effect === 'heal' ? a.effect : 'none', damageType: a.effect === 'damage' ? text(a.damageType, 30).trim().toLowerCase() : '',
      attack: a.effect === 'damage' ? text(typeof a.attack === 'number' ? String(a.attack) : a.attack, 60).trim() : '',
      save: a.effect === 'damage' && FIELD_NAME.test(text(a.save, 40).trim()) ? text(a.save, 40).trim() : '',
      saveDc: typeof a.saveDc === 'number' && Number.isFinite(a.saveDc) ? Math.max(0, Math.min(99, Math.round(a.saveDc))) : 10,
      saveHalf: a.saveHalf !== false,
      magical: !!a.magical,
      times: whole(a.times, 1, 6, 1), uses: whole(a.uses, 0, 99, 0), recharge: whole(a.recharge, 2, 6, 0),
      resource: text(a.resource, 60).trim(), cost: whole(a.cost, 1, 99, 1),
    }));
}
