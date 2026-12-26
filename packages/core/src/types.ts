/** Shared domain types. Everything here is game-system agnostic: sheets are free-form data. */

export type Role = 'gm' | 'player' | 'spectator';
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Data = Record<string, Json>;

export interface User {
  id: string;
  username: string;
  /** Server admins can list accounts and issue password reset links. The first account is one. */
  isAdmin?: boolean;
}

export interface Member {
  userId: string;
  username: string;
  role: Role;
}

export interface Campaign {
  id: string;
  name: string;
  description: string;
  /** Free text, e.g. "D&D 5e", "Pathfinder 2e", "Blades in the Dark". Never interpreted by the server. */
  system: string;
  activeMapId: string | null;
  /** Only present for GMs. */
  inviteCode?: string;
}

/**
 * Anything with a sheet: characters, NPCs, monsters, items, locations, quests, notes.
 * `kind` is a free string so a campaign can invent its own categories.
 */
export interface Entity {
  id: string;
  campaignId: string;
  kind: string;
  name: string;
  ownerId: string | null;
  /** 'gm' entities are invisible to players; 'party' entities are visible to everyone in the campaign. */
  visibility: 'gm' | 'party';
  data: Data;
  /** Secret fields. Stripped by the server before anything is sent to a non-GM. */
  gmData?: Data;
  updatedAt: number;
}

export interface GridMap {
  id: string;
  campaignId: string;
  /** Maps nest: world -> region -> dungeon -> room. */
  parentId: string | null;
  name: string;
  cols: number;
  rows: number;
  backgroundUrl: string | null;
  fogEnabled: boolean;
  /** Revealed cells as "x,y" keys. Only meaningful when fogEnabled. */
  revealed: string[];
  /** Blocked cells as "x,y" keys, for scripts and (later) line of sight. */
  walls: string[];
}

export interface Token {
  id: string;
  campaignId: string;
  mapId: string;
  entityId: string | null;
  label: string;
  x: number;
  y: number;
  size: number;
  color: string;
  hidden: boolean;
}

export interface Combatant {
  id: string;
  name: string;
  initiative: number;
  tokenId: string | null;
  entityId: string | null;
  hidden: boolean;
}

export interface Combat {
  active: boolean;
  round: number;
  currentId: string | null;
  combatants: Combatant[];
}

export interface Actor {
  type: 'user' | 'script' | 'system';
  id: string;
  name: string;
}

export interface GameEvent<P = any> {
  seq: number;
  campaignId: string;
  type: string;
  payload: P;
  actor: Actor;
  ts: number;
}

export interface ScriptInfo {
  id: string;
  campaignId: string;
  name: string;
  source: string;
  enabled: boolean;
  /** Event types the script listens to, discovered when it is saved. */
  subscriptions: string[];
  /** Chat commands (`!name`) the script provides. */
  commands: string[];
  error: string | null;
  updatedAt: number;
}

export interface ScriptLog {
  id: number;
  scriptId: string;
  ts: number;
  level: 'log' | 'error';
  message: string;
}

/** Everything a client needs to render a campaign, already filtered for the requesting member's role. */
export interface Snapshot {
  campaign: Campaign;
  role: Role;
  me: User;
  members: Member[];
  entities: Entity[];
  maps: GridMap[];
  tokens: Token[];
  combat: Combat;
  log: GameEvent[];
  lastSeq: number;
}

export const cellKey = (x: number, y: number) => `${x},${y}`;

export const EMPTY_COMBAT: Combat = { active: false, round: 0, currentId: null, combatants: [] };

/** Players only see a token when it is not hidden and, on fogged maps, stands on a revealed cell. */
export function tokenVisibleToPlayers(token: Token, map: GridMap | undefined): boolean {
  if (token.hidden || !map) return false;
  if (!map.fogEnabled) return true;
  return map.revealed.includes(cellKey(token.x, token.y));
}
