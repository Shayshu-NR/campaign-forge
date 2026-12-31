import type { Animation } from './animation.js';
import type { Area, Tile } from './terrain.js';
import type { Motion } from './motion.js';
import type { NowPlaying, Track } from './audio.js';
import type { CombatRules } from './damage.js';
import type { Calendar } from './calendar.js';
import type { Template } from './template.js';
import type { Progression } from './progress.js';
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
  calendar: Calendar;
  /** Which sheet fields are hit points. */
  combatRules: CombatRules;
  /** How levels are earned, and which coins exist. */
  progression: Progression;
  /** Game time, in minutes since the start of year 1 of the calendar. */
  time: number;
  /** The music or ambience playing for everyone at the table. */
  audio: NowPlaying;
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
  /** Players who can read a 'gm' sheet all the same: a handout or a secret for them alone. Sent only to game masters. */
  sharedWith?: string[];
  data: Data;
  /** Notes in a small Markdown dialect, with [[Sheet name]] links to other sheets. */
  body: string;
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
  /** The track that starts playing when this map is put on the table. */
  ambienceTrackId: string | null;
  fogEnabled: boolean;
  /** Revealed cells as "x,y" keys. Only meaningful when fogEnabled. */
  revealed: string[];
  /** Blocked cells as "x,y" keys. Walls stop players' tokens and block line of sight. */
  walls: string[];
  /**
   * Thin walls, which run along the edges of cells rather than filling them. "x,y,n" is the top
   * edge of cell x,y and "x,y,w" its left edge. Square grids only.
   */
  edges?: string[];
  gridType: 'square' | 'hex';
  /** What one cell measures, for the ruler: 5 "ft", 1.5 "m", 1 "sq". */
  cellUnits: number;
  unitName: string;
  /** When on, players see only what their tokens can see, and the map is explored as they move. */
  vision: boolean;
  /** A dark map needs light sources (or darkvision) to see anything. Only used with vision. */
  dark: boolean;
  /** Whether the grid's lines are drawn. Off for a picture that was not drawn to a grid, such as a town seen from above. */
  gridShown: boolean;
  /**
   * 'iso' draws a square grid as seen from an angle: cells become diamonds and tokens stand
   * upright on them. Only the picture changes; distances, walls and sight work as on a flat map.
   */
  view: 'flat' | 'iso';
  /** Cells the party sees right now. Maintained by the server while vision is on. */
  visible: string[];
  drawings: Drawing[];
  /** Painted tiles: "x,y" to the id of a tile in the campaign's tile set. */
  tiles: Record<string, string>;
  /** Named parts of the map that react to tokens and clicks. Players get only the ones shown to them, without their actions. */
  areas: Area[];
}

/** A mark on the map. Points are in board units (cells), flattened as x1, y1, x2, y2, ... */
export interface Drawing {
  id: string;
  kind: 'freehand' | 'line' | 'rect' | 'circle' | 'text';
  points: number[];
  color: string;
  text?: string;
  authorId: string | null;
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
  imageUrl: string | null;
  /** How far the token sees, in cells. 0 means as far as light and walls allow. */
  sight: number;
  /** Radius of light the token sheds, in cells. */
  light: number;
  /** How far the token sees without light, in cells. */
  darkvision: number;
  /** How it moves across the map, and what it looks like while it does. */
  motion: Motion;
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
  /** The installed mod this script came with, if any. */
  modId: string | null;
  /** Who wrote it. Null for scripts made before authors were recorded. */
  authorId: string | null;
  authorName: string | null;
  /** "gm" scripts act with game master authority. "player" scripts act as their author and see only what the author sees. */
  runAs: 'gm' | 'player';
  /** A player's script runs only once a game master has approved the exact source it has now. */
  status: 'pending' | 'approved' | 'rejected';
  reviewNote: string;
}

export interface ScriptLog {
  id: number;
  scriptId: string;
  ts: number;
  level: 'log' | 'error';
  message: string;
}

/** Everything a client needs to render a campaign, already filtered for the requesting member's role. */
/** One sitting of the game: planned ahead, then run, then looked back on. */
export interface Session {
  id: string;
  campaignId: string;
  title: string;
  /** When the group plans to meet, in real time (ms since 1970), or null if not set. */
  scheduledAt: number | null;
  status: 'planned' | 'running' | 'done';
  /** What happened, for everyone. Markdown, with [[Sheet name]] links. */
  recap: string;
  /** Preparation notes. Game masters only. */
  gmNotes?: string;
  /** Who is coming, by user id. */
  rsvps: Record<string, 'yes' | 'no' | 'maybe'>;
  startedAt: number | null;
  endedAt: number | null;
  /** The stretch of the event log played in this session, for replays. */
  firstSeq: number | null;
  lastSeq: number | null;
}

export interface Snapshot {
  campaign: Campaign;
  role: Role;
  me: User;
  members: Member[];
  entities: Entity[];
  templates: Template[];
  sessions: Session[];
  /** Game masters get every track; everyone else only the one that is playing. */
  tracks: Track[];
  animations: Animation[];
  tiles: Tile[];
  maps: GridMap[];
  tokens: Token[];
  combat: Combat;
  log: GameEvent[];
  lastSeq: number;
}

export const cellKey = (x: number, y: number) => `${x},${y}`;

export const EMPTY_COMBAT: Combat = { active: false, round: 0, currentId: null, combatants: [] };

/** Players only see a token when it is not hidden and stands where they can see: in the party's
 * current view when vision is on, otherwise on a revealed cell when fog is on. */
export function tokenVisibleToPlayers(token: Token, map: GridMap | undefined): boolean {
  if (token.hidden || !map) return false;
  if (map.vision) return map.visible.includes(cellKey(token.x, token.y));
  if (!map.fogEnabled) return true;
  return map.revealed.includes(cellKey(token.x, token.y));
}
