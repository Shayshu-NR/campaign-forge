import { describe, expect, it } from 'vitest';
import { readUvtt } from './uvtt.js';

describe('Universal VTT maps', () => {
  it('turns wall lines into blocked cells around the floor', () => {
    // An 8 by 6 picture with one room from (2,1) to (6,5), lit from inside, and a pillar line through cell (4,3).
    const map = readUvtt({
      format: 0.3,
      resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 8, y: 6 }, pixels_per_grid: 70 },
      line_of_sight: [
        [{ x: 2, y: 1 }, { x: 6, y: 1 }, { x: 6, y: 5 }, { x: 2, y: 5 }, { x: 2, y: 1 }],
        [{ x: 4.3, y: 3.3 }, { x: 4.7, y: 3.7 }],
      ],
      lights: [{ position: { x: 3.5, y: 2.5 }, range: 4 }],
      image: 'iVBORw0KGgo' + 'A'.repeat(200),
    });
    expect(map).toMatchObject({ cols: 8, rows: 6, doors: 0, lights: 1, thin: 0, image: { mime: 'image/png' } });
    const walls = new Set(map.walls);
    expect(walls.has('4,3')).toBe(true);                       // the pillar
    for (const k of ['2,2', '3,3', '5,4', '2,3']) expect(walls.has(k)).toBe(false); // floor
    for (const k of ['3,0', '6,2', '4,5', '1,1', '1,4']) expect(walls.has(k)).toBe(true); // just outside each wall
    expect(walls.has('0,0')).toBe(false);                      // far from the room: left alone
  });

  it('counts thin walls it cannot show, and refuses what is not a map', () => {
    // Two rooms side by side with a wall between them and a door in it: both are floor.
    const map = readUvtt({
      resolution: { map_size: { x: 6, y: 4 } },
      line_of_sight: [[{ x: 1, y: 1 }, { x: 5, y: 1 }, { x: 5, y: 3 }, { x: 1, y: 3 }, { x: 1, y: 1 }], [{ x: 3, y: 1 }, { x: 3, y: 1.9 }]],
      portals: [{ position: { x: 3, y: 2.5 } }],
    });
    expect(map.thin).toBe(1);
    expect(map.image).toBeNull();
    expect(() => readUvtt({ hello: 1 })).toThrow(/not a Universal VTT map/);
    expect(() => readUvtt({ resolution: { map_size: { x: 500, y: 10 } } })).toThrow(/200 by 200/);
  });
});
