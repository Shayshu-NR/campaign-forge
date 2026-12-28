import { describe, expect, it } from 'vitest';
import { boardSize, cellAt, cellCenter, cellDistance, fieldOfView, lineOfSight, neighbours, partyVision } from './grid.js';
import type { Token } from './types.js';

const map = (walls: string[] = [], gridType: 'square' | 'hex' = 'square') => ({ gridType, cols: 12, rows: 12, walls, dark: false });
const tok = (x: number, y: number, over: Partial<Token> = {}): Token => ({
  id: `${x},${y}`, campaignId: 'c', mapId: 'm', entityId: null, label: 't', x, y, size: 1, color: '#000', hidden: false,
  imageUrl: null, sight: 0, light: 0, darkvision: 0, motion: { style: 'slide', speed: 6, sprites: {} }, ...over,
});

describe('hex geometry', () => {
  it('maps every cell centre back to its own cell', () => {
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) {
      const { px, py } = cellCenter('hex', x, y);
      expect(cellAt('hex', px, py)).toEqual({ x, y });
      expect(cellAt('hex', px + 0.2, py - 0.2)).toEqual({ x, y });
    }
  });

  it('has six neighbours, each one step away and one unit apart', () => {
    for (const c of [{ x: 4, y: 4 }, { x: 4, y: 5 }]) {
      const ns = neighbours('hex', c);
      expect(new Set(ns.map((n) => `${n.x},${n.y}`)).size).toBe(6);
      const a = cellCenter('hex', c.x, c.y);
      for (const n of ns) {
        expect(cellDistance('hex', c, n)).toBe(1);
        const b = cellCenter('hex', n.x, n.y);
        expect(Math.hypot(a.px - b.px, a.py - b.py)).toBeCloseTo(1, 5);
      }
    }
  });

  it('measures distance in steps', () => {
    expect(cellDistance('hex', { x: 0, y: 0 }, { x: 3, y: 0 })).toBe(3);
    expect(cellDistance('hex', { x: 0, y: 0 }, { x: 0, y: 2 })).toBe(2);
    expect(cellDistance('hex', { x: 0, y: 0 }, { x: 2, y: 4 })).toBe(4);
    expect(cellDistance('square', { x: 0, y: 0 }, { x: 3, y: 4 })).toBe(4);
    expect(boardSize('hex', 10, 1).width).toBe(10.5);
  });
});

describe('line of sight', () => {
  it('is blocked by walls between, but a wall itself can be seen', () => {
    const m = map(['5,0', '5,1', '5,2', '5,3']);
    expect(lineOfSight(m, { x: 2, y: 1 }, { x: 8, y: 1 })).toBe(false);
    expect(lineOfSight(m, { x: 2, y: 1 }, { x: 5, y: 1 })).toBe(true);
    expect(lineOfSight(m, { x: 2, y: 1 }, { x: 4, y: 3 })).toBe(true);
    expect(lineOfSight(m, { x: 2, y: 6 }, { x: 8, y: 6 })).toBe(true);
  });

  it('works on hex grids', () => {
    const m = map(['5,4'], 'hex');
    expect(lineOfSight(m, { x: 2, y: 4 }, { x: 8, y: 4 })).toBe(false);
    expect(lineOfSight(m, { x: 2, y: 6 }, { x: 8, y: 6 })).toBe(true);
  });

  it('limits field of view by radius and walls', () => {
    const open = fieldOfView(map(), { x: 6, y: 6 }, 2);
    expect(open.size).toBe(25);
    const walled = fieldOfView(map(['7,5', '7,6', '7,7']), { x: 6, y: 6 }, 2);
    expect(walled.has('7,6')).toBe(true);
    expect(walled.has('8,6')).toBe(false);
    expect(fieldOfView(map([], 'hex'), { x: 6, y: 6 }, 1).size).toBe(7);
  });
});

describe('party vision', () => {
  it('unions what each party token sees', () => {
    const seen = partyVision(map(), [tok(1, 1, { sight: 1 }), tok(9, 9, { sight: 1 })], []);
    expect(seen.size).toBe(18);
  });

  it('needs light or darkvision on a dark map', () => {
    const dark = { ...map(), dark: true };
    expect([...partyVision(dark, [tok(2, 2)], [])]).toEqual(['2,2']); // only where it stands
    expect(partyVision(dark, [tok(2, 2, { darkvision: 1 })], []).size).toBe(9);
    // A torch elsewhere lights its surroundings, and the viewer sees them from afar.
    const withTorch = partyVision(dark, [tok(2, 2)], [tok(8, 8, { light: 1 })]);
    expect(withTorch.has('8,8')).toBe(true);
    expect(withTorch.has('3,3')).toBe(false);
    expect(withTorch.size).toBe(10);
  });
});
