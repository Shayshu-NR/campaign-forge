/**
 * Types for Campaign Forge scripts. Everything declared here is a global inside the sandbox.
 * Reference this file from your editor to get completion and checking while you write scripts:
 *
 *   /// <reference path="../../sdk/campaign-forge.d.ts" />
 *
 * Handlers are synchronous. There is no network, filesystem, timer or module access.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Cell = [x: number, y: number] | string;

interface Actor { type: 'user' | 'script' | 'system'; id: string; name: string }

interface Entity {
  id: string; campaignId: string; kind: string; name: string; ownerId: string | null;
  visibility: 'gm' | 'party'; data: Record<string, Json>; gmData: Record<string, Json>; updatedAt: number;
}
interface EntityInput {
  name: string; kind?: string; ownerId?: string | null; visibility?: 'gm' | 'party';
  data?: Record<string, Json>; gmData?: Record<string, Json>;
}
/** `data` and `gmData` are merged into the sheet key by key; a null value removes the key. */
type EntityPatch = Partial<EntityInput>;

interface GridMap {
  id: string; campaignId: string; parentId: string | null; name: string; cols: number; rows: number;
  backgroundUrl: string | null; fogEnabled: boolean;
  /** Cells as "x,y" strings. */
  revealed: string[]; walls: string[];
}
interface MapInput { name: string; cols?: number; rows?: number; parentId?: string | null; backgroundUrl?: string | null; fogEnabled?: boolean }

interface Token {
  id: string; campaignId: string; mapId: string; entityId: string | null; label: string;
  x: number; y: number; size: number; color: string; hidden: boolean;
}
interface TokenInput { mapId: string; label: string; x?: number; y?: number; size?: number; color?: string; hidden?: boolean; entityId?: string | null }
type TokenPatch = Partial<Omit<TokenInput, 'mapId'>>;

interface Combatant { id: string; name: string; initiative: number; tokenId: string | null; entityId: string | null; hidden: boolean }
type CombatantInput = Partial<Combatant> & { name: string };
interface Combat { active: boolean; round: number; currentId: string | null; combatants: Combatant[] }

interface RollResult {
  expr: string; total: number; text: string;
  terms: { notation: string; sides: number | 'F'; total: number; rolls: { value: number; kept: boolean }[] }[];
}
interface RollOptions {
  /** Shown in the log next to the roll. */
  label?: string;
  /** Only game masters see the roll. */
  secret?: boolean;
  /** Roll without writing anything to the log. */
  silent?: boolean;
  /** Number fields of this sheet become @variables in the expression. */
  entityId?: string;
  vars?: Record<string, number>;
}

/** Payloads by event type. Events not listed here have a payload of type `any`. */
interface EventPayloads {
  'entity.created': { entity: Entity };
  'entity.updated': { entity: Entity };
  'entity.deleted': { id: string };
  'map.created': { map: GridMap };
  'map.updated': { map: GridMap };
  'map.deleted': { id: string };
  'token.created': { token: Token };
  /** A token changed position and nothing else. */
  'token.moved': { token: Token; from: { x: number; y: number } };
  'token.updated': { token: Token; from?: { x: number; y: number } };
  'token.deleted': { id: string };
  'combat.started': { combat: Combat };
  'combat.updated': { combat: Combat };
  'combat.ended': { combat: Combat };
  'round.started': { combat: Combat; round: number };
  'turn.started': { combat: Combat; round: number; combatant: Combatant | null };
  'chat.message': { text: string };
  'dice.rolled': RollResult & { label: string; secret: boolean };
  'member.joined': { members: { userId: string; username: string; role: string }[] };
}
interface GameEvent<P = any> { seq: number; type: string; payload: P; actor: Actor; ts: number }

/** Run `handler` whenever an event of this type happens. Also accepts "token.*" and "*". */
declare function on<T extends keyof EventPayloads>(type: T, handler: (event: GameEvent<EventPayloads[T]>) => void): void;
declare function on(type: string, handler: (event: GameEvent) => void): void;

/** Provide a chat command. Anyone who can write in the log can run it by typing "!name arg1 arg2". */
declare function command(
  name: string,
  handler: (args: string[], ctx: { user: { id: string; name: string }; role: 'gm' | 'player' | 'spectator' }) => void,
): void;

/** Writes to this script's output, shown under the editor. */
declare function log(...values: unknown[]): void;

/** Rolls dice on the server, e.g. roll('2d6+3'), roll('4d6kh3'), roll('1d20+@str', { entityId }). */
declare function roll(expr: string, options?: RollOptions): RollResult;

declare const chat: {
  send(text: string): void;
  whisperGm(text: string): void;
};

declare const campaign: {
  get(): { id: string; name: string; description: string; system: string; activeMapId: string | null };
  members(): { userId: string; username: string; role: 'gm' | 'player' | 'spectator' }[];
  /** Puts a map on the table for the players. */
  setActiveMap(mapId: string): void;
};

declare const entities: {
  list(kind?: string): Entity[];
  get(id: string): Entity;
  /** Case-insensitive lookup by name. */
  find(name: string): Entity | null;
  create(input: EntityInput): Entity;
  update(id: string, patch: EntityPatch): Entity;
  remove(id: string): void;
};

declare const maps: {
  list(): GridMap[];
  get(id: string): GridMap;
  /** The map the players are looking at. */
  active(): GridMap | null;
  create(input: MapInput): GridMap;
  update(id: string, patch: Partial<MapInput>): GridMap;
  /** Lift fog of war from cells. */
  reveal(id: string, cells: Cell[]): GridMap;
  /** Cover cells in fog again. */
  hide(id: string, cells: Cell[]): GridMap;
  addWalls(id: string, cells: Cell[]): GridMap;
  removeWalls(id: string, cells: Cell[]): GridMap;
  remove(id: string): void;
};

declare const tokens: {
  list(mapId?: string): Token[];
  get(id: string): Token;
  /** Tokens covering a cell. */
  at(mapId: string, x: number, y: number): Token[];
  create(input: TokenInput): Token;
  update(id: string, patch: TokenPatch): Token;
  move(id: string, x: number, y: number): Token;
  remove(id: string): void;
};

declare const combat: {
  get(): Combat;
  start(combatants: CombatantInput[]): Combat;
  /** Replace the combatant list while combat is running. */
  update(combatants: CombatantInput[]): Combat;
  next(): Combat;
  end(): Combat;
};

/** Values that survive between runs. Each script has its own store. */
declare const state: {
  get<T extends Json = Json>(key: string): T | null;
  set(key: string, value: Json): void;
};
