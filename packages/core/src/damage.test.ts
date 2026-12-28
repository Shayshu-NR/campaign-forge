import { describe, expect, it } from 'vitest';
import { DEFAULT_COMBAT_RULES as R, describeHit, finalAmount, itemsOf, parseCombatRules, settle } from './damage.js';
import { abilitiesOf } from './animation.js';

describe('damage', () => {
  it('takes damage off temporary hit points first and never goes below zero', () => {
    expect(settle({ hp: 10, hp_max: 12, temp_hp: 4 }, R, 6, false)).toMatchObject({ before: 10, after: 8, absorbed: 4, changes: { temp_hp: 0, hp: 8 } });
    expect(settle({ hp: 3 }, R, 50, false)).toMatchObject({ after: 0, changes: { hp: 0 } });
    expect(settle({ hp: 3 }, R, 0, false).changes).toEqual({});
    expect(settle({ name: 'no hit points' }, R, 5, false)).toMatchObject({ tracked: false, changes: {} });
  });

  it('heals up to the maximum, and leaves temporary hit points alone', () => {
    expect(settle({ hp: 5, hp_max: 12, temp_hp: 3 }, R, 20, true)).toMatchObject({ after: 12, changes: { hp: 12 } });
    expect(settle({ hp: 5 }, R, 20, true).after).toBe(25);
    expect(settle({ hp: 15, hp_max: 12 }, R, 4, true).changes).toEqual({});
  });

  it('uses whichever fields the campaign names', () => {
    const rules = parseCombatRules({ hp: 'wounds', hpMax: '', tempHp: '' });
    expect(settle({ wounds: 7, hp: 99 }, rules, 3, false).changes).toEqual({ wounds: 4 });
    expect(() => parseCombatRules({ hp: 'hit points' })).toThrow(/field name/);
    expect(() => parseCombatRules({ hp: 'hp', hpMax: 'hp' })).toThrow(/different/);
    expect(parseCombatRules({})).toEqual(R);
  });

  it('rounds what scripts leave down to a whole number', () => {
    expect([finalAmount(7.9), finalAmount(-3), finalAmount(NaN), finalAmount(0.3 * 10)]).toEqual([7, 0, 0, 3]);
  });

  it('reads the items and ability effects on a sheet, ignoring nonsense', () => {
    expect(itemsOf({ items: [{ id: 'a' }, { id: 'b', equipped: false }, { id: 'a' }, 'x', { id: 5 }] })).toEqual([{ id: 'a', equipped: true }, { id: 'b', equipped: false }]);
    expect(abilitiesOf({ abilities: [{ name: 'Bite', effect: 'damage', damageType: 'Piercing' }, { name: 'Wave', effect: 'explode' }] }).map((a) => [a.effect, a.damageType])).toEqual([['damage', 'piercing'], ['none', '']]);
  });

  it('describes a hit for the log', () => {
    const target = { name: 'Pip' };
    expect(describeHit({ target, amount: 5, original: 8, type: 'fire', heal: false, notes: [{ by: 'Wards', text: 'Ember ward', from: 8, to: 5 }] })).toBe('Pip takes 5 fire damage (8 rolled, 3 less from Ember ward)');
    expect(describeHit({ target, amount: 0, original: 8, type: '', heal: false, notes: [{ by: 'Wards', text: '', from: 8, to: 0 }] })).toBe('Pip takes no damage (8 rolled, 8 less from Wards)');
    expect(describeHit({ target, amount: 1, original: 1, type: '', heal: true, notes: [] })).toBe('Pip regains 1 hit point');
    expect(describeHit({ target, amount: 6, original: 6, type: '', heal: false, notes: [], absorbed: 4 })).toBe('Pip takes 6 damage (4 soaked by temporary hit points)');
  });
});

import { parseNotes, parseInline } from './notes.js';
import { conditionsOf } from './damage.js';
describe('pictures in notes, and conditions', () => {
  it('reads the monsters of an encounter from a fenced block', () => {
    const blocks = parseNotes('Before.\n\n```encounter\n3 Skeleton\n2 x Giant Spider\n[[Rinelda Smitt]]\nat 12, 8\n```\n\nAfter.\n\n```\nplain | text\n```');
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'encounter', 'paragraph', 'code']);
    expect(blocks[1]).toEqual({ type: 'encounter', monsters: [{ name: 'Skeleton', count: 3 }, { name: 'Giant Spider', count: 2 }, { name: 'Rinelda Smitt', count: 1 }], at: { x: 12, y: 8 } });
  });

  it('shows only pictures uploaded to the server', () => {
    const id = 'a'.repeat(32);
    expect(parseInline(`See ![the map](/api/assets/${id}) here`)).toEqual([
      { type: 'text', text: 'See ' }, { type: 'image', src: `/api/assets/${id}`, alt: 'the map' }, { type: 'text', text: ' here' },
    ]);
    expect(parseInline('![x](https://example.com/a.png)').some((p) => p.type === 'image')).toBe(false);
  });
  it('reads conditions as a tidy list', () => {
    expect(conditionsOf({ conditions: ['prone', ' prone ', '', 4, 'poisoned'] })).toEqual(['prone', 'poisoned']);
    expect(conditionsOf({ conditions: 'prone' })).toEqual([]);
  });
});
