import { describe, expect, it } from 'vitest';
import { encounterDifficulty, monsterXp } from './difficulty.js';

describe('encounter difficulty', () => {
  it('reads what a monster is worth from its sheet', () => {
    expect(monsterXp({ xp: 450 })).toBe(450);
    expect(monsterXp({ cr: '1/4' })).toBe(50);
    expect(monsterXp({ cr: 0.5 })).toBe(100);
    expect(monsterXp({ cr: '5' })).toBe(1800);
    expect(monsterXp({ hp: 9 })).toBeNull();
  });

  it('rates a fight by both sets of guidelines', () => {
    // Four level 3 characters: 2014 thresholds 300 / 600 / 900 / 1600; 2024 budgets 600 / 900 / 1600.
    const four = [3, 3, 3, 3];
    const goblins = encounterDifficulty([{ xp: 50, count: 6 }], four)!;
    expect(goblins).toMatchObject({ xp: 300, adjusted: 600, rating2014: 'Medium', rating2024: 'Trivial', thresholds2014: { easy: 300, medium: 600, hard: 900, deadly: 1600 }, budget2024: { low: 600, moderate: 900, high: 1600 } });
    expect(encounterDifficulty([{ xp: 700, count: 1 }], four)).toMatchObject({ adjusted: 700, rating2014: 'Medium', rating2024: 'Moderate' });
    expect(encounterDifficulty([{ xp: 1800, count: 1 }], four)).toMatchObject({ rating2014: 'Deadly', rating2024: 'Beyond high' });
    // A pair fights above its numbers, and a crowd of six below.
    expect(encounterDifficulty([{ xp: 700, count: 1 }], [3, 3])!.adjusted).toBe(1050);
    expect(encounterDifficulty([{ xp: 700, count: 1 }], [3, 3, 3, 3, 3, 3])!.adjusted).toBe(350);
    expect(encounterDifficulty([], four)).toBeNull();
    expect(encounterDifficulty([{ xp: 50, count: 1 }], [])).toBeNull();
  });
});

import { templateCells } from './grid.js';

describe('effect templates', () => {
  const keys = (cells: { x: number; y: number }[]) => cells.map((c) => `${c.x},${c.y}`).sort();
  it('covers the cells whose centres are inside the shape', () => {
    // A burst of 1 on a square grid is the 3 by 3 block, as the ruler would measure it.
    expect(templateCells('square', 'burst', { x: 5, y: 5 }, { x: 6, y: 5 }, 20, 20)).toHaveLength(9);
    expect(templateCells('hex', 'burst', { x: 5, y: 5 }, { x: 6, y: 5 }, 20, 20)).toHaveLength(7);
    // A line three cells east.
    expect(keys(templateCells('square', 'line', { x: 2, y: 2 }, { x: 5, y: 2 }, 20, 20))).toEqual(['3,2', '4,2', '5,2']);
    // A cone three cells east: 1, then 1, then 3 wide (as wide as it is long).
    expect(keys(templateCells('square', 'cone', { x: 2, y: 5 }, { x: 5, y: 5 }, 20, 20))).toEqual(['3,5', '4,4', '4,5', '4,6', '5,4', '5,5', '5,6']);
    // A cube of 3 to the south.
    expect(keys(templateCells('square', 'cube', { x: 5, y: 5 }, { x: 5, y: 8 }, 20, 20))).toEqual(['4,6', '4,7', '4,8', '5,6', '5,7', '5,8', '6,6', '6,7', '6,8']);
    // Nothing spills off the map, and a shape with no length covers nothing.
    expect(templateCells('square', 'burst', { x: 0, y: 0 }, { x: 2, y: 0 }, 2, 2)).toHaveLength(4);
    expect(templateCells('square', 'cone', { x: 3, y: 3 }, { x: 3, y: 3 }, 9, 9)).toEqual([]);
  });
});
