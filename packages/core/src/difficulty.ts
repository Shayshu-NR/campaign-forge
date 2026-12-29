/**
 * How hard a fight is likely to be, by the two sets of D&D 5e guidelines. The app assumes no rule
 * system, so this only speaks when the monsters' sheets carry a challenge rating or experience
 * value and the characters carry a level, as sheets from the 5e packs do.
 */

/** Experience a monster is worth, by challenge rating. */
const XP_BY_CR: Record<string, number> = {
  0: 10, 0.125: 25, 0.25: 50, 0.5: 100, 1: 200, 2: 450, 3: 700, 4: 1100, 5: 1800, 6: 2300, 7: 2900, 8: 3900, 9: 5000, 10: 5900,
  11: 7200, 12: 8400, 13: 10000, 14: 11500, 15: 13000, 16: 15000, 17: 18000, 18: 20000, 19: 22000, 20: 25000,
  21: 33000, 22: 41000, 23: 50000, 24: 62000, 25: 75000, 26: 90000, 27: 105000, 28: 120000, 29: 135000, 30: 155000,
};
/** 2014 rules: experience per character at which a fight is easy, medium, hard or deadly, for levels 1 to 20. */
const T2014: [number, number, number, number][] = [
  [25, 50, 75, 100], [50, 100, 150, 200], [75, 150, 225, 400], [125, 250, 375, 500], [250, 500, 750, 1100],
  [300, 600, 900, 1400], [350, 750, 1100, 1700], [450, 900, 1400, 2100], [550, 1100, 1600, 2400], [600, 1200, 1900, 2800],
  [800, 1600, 2400, 3600], [1000, 2000, 3000, 4500], [1100, 2200, 3400, 5100], [1250, 2500, 3800, 5700], [1400, 2800, 4300, 6400],
  [1600, 3200, 4800, 7200], [2000, 3900, 5900, 8800], [2100, 4200, 6300, 9500], [2400, 4900, 7300, 10900], [2800, 5700, 8500, 12700],
];
/** 2024 rules: the experience budget per character for a low, moderate or high difficulty fight. */
const T2024: [number, number, number][] = [
  [50, 75, 100], [100, 150, 200], [150, 225, 400], [250, 375, 500], [500, 750, 1100],
  [600, 1000, 1400], [750, 1300, 1700], [1000, 1700, 2100], [1300, 2000, 2600], [1600, 2300, 3100],
  [1900, 2900, 4100], [2200, 3700, 4700], [2600, 4200, 5400], [2900, 4900, 6200], [3300, 5400, 7800],
  [3800, 6100, 9800], [4500, 7200, 11700], [5000, 8700, 14200], [5500, 10700, 17200], [6400, 13200, 22000],
];
const MULTIPLIERS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** What a monster's sheet says it is worth: its `xp`, or failing that its `cr` ("1/4" and 0.25 both work). Null if neither. */
export function monsterXp(data: Record<string, unknown> | undefined): number | null {
  if (typeof data?.xp === 'number' && data.xp >= 0) return data.xp;
  const raw = data?.cr ?? data?.challenge_rating;
  const cr = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+\s*\/\s*\d+$/.test(raw.trim()) ? Number(raw.split('/')[0]) / Number(raw.split('/')[1]) : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(cr) && String(cr) in XP_BY_CR ? XP_BY_CR[String(cr)]! : null;
}

export interface Difficulty {
  /** The monsters' experience, added up. */
  xp: number;
  /** 2014 rules: that total scaled for how many monsters there are and how small or large the party is. */
  adjusted: number;
  rating2014: 'Trivial' | 'Easy' | 'Medium' | 'Hard' | 'Deadly';
  rating2024: 'Trivial' | 'Low' | 'Moderate' | 'High' | 'Beyond high';
  /** The party's thresholds, for showing the working. */
  thresholds2014: { easy: number; medium: number; hard: number; deadly: number };
  budget2024: { low: number; moderate: number; high: number };
}

/** Rates a fight. `monsters` is one entry per kind; `levels` is one level per character. Null without both. */
export function encounterDifficulty(monsters: { xp: number; count: number }[], levels: number[]): Difficulty | null {
  const party = levels.filter((l) => l >= 1).map((l) => Math.min(20, Math.floor(l)));
  const count = monsters.reduce((n, m) => n + m.count, 0);
  if (!party.length || !count) return null;
  const xp = monsters.reduce((n, m) => n + m.xp * m.count, 0);
  const sum = (i: number, table: number[][]) => party.reduce((n, l) => n + table[l - 1]![i]!, 0);
  const t = { easy: sum(0, T2014), medium: sum(1, T2014), hard: sum(2, T2014), deadly: sum(3, T2014) };
  // One monster counts as it is; a crowd counts for more than its sum. Small parties shift a step up, large ones a step down.
  const step = count === 1 ? 1 : count === 2 ? 2 : count <= 6 ? 3 : count <= 10 ? 4 : count <= 14 ? 5 : 6;
  const adjusted = Math.round(xp * MULTIPLIERS[Math.max(0, Math.min(7, step + (party.length < 3 ? 1 : party.length > 5 ? -1 : 0)))]!);
  const b = { low: sum(0, T2024), moderate: sum(1, T2024), high: sum(2, T2024) };
  return {
    xp, adjusted, thresholds2014: t, budget2024: b,
    rating2014: adjusted >= t.deadly ? 'Deadly' : adjusted >= t.hard ? 'Hard' : adjusted >= t.medium ? 'Medium' : adjusted >= t.easy ? 'Easy' : 'Trivial',
    // The 2024 budgets are ceilings: a fight is "moderate" when it spends more than the low budget, up to the moderate one.
    rating2024: xp > b.high ? 'Beyond high' : xp > b.moderate ? 'High' : xp > b.low ? 'Moderate' : xp > b.low / 2 ? 'Low' : 'Trivial',
  };
}
