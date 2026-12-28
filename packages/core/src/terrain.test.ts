import { describe, expect, it } from 'vitest';
import { areaCentre, areasAt, blockedCells, distanceToArea, fillText, parseArea, type Area } from './terrain.js';

const area = (over: Partial<Area> = {}): Area => parseArea({ name: 'Vault', cells: [[2, 2], [3, 2], '2,3', '3,3'], ...over }, null, 'a1', 10, 10);

describe('areas', () => {
  it('are tidied: cells inside the map, once each, with sensible defaults', () => {
    const a = parseArea({ name: ' Vault ', cells: [[2, 2], '2,2', [99, 1], [-1, 0], 'x', [3, 2]], actions: [{ on: 'enter', do: 'message', value: ' Hello ', once: true, done: true }, { on: 'leave', do: 'ambience', value: 'ignored' }] }, null, 'a1', 10, 10);
    expect(a).toEqual({
      id: 'a1', name: 'Vault', color: '#f3a712', cells: ['2,2', '3,2'], shown: false, clickable: false, reach: 0, trips: 'party',
      actions: [{ on: 'enter', do: 'message', value: 'Hello', once: true, done: true }, { on: 'leave', do: 'ambience', value: '', once: false, done: false }],
    });
  });

  it('keep what a change does not mention', () => {
    const before = area({ shown: true, reach: 2, actions: [{ on: 'click', do: 'reveal' }] as any });
    const after = parseArea({ name: 'Treasury' }, before, before.id, 10, 10);
    expect(after).toEqual({ ...before, name: 'Treasury' });
  });

  it('say what is wrong', () => {
    expect(() => parseArea({ name: '' }, null, 'a', 5, 5)).toThrow(/needs a name/);
    expect(() => parseArea({ name: 'A', color: 'red' }, null, 'a', 5, 5)).toThrow(/color/);
    expect(() => parseArea({ name: 'A', reach: 1.5 }, null, 'a', 5, 5)).toThrow(/reach/);
    expect(() => parseArea({ name: 'A', actions: [{ on: 'touch', do: 'message' }] }, null, 'a', 5, 5)).toThrow(/Action 1: "on"/);
    expect(() => parseArea({ name: 'A', actions: [{ on: 'enter', do: 'explode' }] }, null, 'a', 5, 5)).toThrow(/Action 1: "do"/);
    expect(() => parseArea({ name: 'A', actions: Array(13).fill({ on: 'enter', do: 'reveal' }) }, null, 'a', 5, 5)).toThrow(/12 actions/);
  });

  it('know where they are', () => {
    const vault = area();
    const hall = area({ name: 'Hall', cells: ['3,3', '4,3'] });
    expect(areasAt({ areas: [vault, { ...hall, id: 'a2' }] }, 3, 3).map((a) => a.name)).toEqual(['Vault', 'Hall']);
    expect(areasAt({ areas: [vault] }, 5, 5)).toEqual([]);
    expect(areaCentre(vault)).toEqual({ x: 3, y: 3 });
    expect(distanceToArea('square', vault, { x: 6, y: 2 })).toBe(3);
    expect(distanceToArea('square', vault, { x: 2, y: 3 })).toBe(0);
  });

  it('fill names into text', () => {
    expect(fillText('{token} steps into {area}. {token}!', { token: 'Nyx', area: 'the vault' })).toBe('Nyx steps into the vault. Nyx!');
    expect(fillText('{token} pulls it', { area: 'Lever' })).toBe('Someone pulls it');
  });
});

describe('tiles', () => {
  it('add to the walls what their rules say', () => {
    const map = { walls: ['0,0'], tiles: { '1,1': 'stone', '2,2': 'window', '3,3': 'water', '4,4': 'gone' } };
    const tiles = [
      { id: 'stone', blocksSight: true, blocksMove: true },
      { id: 'window', blocksSight: false, blocksMove: true },
      { id: 'water', blocksSight: false, blocksMove: false },
    ];
    expect(blockedCells(map, tiles, 'blocksSight').sort()).toEqual(['0,0', '1,1']);
    expect(blockedCells(map, tiles, 'blocksMove').sort()).toEqual(['0,0', '1,1', '2,2']);
    expect(blockedCells(map, [], 'blocksSight')).toEqual(['0,0']);
  });
});
