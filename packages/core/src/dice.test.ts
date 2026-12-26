import { describe, expect, it } from 'vitest';
import { DiceError, roll, validateDice } from './dice.js';

/** Deterministic rng that yields the given die faces for a die with `sides` sides. */
const faces = (sides: number, ...values: number[]) => {
  let i = 0;
  return () => ((values[i++ % values.length]! - 1) + 0.5) / sides;
};

describe('roll', () => {
  it('does arithmetic with precedence and parentheses', () => {
    expect(roll('2 + 3 * 4').total).toBe(14);
    expect(roll('(2 + 3) * 4').total).toBe(20);
    expect(roll('-3 + 10 / 4').total).toBe(-0.5);
  });

  it('rolls dice and reports each die', () => {
    const r = roll('2d6+3', { rng: faces(6, 4, 5) });
    expect(r.total).toBe(12);
    expect(r.terms[0]!.rolls.map((d) => d.value)).toEqual([4, 5]);
    expect(r.text).toBe('2d6[4, 5] + 3');
  });

  it('keeps and drops dice', () => {
    expect(roll('4d6kh3', { rng: faces(6, 1, 6, 3, 5) }).total).toBe(14);
    expect(roll('2d20kl1', { rng: faces(20, 17, 4) }).total).toBe(4);
    expect(roll('4d6dl1', { rng: faces(6, 1, 6, 3, 5) }).total).toBe(14);
    expect(roll('2d20kh', { rng: faces(20, 17, 4) }).total).toBe(17);
  });

  it('explodes dice', () => {
    const r = roll('1d6!', { rng: faces(6, 6, 6, 2) });
    expect(r.total).toBe(14);
    expect(r.terms[0]!.rolls).toHaveLength(3);
  });

  it('supports fate dice, percentile dice, variables and functions', () => {
    expect(roll('4dF', { rng: () => 0.99 }).total).toBe(4);
    expect(roll('d%', { rng: () => 0.5 }).total).toBe(51);
    expect(roll('1d20 + @str', { rng: faces(20, 10), vars: { str: 3 } }).total).toBe(13);
    expect(roll('max(1d8, 5)', { rng: faces(8, 2) }).total).toBe(5);
  });

  it('stays within the die range', () => {
    for (let i = 0; i < 500; i++) {
      const t = roll('1d20').total;
      expect(t).toBeGreaterThanOrEqual(1);
      expect(t).toBeLessThanOrEqual(20);
    }
  });

  it('rejects bad input', () => {
    for (const bad of ['', '2d', '2d6+', '1/0', '(1+2', '@nope', '5000d6', '1d0', 'foo(2)', '2 2'])
      expect(() => roll(bad), bad).toThrow(DiceError);
    expect(validateDice('2d6+1')).toBeNull();
    expect(validateDice('2d6+')).toMatch(/Unexpected end/);
  });
});
