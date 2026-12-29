import { describe, expect, it } from 'vitest';
import { applyPlan, coinLine, DEFAULT_PROGRESSION, levelAllowed, levelForXp, parseProgression, parsePath, planLevel, questOf, questProgress, resourcesOf, restResources, spendResource, splitCoins, type Library } from './progress.js';

const fighter = parsePath({ group: 'Class', levels: [
  { level: 1, grants: [
    { type: 'field', fields: 'hp_max, hp', value: '10 + @con_mod', label: 'Hit points' },
    { type: 'resource', name: 'Second Wind', max: 1, per: 'short' },
    { type: 'ability', ability: { name: 'Second Wind', roll: '1d10 + @level', effect: 'heal', resource: 'Second Wind' } },
    { type: 'choice', name: 'Fighting style', pick: 1, options: [
      { name: 'Defence', grants: [{ type: 'field', fields: 'ac', value: 1 }] },
      { name: 'Duelling', grants: [{ type: 'feature', name: 'Duelling', text: '+2 damage with one weapon' }] } ] },
  ] },
  { level: 2, grants: [{ type: 'field', fields: 'hp_max, hp', value: '1d10 + @con_mod', label: 'Hit points' }, { type: 'feature', name: 'Action Surge', text: 'Act again.' }] },
  { level: 3, grants: [{ type: 'field', fields: 'hp_max, hp', value: '1d10 + @con_mod' }, { type: 'choice', name: 'Archetype', pick: 1, options: [{ name: 'Champion', grants: [{ type: 'path', name: 'Champion' }] }] }] },
  { level: 4, grants: [{ type: 'choice', name: 'Scores', pick: 2, repeat: true, options: [{ name: 'Strength', grants: [{ type: 'field', fields: 'str', value: 1 }] }, { name: 'Dexterity', grants: [{ type: 'field', fields: 'dex', value: 1 }] }] }] },
] });
const champion = parsePath({ group: 'Subclass', counts: false, follows: 'Fighter', levels: [{ level: 3, grants: [{ type: 'feature', name: 'Improved Critical', text: '19-20' }] }, { level: 4, grants: [{ type: 'text', field: 'proficiencies', value: 'Heavy armour' }] }] });
const elf = parsePath({ group: 'Species', counts: false, levels: [{ level: 1, grants: [{ type: 'field', fields: 'dex', value: 2 }, { type: 'text', field: 'languages', value: 'Common, Elvish' }] }] });
const library: Library = { Fighter: fighter, Champion: champion, Elf: elf };

describe('levelling', () => {
  it('asks for the choices a level offers and applies what was picked', () => {
    const open = planLevel({}, 'fighter', library);
    expect(open.level).toBe(1);
    expect(open.choices.map((c) => c.name)).toEqual(['Fighting style']);
    expect(open.open).toHaveLength(1);
    expect(() => applyPlan({}, open, library)).toThrow(/Fighting style/);
    const plan = planLevel({ con_mod: 2, ac: 16 }, 'Fighter', library, { [open.choices[0]!.id]: ['Defence'] });
    const { data, gained } = applyPlan({ con_mod: 2, ac: 16 }, plan, library);
    expect(data).toMatchObject({ hp_max: 12, hp: 12, ac: 17, level: 1, paths: [{ name: 'Fighter', level: 1 }] });
    expect(resourcesOf(data)).toEqual([{ name: 'Second Wind', max: 1, spent: 0, per: 'short' }]);
    expect((data.abilities as any[])[0].name).toBe('Second Wind');
    expect(gained).toContain('Hit points: +12');
  });

  it('rolls, averages or takes the most for dice, and counts only paths that count', () => {
    let data: any = applyPlan({}, planLevel({}, 'Elf', library), library).data;
    expect(data).toMatchObject({ dex: 2, languages: 'Common, Elvish' });
    expect(data.level).toBeUndefined();
    const one = planLevel(data, 'Fighter', library);
    data = applyPlan(data, planLevel(data, 'Fighter', library, { [one.choices[0]!.id]: ['Duelling'] }), library).data;
    expect(applyPlan(data, planLevel(data, 'Fighter', library), library, 'average').data.hp_max).toBe(16);
    expect(applyPlan(data, planLevel(data, 'Fighter', library), library, 'max').data.hp_max).toBe(20);
    expect(applyPlan(data, planLevel(data, 'Fighter', library), library, 'roll', () => 0).data.hp_max).toBe(11);
    expect(applyPlan(data, planLevel(data, 'Fighter', library), library).data.level).toBe(2);
  });

  it('starts a path partway and keeps it in step afterwards', () => {
    let data: any = { paths: [{ name: 'Fighter', level: 2 }] };
    const three = planLevel(data, 'Fighter', library);
    const picked = planLevel(data, 'Fighter', library, { [three.choices[0]!.id]: ['Champion'] });
    expect(picked.grants.some((g) => g.from === 'Champion' && g.grant.type === 'feature')).toBe(true);
    data = applyPlan(data, picked, library).data;
    expect(data.paths).toEqual([{ name: 'Fighter', level: 3 }, { name: 'Champion', level: 3 }]);
    expect(data.level).toBe(3);
    const four = planLevel(data, 'Fighter', library);
    expect(four.grants.some((g) => g.from === 'Champion')).toBe(true);
    const scores = four.choices.find((c) => c.name === 'Scores')!;
    expect(four.open).toEqual([scores.id]);
    data = applyPlan(data, planLevel(data, 'Fighter', library, { [scores.id]: ['Strength', 'Strength'] }), library).data;
    expect(data).toMatchObject({ str: 2, proficiencies: 'Heavy armour', level: 4 });
    expect(() => planLevel(data, 'Fighter', library)).toThrow(/no further/);
  });

  it('refuses paths that cannot work', () => {
    expect(() => parsePath({ levels: [{ level: 1, grants: [{ type: 'field', fields: 'hp', value: '1d' }] }] })).toThrow(/cannot be worked out/);
    expect(() => parsePath({ levels: [{ level: 1, grants: [{ type: 'spell' }] }] })).toThrow(/not something a path can give/);
    expect(() => parsePath({ levels: [{ level: 2 }, { level: 2 }] })).toThrow(/twice/);
  });
});

describe('campaign rules for levels', () => {
  it('reads levels off experience or the party level', () => {
    expect(levelForXp(DEFAULT_PROGRESSION, 899)).toBe(2);
    expect(levelForXp(DEFAULT_PROGRESSION, 900)).toBe(3);
    expect(levelAllowed({ ...DEFAULT_PROGRESSION, mode: 'xp' }, { xp: 6500 })).toBe(5);
    expect(levelAllowed({ ...DEFAULT_PROGRESSION, partyLevel: 4 }, { xp: 0 })).toBe(4);
    expect(parseProgression({ thresholds: '0, 10 20', coins: 'credits' }).thresholds).toEqual([0, 10, 20]);
    expect(() => parseProgression({ thresholds: [0, 10, 5] })).toThrow(/at least as much/);
    expect(() => parseProgression({ coins: 'gold pieces' })).toThrow(/coin/);
  });
});

describe('pools', () => {
  it('are spent and come back with the right rest', () => {
    const pools = resourcesOf({ resources: [{ name: 'Slots', max: 2, spent: 0 }, { name: 'Ki', max: 3, spent: 3, per: 'short' }, { name: 'Luck', max: 1, spent: 1, per: 'never' }] });
    const spent = spendResource(pools, 'slots', 2)!;
    expect(spent[0]!.spent).toBe(2);
    expect(spendResource(spent, 'Slots')).toBeNull();
    expect(spendResource(pools, 'Rage')).toBeNull();
    expect(restResources(spent, 'short').map((r) => r.spent)).toEqual([2, 0, 1]);
    expect(restResources(spent, 'long').map((r) => r.spent)).toEqual([0, 0, 1]);
  });
});

describe('quests and coins', () => {
  it('reads a quest and how far along it is', () => {
    const q = questOf({ status: 'open', objectives: [{ text: 'Find the key', done: true }, { text: 'Open the vault' }, { text: 'Spare the guard', optional: true }, { text: '' }], xp: 300, coins: { gp: 50, 'bad key': 1 } });
    expect(q.objectives).toHaveLength(3);
    expect(questProgress(q)).toEqual({ done: 1, of: 2 });
    expect(q.coins).toEqual({ gp: 50 });
    expect(questOf({ status: 'nonsense' }).status).toBe('open');
  });
  it('shares coins and keeps the remainder', () => {
    expect(splitCoins({ gp: 10, sp: 2 }, 4)).toEqual({ each: { gp: 2 }, left: { gp: 2, sp: 2 } });
    expect(coinLine({ sp: 5, gp: 12, cp: 0, gems: 1 }, ['gp', 'sp', 'cp'])).toBe('12 gp, 5 sp, 1 gems');
  });
});
