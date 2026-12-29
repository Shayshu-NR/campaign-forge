import { describe, expect, it } from 'vitest';
import { abilitiesOf, ANIMATION_PRESETS, animationLength, parseSteps, timeline } from './animation.js';

describe('animations', () => {
  it('fill in a step from its type and keep what was given', () => {
    expect(parseSteps([{ type: 'projectile', color: '#FF0000', trail: true }, { type: 'burst', at: 'from', size: 3, duration: 1.5, together: true }])).toEqual([
      { type: 'projectile', color: '#ff0000', size: 0.5, duration: 0.6, at: 'to', trail: true, together: false },
      { type: 'burst', color: '#ff8a1f', size: 3, duration: 1.5, at: 'from', trail: false, together: true },
    ]);
  });

  it('refuse steps that cannot be drawn, saying which', () => {
    expect(() => parseSteps([])).toThrow(/at least one step/);
    expect(() => parseSteps('fireball')).toThrow(/at least one step/);
    expect(() => parseSteps([{ type: 'explosion' }])).toThrow(/Step 1: "type"/);
    expect(() => parseSteps([{ type: 'glow' }, { type: 'ring', color: 'url(x)' }])).toThrow(/Step 2: "color"/);
    expect(() => parseSteps([{ type: 'glow', duration: 600 }])).toThrow(/"duration" must be between/);
    expect(() => parseSteps([{ type: 'glow', size: '2' }])).toThrow(/"size"/);
    expect(() => parseSteps(Array(9).fill({ type: 'glow' }))).toThrow(/8 steps/);
  });

  it('run steps one after another unless they are marked together', () => {
    const steps = parseSteps([{ type: 'projectile', duration: 0.5 }, { type: 'burst', duration: 0.6 }, { type: 'ring', duration: 1, together: true }, { type: 'glow', duration: 0.2 }]);
    expect(timeline(steps).map((t) => [t.step.type, t.start, t.end])).toEqual([['projectile', 0, 0.5], ['burst', 0.5, 1.1], ['ring', 0.5, 1.5], ['glow', 1.5, 1.7]]);
    expect(animationLength(steps)).toBe(1.7);
    // The first step has nothing to be together with.
    expect(parseSteps([{ type: 'glow', together: true }])[0]!.together).toBe(false);
  });

  it('ship presets that are valid as they stand', () => {
    for (const preset of ANIMATION_PRESETS) expect(parseSteps(preset.steps), preset.name).toEqual(preset.steps);
    expect(ANIMATION_PRESETS.map((p) => p.name)).toContain('Fireball');
  });
});

describe('abilities', () => {
  it('are read from a sheet, skipping anything that is not one', () => {
    expect(abilitiesOf({ abilities: [{ name: ' Fireball ', target: 'cell', animation: 'Fireball', roll: '8d6' }, { name: '' }, 'Punch', null, { name: 'Second wind', target: 'sideways' }] })).toEqual([
      { name: 'Fireball', description: '', target: 'cell', animation: 'Fireball', roll: '8d6', effect: 'none', damageType: '', attack: '', save: '', saveDc: 10, saveHalf: true, magical: false, times: 1, uses: 0, recharge: 0, resource: '', cost: 1 },
      { name: 'Second wind', description: '', target: 'none', animation: '', roll: '', effect: 'none', damageType: '', attack: '', save: '', saveDc: 10, saveHalf: true, magical: false, times: 1, uses: 0, recharge: 0, resource: '', cost: 1 },
    ]);
    expect(abilitiesOf({ abilities: 'none' })).toEqual([]);
    expect(abilitiesOf(undefined)).toEqual([]);
  });
});
