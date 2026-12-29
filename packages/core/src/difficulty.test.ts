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
