/**
 * What a map is built from, beyond its grid.
 *
 * A tile is a kind of cell the game master paints onto maps: stone wall, water, a door. It has a
 * look (a colour, optionally a picture) and rules (does it stop sight, does it stop movement).
 *
 * An area is a named set of cells on one map that does something: when a token walks in or out,
 * or when someone clicks it. What it does is a list of actions, and every trigger also raises an
 * event that scripts can listen for.
 */
import { cellKey, type GridMap } from './types.js';
import { cellDistance, type GridType } from './grid.js';

export interface Tile {
  id: string;
  campaignId: string;
  name: string;
  color: string;
  /** A picture drawn in each cell in place of the colour, or null. */
  imageUrl: string | null;
  assetId: string | null;
  /** Stops line of sight, like a wall. */
  blocksSight: boolean;
  /** Stops players' tokens from being moved onto it. Game masters can still put tokens anywhere. */
  blocksMove: boolean;
}

export const STARTER_TILES: Pick<Tile, 'name' | 'color' | 'blocksSight' | 'blocksMove'>[] = [
  { name: 'Stone wall', color: '#6b6f76', blocksSight: true, blocksMove: true },
  { name: 'Wooden door', color: '#8a5a2b', blocksSight: true, blocksMove: true },
  { name: 'Open door', color: '#c9a36a', blocksSight: false, blocksMove: false },
  { name: 'Window', color: '#9fd3e6', blocksSight: false, blocksMove: true },
  { name: 'Water', color: '#2f6f9f', blocksSight: false, blocksMove: false },
  { name: 'Lava', color: '#d9480f', blocksSight: false, blocksMove: false },
  { name: 'Pit', color: '#1c1c22', blocksSight: false, blocksMove: true },
  { name: 'Rubble', color: '#8d8377', blocksSight: false, blocksMove: false },
];

export const TRIGGERS = { enter: 'A token walks in', leave: 'A token walks out', click: 'Someone clicks it' } as const;
export type Trigger = keyof typeof TRIGGERS;

/** What an area can do by itself. `value` is what the hint asks for; '' when there is none. */
export const ACTIONS = {
  message: { label: 'Write in the log', value: 'The text. {token} and {area} are filled in.' },
  whisper: { label: 'Tell the game master', value: 'The text. {token} and {area} are filled in.' },
  music: { label: 'Play music', value: 'The name of a music track' },
  ambience: { label: "Go back to the map's ambience", value: '' },
  sound: { label: 'Play a sound effect', value: 'The name of a sound effect' },
  animation: { label: 'Play an animation', value: 'The name of an animation' },
  reveal: { label: 'Lift the fog from this area', value: '' },
  tile: { label: "Change this area's tiles", value: 'The name of a tile, or empty to clear them' },
  page: { label: 'Link its name to a page', value: 'The name of a sheet. Clicking the area\'s name on the map opens it.' },
  travel: { label: 'Take the token to another map (stairs, a ladder, a portal)', value: 'The name of the map, then optionally "at 4, 7" for the cell to arrive on' },
  command: { label: 'Run a script command', value: 'The command and its arguments, without the "!"' },
} as const;
export type ActionKind = keyof typeof ACTIONS;

export interface AreaAction {
  on: Trigger;
  do: ActionKind;
  value: string;
  /** Happens the first time only, until the game master resets the area. */
  once: boolean;
  /** Set by the server when a once-only action has happened. */
  done: boolean;
}

export interface Area {
  id: string;
  name: string;
  color: string;
  /** Cells as "x,y" keys. */
  cells: string[];
  /** Players see its outline and name on the map. Otherwise it is the game master's secret. */
  shown: boolean;
  /** People can click it. Players can only click an area that is shown. */
  clickable: boolean;
  /** How close one of a player's tokens must be to click it, in cells. 0 means from anywhere. */
  reach: number;
  /** Whose tokens set off its enter and leave actions: the party's, or any token. */
  trips: 'party' | 'anyone';
  actions: AreaAction[];
}

export const MAX_AREAS = 60;
export const MAX_ACTIONS = 12;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Checks and tidies an area. Throws with a message for the person who made it. */
export function parseArea(input: unknown, before: Area | null, id: string, cols: number, rows: number): Area {
  const a = (input ?? {}) as Record<string, unknown>;
  const pick = <K extends keyof Area>(key: K, fallback: Area[K]): unknown => (a[key] !== undefined ? a[key] : before ? before[key] : fallback);
  const name = pick('name', '');
  if (typeof name !== 'string' || !name.trim() || name.length > 60) throw new Error('An area needs a name of at most 60 characters');
  const color = pick('color', '#f3a712');
  if (typeof color !== 'string' || !HEX_COLOR.test(color)) throw new Error('"color" must be written like #f3a712');
  const cellsIn = pick('cells', []);
  if (!Array.isArray(cellsIn) || cellsIn.length > 40_000) throw new Error('"cells" must be a list of cells');
  const cells = new Set<string>();
  for (const c of cellsIn) {
    const [x, y] = typeof c === 'string' ? c.split(',').map(Number) : (c as number[]);
    if (Number.isInteger(x) && Number.isInteger(y) && x! >= 0 && y! >= 0 && x! < cols && y! < rows) cells.add(cellKey(x!, y!));
  }
  const reach = pick('reach', 0);
  if (typeof reach !== 'number' || !Number.isInteger(reach) || reach < 0 || reach > 200) throw new Error('"reach" must be a whole number of cells from 0 to 200');
  const actionsIn = pick('actions', []);
  if (!Array.isArray(actionsIn) || actionsIn.length > MAX_ACTIONS) throw new Error(`An area can have ${MAX_ACTIONS} actions`);
  const actions = actionsIn.map((raw, i): AreaAction => {
    const x = (raw ?? {}) as Record<string, unknown>;
    if (typeof x.on !== 'string' || !(x.on in TRIGGERS)) throw new Error(`Action ${i + 1}: "on" must be one of ${Object.keys(TRIGGERS).join(', ')}`);
    if (typeof x.do !== 'string' || !(x.do in ACTIONS)) throw new Error(`Action ${i + 1}: "do" must be one of ${Object.keys(ACTIONS).join(', ')}`);
    const value = x.value ?? '';
    if (typeof value !== 'string' || value.length > 500) throw new Error(`Action ${i + 1}: "value" must be text of at most 500 characters`);
    return { on: x.on as Trigger, do: x.do as ActionKind, value: ACTIONS[x.do as ActionKind].value ? value.trim() : '', once: !!x.once, done: !!x.once && !!x.done };
  });
  return {
    id, name: name.trim(), color: color.toLowerCase(), cells: [...cells], reach, actions,
    shown: !!pick('shown', false), clickable: !!pick('clickable', false),
    trips: pick('trips', 'party') === 'anyone' ? 'anyone' : 'party',
  };
}

/** The areas a cell is in. */
export const areasAt = (map: Pick<GridMap, 'areas'>, x: number, y: number): Area[] => {
  const key = cellKey(x, y);
  return map.areas.filter((a) => a.cells.includes(key));
};

/** The middle of an area, as a cell (not always one of its own). */
export function areaCentre(area: Area): { x: number; y: number } {
  if (!area.cells.length) return { x: 0, y: 0 };
  let sx = 0, sy = 0;
  for (const k of area.cells) {
    const [x, y] = k.split(',').map(Number) as [number, number];
    sx += x;
    sy += y;
  }
  return { x: Math.round(sx / area.cells.length), y: Math.round(sy / area.cells.length) };
}

/** Steps from a cell to the nearest cell of an area. */
export function distanceToArea(type: GridType, area: Area, from: { x: number; y: number }): number {
  let best = Infinity;
  for (const k of area.cells) {
    const [x, y] = k.split(',').map(Number) as [number, number];
    best = Math.min(best, cellDistance(type, from, { x, y }));
  }
  return best;
}

/** Every cell that stops sight (or movement): plain walls, plus tiles with that rule. */
export function blockedCells(map: Pick<GridMap, 'walls' | 'tiles'>, tiles: Pick<Tile, 'id' | 'blocksSight' | 'blocksMove'>[], rule: 'blocksSight' | 'blocksMove'): string[] {
  const blocking = new Set(tiles.filter((t) => t[rule]).map((t) => t.id));
  const cells = new Set(map.walls);
  if (blocking.size) for (const [key, id] of Object.entries(map.tiles)) if (blocking.has(id)) cells.add(key);
  return [...cells];
}

/** Fills in what an action's text refers to. */
export const fillText = (text: string, names: { token?: string; area: string }) =>
  text.replace(/\{token\}/g, names.token ?? 'Someone').replace(/\{area\}/g, names.area);
