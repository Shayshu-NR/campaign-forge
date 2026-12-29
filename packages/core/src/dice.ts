/**
 * Dice expression engine.
 *
 *   2d6+3          sum of dice and arithmetic (+ - * / and parentheses)
 *   4d6kh3         keep highest 3 (also kl, dh, dl)
 *   2d20kh1        "advantage" in d20 systems
 *   3d6!           exploding dice (re-roll and add on a maximum)
 *   4dF  d%        Fate dice and percentile dice
 *   1d20+@str      variables, resolved from the `vars` option
 *   max(1d8, 3)    functions: min, max, floor, ceil, round, abs
 */

export interface DieRoll {
  value: number;
  kept: boolean;
}

export interface DiceTerm {
  notation: string;
  sides: number | 'F';
  rolls: DieRoll[];
  total: number;
}

export interface RollResult {
  expr: string;
  total: number;
  terms: DiceTerm[];
  /** Human readable breakdown, e.g. "2d6[4, 5] + 3". */
  text: string;
  /** What the campaign's rules changed about it after the dice landed. */
  notes?: { by: string; text: string; from: number; to: number }[];
}

export interface RollOptions {
  /** Returns a float in [0, 1). Defaults to Math.random. */
  rng?: () => number;
  vars?: Record<string, number>;
}

export class DiceError extends Error {}

const MAX_DICE = 1000;
const MAX_SIDES = 100000;
const MAX_EXPLOSIONS = 100;
const FUNCTIONS: Record<string, (...n: number[]) => number> = {
  min: Math.min,
  max: Math.max,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  abs: Math.abs,
};

interface Value {
  n: number;
  text: string;
}

export function roll(expr: string, options: RollOptions = {}): RollResult {
  const rng = options.rng ?? Math.random;
  const vars = options.vars ?? {};
  const src = expr.trim();
  if (!src) throw new DiceError('Empty dice expression');
  if (src.length > 200) throw new DiceError('Dice expression is too long');
  const terms: DiceTerm[] = [];
  let pos = 0;
  let diceCount = 0;

  const ws = () => {
    while (pos < src.length && /\s/.test(src[pos]!)) pos++;
  };
  const peek = () => {
    ws();
    return src[pos] ?? '';
  };
  const fail = (msg: string): never => {
    throw new DiceError(`${msg} at position ${pos + 1} in "${src}"`);
  };
  const readInt = (): number | null => {
    const m = /^\d+/.exec(src.slice(pos));
    if (!m) return null;
    pos += m[0].length;
    return Number(m[0]);
  };

  function rollDice(count: number): Value {
    const start = pos;
    pos++; // the "d"
    let sides: number | 'F';
    if (src[pos] === 'F' || src[pos] === 'f') {
      sides = 'F';
      pos++;
    } else if (src[pos] === '%') {
      sides = 100;
      pos++;
    } else {
      sides = readInt() ?? fail('Expected a number of sides');
    }
    if (count < 1 || count > MAX_DICE) fail(`Dice count must be between 1 and ${MAX_DICE}`);
    if (sides !== 'F' && (sides < 1 || sides > MAX_SIDES)) fail(`Sides must be between 1 and ${MAX_SIDES}`);
    diceCount += count;
    if (diceCount > MAX_DICE) fail(`Too many dice (limit ${MAX_DICE})`);

    const one = () => (sides === 'F' ? Math.floor(rng() * 3) - 1 : Math.floor(rng() * (sides as number)) + 1);
    const rolls: DieRoll[] = [];
    let explode = false;
    if (src[pos] === '!') {
      if (sides === 'F' || sides < 2) fail('Only dice with 2 or more sides can explode');
      explode = true;
      pos++;
    }
    for (let i = 0; i < count; i++) {
      let v = one();
      rolls.push({ value: v, kept: true });
      let guard = 0;
      while (explode && v === sides && guard++ < MAX_EXPLOSIONS) {
        v = one();
        rolls.push({ value: v, kept: true });
      }
    }
    const mod = /^(kh|kl|dh|dl)/i.exec(src.slice(pos));
    if (mod) {
      pos += 2;
      const n = readInt() ?? 1;
      const kind = mod[1]!.toLowerCase();
      const order = rolls.map((r, i) => ({ v: r.value, i })).sort((a, b) => a.v - b.v);
      const low = kind === 'kl' || kind === 'dl';
      const picked = new Set((low ? order : order.reverse()).slice(0, n).map((o) => o.i));
      const keepPicked = kind === 'kh' || kind === 'kl';
      rolls.forEach((r, i) => (r.kept = picked.has(i) === keepPicked));
    }
    const total = rolls.reduce((sum, r) => sum + (r.kept ? r.value : 0), 0);
    const notation = `${count}${src.slice(start, pos)}`;
    terms.push({ notation, sides, rolls, total });
    const shown = rolls.map((r) => (r.kept ? String(r.value) : `~${r.value}~`)).join(', ');
    return { n: total, text: `${notation}[${shown}]` };
  }

  function primary(): Value {
    const c = peek();
    if (c === '(') {
      pos++;
      const v = additive();
      if (peek() !== ')') fail('Expected ")"');
      pos++;
      return { n: v.n, text: `(${v.text})` };
    }
    if (c === '-') {
      pos++;
      const v = primary();
      return { n: -v.n, text: `-${v.text}` };
    }
    if (c === '@') {
      pos++;
      const m = /^[A-Za-z_][\w.]*/.exec(src.slice(pos));
      if (!m) fail('Expected a variable name after "@"');
      pos += m![0].length;
      const value = vars[m![0]];
      if (typeof value !== 'number' || !Number.isFinite(value)) fail(`Unknown variable "@${m![0]}"`);
      return { n: value!, text: `${value}` };
    }
    if (c === 'd' || c === 'D') return rollDice(1);
    const name = /^[A-Za-z]+/.exec(src.slice(pos));
    if (name) {
      const fn = FUNCTIONS[name[0].toLowerCase()];
      if (!fn) fail(`Unknown function "${name[0]}"`);
      pos += name[0].length;
      if (peek() !== '(') fail('Expected "("');
      pos++;
      const args: Value[] = [additive()];
      while (peek() === ',') {
        pos++;
        args.push(additive());
      }
      if (peek() !== ')') fail('Expected ")"');
      pos++;
      return { n: fn!(...args.map((a) => a.n)), text: `${name[0]}(${args.map((a) => a.text).join(', ')})` };
    }
    const int = readInt();
    if (int === null) return fail(c ? `Unexpected "${c}"` : 'Unexpected end of expression');
    if (src[pos] === 'd' || src[pos] === 'D') return rollDice(int);
    if (src[pos] === '.') {
      pos++;
      const frac = /^\d+/.exec(src.slice(pos));
      if (!frac) fail('Expected digits after "."');
      pos += frac![0].length;
      const n = Number(`${int}.${frac![0]}`);
      return { n, text: String(n) };
    }
    return { n: int, text: String(int) };
  }

  function multiplicative(): Value {
    let left = primary();
    for (;;) {
      const c = peek();
      if (c !== '*' && c !== '/') return left;
      pos++;
      const right = primary();
      if (c === '/' && right.n === 0) fail('Division by zero');
      left = { n: c === '*' ? left.n * right.n : left.n / right.n, text: `${left.text} ${c} ${right.text}` };
    }
  }

  function additive(): Value {
    let left = multiplicative();
    for (;;) {
      const c = peek();
      if (c !== '+' && c !== '-') return left;
      pos++;
      const right = multiplicative();
      left = { n: c === '+' ? left.n + right.n : left.n - right.n, text: `${left.text} ${c} ${right.text}` };
    }
  }

  const value = additive();
  if (peek() !== '') fail(`Unexpected "${peek()}"`);
  return { expr: src, total: Math.round(value.n * 1000) / 1000, terms, text: value.text };
}

/** Checks an expression without rolling anything the caller will see. Returns an error message or null. */
export function validateDice(expr: string, vars?: Record<string, number>): string | null {
  try {
    roll(expr, { rng: () => 0, vars });
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}
