import { cellKey, type GridMap, type Token } from './types.js';

/**
 * Grid geometry shared by the server (vision, movement rules, scripts) and the client (drawing).
 * Positions are in "board units": one unit is the width of a cell. Square cells are 1 x 1. Hex
 * cells are pointy-top in odd-row offset coordinates, so odd rows sit half a cell to the right.
 */
export type GridType = 'square' | 'hex';
export interface Cell { x: number; y: number }
export interface Point { px: number; py: number }

/** Distance from a hex centre to its corners, chosen so neighbouring centres are 1 unit apart. */
const HEX = 1 / Math.sqrt(3);
/** Sight with no stated range still stops somewhere, to bound the work per move. */
export const MAX_SIGHT = 40;

export function boardSize(type: GridType, cols: number, rows: number): { width: number; height: number } {
  return type === 'hex' ? { width: cols + 0.5, height: 2 * HEX + (rows - 1) * 1.5 * HEX } : { width: cols, height: rows };
}

export function cellCenter(type: GridType, x: number, y: number): Point {
  return type === 'hex' ? { px: x + 0.5 + 0.5 * (y & 1), py: HEX + y * 1.5 * HEX } : { px: x + 0.5, py: y + 0.5 };
}

export function cellAt(type: GridType, px: number, py: number): Cell {
  if (type === 'square') return { x: Math.floor(px), y: Math.floor(py) };
  // Fractional axial coordinates, rounded in cube space, then converted to offset coordinates.
  const fq = px - 0.5 - (py - HEX) * HEX;
  const fr = ((py - HEX) * 2) / 3 / HEX;
  let q = Math.round(fq);
  let r = Math.round(fr);
  const s = Math.round(-fq - fr);
  const dq = Math.abs(q - fq);
  const dr = Math.abs(r - fr);
  const ds = Math.abs(s + fq + fr);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return { x: q + (r - (r & 1)) / 2 + 0, y: r + 0 }; // + 0 turns -0 into 0
}

/** Steps between two cells: diagonals count as one on squares, as in most tabletop rules. */
export function cellDistance(type: GridType, a: Cell, b: Cell): number {
  if (type === 'square') return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const aq = a.x - (a.y - (a.y & 1)) / 2;
  const bq = b.x - (b.y - (b.y & 1)) / 2;
  const dq = aq - bq;
  const dr = a.y - b.y;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
}

export function neighbours(type: GridType, c: Cell): Cell[] {
  if (type === 'square') {
    const out: Cell[] = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) out.push({ x: c.x + dx, y: c.y + dy });
    return out;
  }
  const shift = c.y & 1;
  return [
    { x: c.x - 1, y: c.y }, { x: c.x + 1, y: c.y },
    { x: c.x - 1 + shift, y: c.y - 1 }, { x: c.x + shift, y: c.y - 1 },
    { x: c.x - 1 + shift, y: c.y + 1 }, { x: c.x + shift, y: c.y + 1 },
  ];
}

/** SVG path for one cell's outline. */
export function cellPath(type: GridType, x: number, y: number): string {
  if (type === 'square') return `M${x} ${y}h1v1h-1z`;
  const { px, py } = cellCenter('hex', x, y);
  let d = '';
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    d += `${i ? 'L' : 'M'}${(px + HEX * Math.cos(a)).toFixed(3)} ${(py + HEX * Math.sin(a)).toFixed(3)}`;
  }
  return `${d}z`;
}

type MapShape = Pick<GridMap, 'gridType' | 'cols' | 'rows' | 'walls'>;

/**
 * True when nothing blocks the straight line between two cell centres. The line is sampled a
 * quarter of a cell at a time. A wall is itself visible: only walls strictly between block.
 */
export function lineOfSight(map: MapShape, from: Cell, to: Cell, walls: Set<string> = new Set(map.walls)): boolean {
  const a = cellCenter(map.gridType, from.x, from.y);
  const b = cellCenter(map.gridType, to.x, to.y);
  const steps = Math.ceil(Math.hypot(b.px - a.px, b.py - a.py) * 4);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const c = cellAt(map.gridType, a.px + (b.px - a.px) * t, a.py + (b.py - a.py) * t);
    if ((c.x === to.x && c.y === to.y) || (c.x === from.x && c.y === from.y)) continue;
    if (walls.has(cellKey(c.x, c.y))) return false;
  }
  return true;
}

/** Every cell within `radius` steps that has line of sight from `origin`, as "x,y" keys. */
export function fieldOfView(map: MapShape, origin: Cell, radius: number, walls: Set<string> = new Set(map.walls)): Set<string> {
  const r = Math.min(Math.max(0, Math.floor(radius)), MAX_SIGHT);
  const seen = new Set<string>([cellKey(origin.x, origin.y)]);
  for (let y = Math.max(0, origin.y - r); y <= Math.min(map.rows - 1, origin.y + r); y++)
    for (let x = Math.max(0, origin.x - r - 1); x <= Math.min(map.cols - 1, origin.x + r + 1); x++) {
      const c = { x, y };
      if (cellDistance(map.gridType, origin, c) <= r && lineOfSight(map, origin, c, walls)) seen.add(cellKey(x, y));
    }
  return seen;
}

/**
 * The cells the party can see right now. `viewers` are the party's tokens. On a dark map a cell
 * must also be lit by some light source that reaches it, or be within the viewer's darkvision.
 */
export function partyVision(map: MapShape & Pick<GridMap, 'dark'>, viewers: Token[], lights: Token[]): Set<string> {
  const walls = new Set(map.walls);
  const visible = new Set<string>();
  let lit: Set<string> | null = null;
  if (map.dark) {
    lit = new Set();
    for (const l of lights) if (l.light > 0) for (const k of fieldOfView(map, l, l.light, walls)) lit.add(k);
  }
  for (const v of viewers) {
    const origin = { x: v.x, y: v.y };
    for (const k of fieldOfView(map, origin, v.sight > 0 ? v.sight : MAX_SIGHT, walls)) {
      if (lit && !lit.has(k)) {
        const [x, y] = k.split(',').map(Number) as [number, number];
        if (cellDistance(map.gridType, origin, { x, y }) > v.darkvision) continue;
      }
      visible.add(k);
    }
  }
  return visible;
}

/** The shapes an effect can cover: everything within a distance, a cone, a line one cell wide, or a square. */
export type TemplateShape = 'burst' | 'cone' | 'line' | 'cube';

/**
 * The cells an effect covers when it starts at `from` and reaches as far as `to`. A cell is
 * covered when its centre is inside the shape. A burst uses the grid's own way of counting
 * distance, so it agrees with the ruler; a cone is as wide at any point as it is long to there.
 */
export function templateCells(type: GridType, shape: TemplateShape, from: Cell, to: Cell, cols: number, rows: number): Cell[] {
  const reach = cellDistance(type, from, to);
  const a = cellCenter(type, from.x, from.y), b = cellCenter(type, to.x, to.y);
  const length = Math.hypot(b.px - a.px, b.py - a.py);
  if (!reach || !length) return shape === 'burst' ? [from] : [];
  const ux = (b.px - a.px) / length, uy = (b.py - a.py) / length;
  const out: Cell[] = [];
  // A cube lies on the side of the origin the pointer is on, the origin at the middle of its near face.
  const flat = Math.abs(ux) >= Math.abs(uy);
  for (let y = Math.max(0, from.y - reach - 1); y <= Math.min(rows - 1, from.y + reach + 1); y++) {
    for (let x = Math.max(0, from.x - reach - 1); x <= Math.min(cols - 1, from.x + reach + 1); x++) {
      const c = cellCenter(type, x, y);
      const dx = c.px - a.px, dy = c.py - a.py;
      const along = dx * ux + dy * uy, across = Math.abs(dx * uy - dy * ux);
      let inside: boolean;
      if (shape === 'burst') inside = cellDistance(type, from, { x, y }) <= reach;
      else if (shape === 'cone') inside = along > 0.01 && along <= length + 0.01 && across <= along / 2 + 0.01;
      else if (shape === 'line') inside = along > 0.01 && along <= length + 0.01 && across < 0.5;
      else {
        const forward = flat ? dx * Math.sign(ux) : dy * Math.sign(uy), side = Math.abs(flat ? dy : dx);
        inside = forward > 0.01 && forward <= reach + 0.01 && side < reach / 2 + (reach % 2 ? 0.01 : 0.51);
      }
      if (inside) out.push({ x, y });
    }
  }
  return out;
}
