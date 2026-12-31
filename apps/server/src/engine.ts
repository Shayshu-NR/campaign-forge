import { randomBytes } from 'node:crypto';
import {
  abilitiesOf, applyEvent, parseEdge, reachable, conditionsOf, draftRecap, tickConditions, DEFAULT_PROGRESSION, parseProgression, resourcesOf, spendResource, MAX_ENCOUNTER, rollTables, USES_FIELD, usesOf, usesSpent, DEFAULT_COMBAT_RULES, describeHit, finalAmount, itemsOf, parseCombatRules, settle, DEFAULT_MOTION, parseMotion, areaCentre, areasAt, blockedCells, distanceToArea, fillText, MAX_AREAS, parseArea, STARTER_TILES, calendarError, cellCenter, MAX_FADE_SECONDS, parseSteps, SILENCE, TRACK_KINDS, cellDistance, cellKey, DEFAULT_CALENDAR, derive, EMPTY_COMBAT, gameDate, gameMinutes, DiceError, FIELD_TYPES, formulaError, withDefaults, lineOfSight, partyVision, roll as rollDice, tokenVisibleToPlayers,
  type Actor, type Campaign, type Combat, type Combatant, type Data, type Drawing, type Entity, type Template, type TemplateField, type GameEvent,
  type Calendar, type CombatRules, type Hit, type HitNote, type GridMap, type Member, type Role, type RollResult, type Session, type Snapshot, type Token, type User, type NowPlaying, type Track, type Animation, type Area, type AreaAction, type Tile, type Trigger,
} from '@campaign-forge/core';
import type { Db } from './db.js';
import { Progress } from './progress.js';
import { HttpError, int, newId, num, obj, oneOf, str } from './util.js';

/** Who is acting, and with what authority. Every engine command takes one. */
export interface Ctx {
  campaignId: string;
  actor: Actor;
  role: Role;
  userId: string | null;
  /** 0 for people; scripts reacting to an event act at that event's depth + 1. */
  depth: number;
  /** Set while a script is being asked to change a hit, when it may not start another. */
  filtering?: boolean;
}

export interface StoredEvent extends GameEvent {
  publicPayload: unknown;
  audience: 'all' | 'gm' | string[];
  depth: number;
}

interface Visibility {
  audience: 'all' | 'gm' | string[];
  publicPayload?: unknown;
}

/** `undefined` means non-GMs never hear about it. */
const vis = (publicPayload: unknown): Visibility =>
  publicPayload === undefined ? { audience: 'gm' } : { audience: 'all', publicPayload };

/** The single place that decides what one member is allowed to see of an event. */
export function viewFor(e: StoredEvent, role: Role, userId: string | null): GameEvent | null {
  const base = { seq: e.seq, campaignId: e.campaignId, type: e.type, actor: e.actor, ts: e.ts };
  if (role === 'gm') return { ...base, payload: e.payload };
  // Named people get the public wording when there is one (a sheet shown to them, without its secrets).
  if (Array.isArray(e.audience)) return userId && e.audience.includes(userId) ? { ...base, payload: e.publicPayload ?? e.payload } : null;
  if (e.publicPayload !== undefined && e.publicPayload !== null) return { ...base, payload: e.publicPayload };
  return e.audience === 'all' ? { ...base, payload: e.payload } : null;
}

const templateFromRow = (r: any): Template => ({
  id: r.id, campaignId: r.campaign_id, kind: r.kind, name: r.name, fields: JSON.parse(r.fields), updatedAt: r.updated_at,
});

const UNDO_MAPPERS: Record<Exclude<UndoTable, 'campaigns'>, (row: any) => unknown> & { campaigns: null } = {
  entities: (r) => entityFromRow(r), maps: (r) => mapFromRow(r), tokens: (r) => tokenFromRow(r), templates: (r) => templateFromRow(r), campaigns: null,
};

function templateFields(input: unknown): TemplateField[] {
  if (!Array.isArray(input) || input.length > 200) throw new HttpError(400, '"fields" must be a list of at most 200 fields');
  const fields: TemplateField[] = [];
  const keys = new Set<string>();
  for (const raw of input) {
    const f = obj(raw, 'field');
    const key = str(f.key, 'key', 40);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new HttpError(400, `Field key "${key}" must be letters, digits and underscores, so formulas can use it as @${key}`);
    if (keys.has(key)) throw new HttpError(400, `Two fields share the key "${key}"`);
    keys.add(key);
    const type = oneOf(f.type, 'type', FIELD_TYPES);
    const field: TemplateField = { key, label: str(f.label ?? key, 'label', 80), type };
    if (f.group) field.group = str(f.group, 'group', 60);
    if (type === 'select') {
      if (!Array.isArray(f.options) || !f.options.length || f.options.length > 100) throw new HttpError(400, `Field "${key}" needs a list of options`);
      field.options = f.options.map((o: unknown) => str(o, 'option', 80));
    }
    if (type === 'formula' || type === 'dice') field.formula = str(f.formula, `formula of "${key}"`, 300);
    else if (f.default !== undefined && f.default !== null && f.default !== '') {
      if (type === 'number' ? typeof f.default !== 'number' : type === 'boolean' ? typeof f.default !== 'boolean' : typeof f.default !== 'string')
        throw new HttpError(400, `The default of "${key}" does not match its type`);
      field.default = f.default;
    }
    fields.push(field);
  }
  // A formula may use number fields and the formulas above it; a dice field may use any of them.
  const known = fields.filter((f) => f.type === 'number').map((f) => f.key);
  for (const f of fields) {
    if (f.type === 'formula') {
      const problem = formulaError(f.formula!, known, false);
      if (problem) throw new HttpError(400, `Formula of "${f.key}": ${problem}`);
      known.push(f.key);
    }
  }
  for (const f of fields) {
    const problem = f.type === 'dice' ? formulaError(f.formula!, known, true) : null;
    if (problem) throw new HttpError(400, `Roll of "${f.key}": ${problem}`);
  }
  return fields;
}

const MAX_DRAWINGS = 500;
const GRID_TYPES = ['square', 'hex'] as const;
const DRAWING_KINDS = ['freehand', 'line', 'rect', 'circle', 'text'] as const;

function positive(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e6) throw new HttpError(400, `"${name}" must be a positive number`);
  return value;
}

function cell(value: unknown): { x: number; y: number } {
  const [x, y] = typeof value === 'string' ? value.split(',').map(Number) : Array.isArray(value) ? value : [(value as any)?.x, (value as any)?.y];
  if (!Number.isInteger(x) || !Number.isInteger(y)) throw new HttpError(400, 'A cell is [x, y], "x,y" or { x, y }');
  return { x, y };
}

function drawing(input: unknown, authorId: string | null): Drawing {
  const d = obj(input, 'drawing');
  const kind = oneOf(d.kind, 'kind', DRAWING_KINDS);
  if (!Array.isArray(d.points) || d.points.length < 2 || d.points.length > 4000 || d.points.length % 2 || d.points.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n)))
    throw new HttpError(400, '"points" must be a list of x, y numbers');
  if (kind !== 'freehand' && kind !== 'text' && d.points.length !== 4) throw new HttpError(400, `A ${kind} needs exactly two points`);
  return {
    id: newId(), kind, points: d.points.map((n: number) => Math.round(n * 100) / 100),
    color: /^#[0-9a-fA-F]{3,8}$/.test(d.color ?? '') ? d.color : '#f3a712',
    ...(kind === 'text' ? { text: str(d.text, 'text', 200) } : {}),
    authorId,
  };
}

const MAX_BODY = 50_000;

function rules(input: unknown, before: CombatRules): CombatRules {
  try {
    return parseCombatRules(input, before);
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
}

function calendar(input: unknown): Calendar {
  const problem = calendarError(input);
  if (problem) throw new HttpError(400, problem);
  const c = input as Calendar;
  return {
    months: c.months.map((m) => ({ name: m.name.trim(), days: m.days })), weekdays: c.weekdays.map((w) => w.trim()),
    hoursPerDay: c.hoursPerDay, minutesPerHour: c.minutesPerHour,
  };
}

const sessionFromRow = (r: any): Session => ({
  id: r.id, campaignId: r.campaign_id, title: r.title, scheduledAt: r.scheduled_at === null ? null : Number(r.scheduled_at), status: r.status,
  recap: r.recap, gmNotes: r.gm_notes, rsvps: JSON.parse(r.rsvps),
  startedAt: r.started_at === null ? null : Number(r.started_at), endedAt: r.ended_at === null ? null : Number(r.ended_at),
  firstSeq: r.first_seq === null ? null : Number(r.first_seq), lastSeq: r.last_seq === null ? null : Number(r.last_seq),
});
const publicSession = ({ gmNotes: _prep, ...rest }: Session): Session => rest;

const MAX_DATA_BYTES = 100_000;
const MAX_TRACKS = 200;
const MAX_ANIMATIONS = 200;
const MAX_CASCADE = 500;
const HISTORY_KEEP = 100;
const REPLAY_MAX_EVENTS = 5000;
const CAMPAIGN_UNDO_COLUMNS = ['name', 'description', 'system', 'active_map_id', 'combat', 'calendar', 'game_time', 'combat_rules', 'progression'] as const;
type UndoTable = 'entities' | 'maps' | 'tokens' | 'templates' | 'campaigns';
interface Change { table: UndoTable; id: string; before: Record<string, unknown> | null }
interface Journal { changes: Change[]; label: string; actor: Actor | null; frozen: boolean }
const ROLES = ['gm', 'player', 'spectator'] as const;

const entityFromRow = (r: any): Entity => ({
  id: r.id, campaignId: r.campaign_id, kind: r.kind, name: r.name, ownerId: r.owner_id, visibility: r.visibility, sharedWith: JSON.parse(r.shared_with ?? '[]'),
  data: JSON.parse(r.data), body: r.body ?? '', gmData: JSON.parse(r.gm_data), updatedAt: r.updated_at,
});
const mapFromRow = (r: any): GridMap => ({
  id: r.id, campaignId: r.campaign_id, parentId: r.parent_id, name: r.name, cols: r.cols, rows: r.rows,
  backgroundUrl: r.background_url, ambienceTrackId: r.ambience_track_id ?? null, fogEnabled: !!r.fog_enabled, revealed: JSON.parse(r.revealed), walls: JSON.parse(r.walls), edges: JSON.parse(r.edges ?? '[]'),
  gridType: r.grid_type, cellUnits: r.cell_units, unitName: r.unit_name, vision: !!r.vision, dark: !!r.dark, gridShown: r.grid_shown === undefined || r.grid_shown === null ? true : !!r.grid_shown, view: r.view === 'iso' ? 'iso' : 'flat',
  visible: JSON.parse(r.visible), drawings: JSON.parse(r.drawings), tiles: JSON.parse(r.tiles ?? '{}'), areas: JSON.parse(r.areas ?? '[]'),
});
const tileFromRow = (r: any): Tile => ({
  id: r.id, campaignId: r.campaign_id, name: r.name, color: r.color, assetId: r.asset_id ?? null, imageUrl: r.asset_id ? `/api/assets/${r.asset_id}` : null,
  blocksSight: !!r.blocks_sight, blocksMove: !!r.blocks_move,
});
const MAX_TILES = 200;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
/** An area as players may know it: where it is and whether it can be clicked, not what it does. */
const publicArea = (a: Area): Area => ({ ...a, actions: [] });
const trackFromRow = (r: any): Track => ({
  id: r.id, campaignId: r.campaign_id, name: r.name, kind: r.kind === 'effect' ? 'effect' : 'music', assetId: r.asset_id, url: `/api/assets/${r.asset_id}`,
  volume: Number(r.volume), loop: !!r.looping, loopStart: Number(r.loop_start), loopEnd: r.loop_end === null ? null : Number(r.loop_end),
  fadeIn: Number(r.fade_in), fadeOut: Number(r.fade_out),
});
const animationFromRow = (r: any): Animation => ({ id: r.id, campaignId: r.campaign_id, name: r.name, steps: JSON.parse(r.steps), sound: r.sound ?? '' });
/** A number of seconds or a volume, within bounds. */
function within(value: unknown, name: string, min: number, max: number): number {
  const n = num(value, name);
  if (n < min || n > max) throw new HttpError(400, `"${name}" must be between ${min} and ${max}`);
  return n;
}
/** How many cells across a creature's token is, by the size word on its sheet. */
const TOKEN_SIZES: Record<string, number> = { large: 2, huge: 3, gargantuan: 4 };
const tokenFromRow = (r: any): Token => ({
  id: r.id, campaignId: r.campaign_id, mapId: r.map_id, entityId: r.entity_id, label: r.label,
  x: r.x, y: r.y, size: r.size, color: r.color, hidden: !!r.hidden,
  imageUrl: r.image_url, sight: r.sight, light: r.light, darkvision: r.darkvision,
  motion: r.motion ? JSON.parse(r.motion) : DEFAULT_MOTION,
});
function motion(input: unknown) {
  try {
    return parseMotion(input);
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
}
const eventFromRow = (r: any): StoredEvent => ({
  seq: r.seq, campaignId: r.campaign_id, type: r.type, payload: JSON.parse(r.payload),
  publicPayload: r.public_payload === null ? undefined : JSON.parse(r.public_payload),
  audience: r.audience === 'all' || r.audience === 'gm' ? r.audience : JSON.parse(r.audience),
  actor: JSON.parse(r.actor), depth: r.depth, ts: r.ts,
});

function mergeData(base: Data, patch: unknown, name: string): Data {
  const next = { ...base };
  for (const [k, v] of Object.entries(obj(patch, name))) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  if (JSON.stringify(next).length > MAX_DATA_BYTES) throw new HttpError(413, `"${name}" is too large`);
  return next;
}

/** A sheet as one player may have it: nothing, unless it is open to the party or was shown to them by name. */
function publicEntity(e: Entity, userId: string | null): Entity | null {
  if (e.visibility !== 'party' && !(userId && e.sharedWith?.includes(userId))) return null;
  const { gmData: _secret, ...rest } = e;
  return { ...rest, sharedWith: [] };
}
/** The players a hidden sheet is shown to. An open sheet needs no list. */
const shownTo = (e: Entity) => (e.visibility === 'party' ? [] : e.sharedWith ?? []);

/** Players do not learn the layout of walls they have not uncovered yet. */
function publicMap(m: GridMap): GridMap {
  const areas = m.areas.filter((a) => a.shown).map(publicArea);
  if (!m.fogEnabled && !m.vision) return { ...m, areas };
  const revealed = new Set(m.revealed);
  // A thin wall is known once the cell on either side of it is.
  const edges = (m.edges ?? []).filter((e) => {
    const [x, y, side] = e.split(',') as [string, string, string];
    return revealed.has(`${x},${y}`) || revealed.has(side === 'n' ? `${x},${Number(y) - 1}` : `${Number(x) - 1},${y}`);
  });
  return { ...m, areas, edges, walls: m.walls.filter((w) => revealed.has(w)), tiles: Object.fromEntries(Object.entries(m.tiles).filter(([k]) => revealed.has(k))) };
}

function publicCombat(c: Combat): Combat {
  const combatants = c.combatants.filter((x) => !x.hidden);
  return { ...c, combatants, currentId: combatants.some((x) => x.id === c.currentId) ? c.currentId : null };
}

/** The moments a script may step in before the outcome is settled, besides damage. */
export type RuleName = 'roll' | 'initiative' | 'move' | 'rest' | 'levelup';
export interface RuleAnswer {
  /** The number in question, if there is one: a roll's total, an initiative. */
  value: number | null;
  /** Where a move ends up. */
  to: { x: number; y: number } | null;
  /** Why it may not happen, if a rule stopped it. */
  stopped: string | null;
  notes: { by: string; text: string; from: number; to: number }[];
}

export class Engine {
  listeners = new Set<(e: StoredEvent) => void>();
  /** Set by the script runner. Called once per event, after the command that caused it has finished its writes. */
  scriptHook: ((e: StoredEvent) => Promise<void>) | null = null;
  commandHook: ((ctx: Ctx, name: string, args: string[]) => Promise<boolean>) | null = null;
  /** Set by the script runner. Offers a hit to the scripts that change damage, and returns what they made of it. */
  damageHook: ((ctx: Ctx, hit: Hit) => Promise<Hit>) | null = null;
  ruleHook: ((ctx: Ctx, name: RuleName, facts: Record<string, unknown>) => Promise<RuleAnswer>) | null = null;

  /**
   * Asks the campaign's scripts about something that is about to happen. They may change its
   * number, send a move elsewhere, or stop it, in which case the person is told why. A script that
   * is itself answering such a question is not asked again, so rules cannot chase each other.
   */
  async rule(ctx: Ctx, name: RuleName, facts: Record<string, unknown>): Promise<RuleAnswer> {
    const unchanged: RuleAnswer = { value: typeof facts.value === 'number' ? facts.value : null, to: (facts.to as RuleAnswer['to']) ?? null, stopped: null, notes: [] };
    if (!this.ruleHook || ctx.filtering) return unchanged;
    const answer = await this.ruleHook(ctx, name, { ...facts, by: { id: ctx.actor.id, name: ctx.actor.name, role: ctx.role } });
    if (answer.stopped) throw new HttpError(400, answer.stopped);
    return answer;
  }
  /** What a rule is told about a sheet: who it is and what it has in use. */
  async ruleSheet(campaignId: string, entityId: string | null | undefined): Promise<{ sheet: { id: string; name: string; kind: string; ownerId: string | null } | null; items: string[] }> {
    const row = entityId ? await this.db.get('SELECT * FROM entities WHERE id = ? AND campaign_id = ?', [entityId, campaignId]) : null;
    if (!row) return { sheet: null, items: [] };
    const e = entityFromRow(row);
    const held = itemsOf(e.data).filter((i) => i.equipped).map((i) => i.id);
    const names = held.length ? (await this.db.all('SELECT id, name FROM entities WHERE campaign_id = ?', [campaignId]) as { id: string; name: string }[]).filter((r) => held.includes(r.id)).map((r) => r.name) : [];
    return { sheet: { id: e.id, name: e.name, kind: e.kind, ownerId: e.ownerId }, items: names };
  }
  /** Events waiting for scripts, per campaign. */
  private pending = new Map<string, { queue: StoredEvent[]; draining: boolean }>();
  private chains = new Map<string, Promise<void>>();
  /** What the command now running in a campaign has changed so far, so it can be undone. */
  private journals = new Map<string, Journal>();

  /** Levels, rests, experience, quests and the treasury. */
  readonly progress: Progress;

  constructor(readonly db: Db) {
    this.progress = new Progress(this);
  }

  // ---- membership and permissions -------------------------------------------------------

  async roleOf(campaignId: string, userId: string): Promise<Role | null> {
    const row = await this.db.get('SELECT role FROM members WHERE campaign_id = ? AND user_id = ?', [campaignId, userId]) as
      | { role: Role } | undefined;
    return row?.role ?? null;
  }

  async ctxForUser(campaignId: string, user: User): Promise<Ctx> {
    const role = await this.roleOf(campaignId, user.id);
    if (!role) throw new HttpError(404, 'Campaign not found');
    return { campaignId, role, userId: user.id, depth: 0, actor: { type: 'user', id: user.id, name: user.username } };
  }

  private gm(ctx: Ctx) {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can do that');
  }
  private writer(ctx: Ctx) {
    if (ctx.role === 'spectator') throw new HttpError(403, 'Spectators can only watch');
  }

  // ---- events ---------------------------------------------------------------------------

  async emit(ctx: Ctx, type: string, payload: unknown, v: Visibility = { audience: 'all' }): Promise<StoredEvent> {
    const ts = Date.now();
    const row = await this.db.get<{ seq: number }>('INSERT INTO events (campaign_id, type, payload, public_payload, audience, actor, depth, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq', [ctx.campaignId, type, JSON.stringify(payload ?? {}),
      v.publicPayload === undefined ? null : JSON.stringify(v.publicPayload),
      typeof v.audience === 'string' ? v.audience : JSON.stringify(v.audience),
      JSON.stringify(ctx.actor), ctx.depth, ts,]);
    const event: StoredEvent = {
      seq: Number(row!.seq), campaignId: ctx.campaignId, type, payload: payload ?? {},
      publicPayload: v.publicPayload, audience: v.audience, actor: ctx.actor, depth: ctx.depth, ts,
    };
    const journal = this.journals.get(ctx.campaignId);
    if (journal && !journal.label) {
      journal.label = type;
      journal.actor = ctx.actor;
    }
    for (const listener of this.listeners) listener(event);
    // Script diagnostics never trigger scripts, so a failing script cannot feed itself. Nor does undoing.
    if (!type.startsWith('script.') && !type.startsWith('history.')) {
      let pending = this.pending.get(ctx.campaignId);
      if (!pending) this.pending.set(ctx.campaignId, (pending = { queue: [], draining: false }));
      pending.queue.push(event);
      await this.drain(ctx.campaignId, pending);
    }
    return event;
  }

  /** Runs scripts for queued events. Scripts emit more events, which join the same queue instead of recursing. */
  private async drain(campaignId: string, pending: { queue: StoredEvent[]; draining: boolean }) {
    if (pending.draining || !this.scriptHook) return;
    pending.draining = true;
    let handled = 0;
    try {
      while (pending.queue.length) {
        const event = pending.queue.shift()!;
        if (++handled > MAX_CASCADE) break;
        await this.scriptHook(event);
      }
    } finally {
      this.pending.delete(campaignId);
    }
  }

  /**
   * Runs a script outside the event queue (a chat command, the editor's Run button). Only one
   * script can run at a time, so events it causes must wait until it has finished; otherwise the
   * scripts they trigger would wait for it while it waits for them.
   */
  async holdScripts<T>(campaignId: string, fn: () => Promise<T>): Promise<T> {
    let pending = this.pending.get(campaignId);
    if (pending?.draining) return fn(); // already inside the queue: new events line up behind this script
    if (!pending) this.pending.set(campaignId, (pending = { queue: [], draining: false }));
    pending.draining = true;
    try {
      return await fn();
    } finally {
      pending.draining = false;
      await this.drain(campaignId, pending);
    }
  }

  /**
   * Runs one command at a time per campaign. Commands read, decide and write across several
   * awaits, so without this two requests could interleave and overwrite each other.
   */
  locked<T>(campaignId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(campaignId) ?? Promise.resolve();
    const journalled = async () => {
      const journal: Journal = { changes: [], label: '', actor: null, frozen: false };
      this.journals.set(campaignId, journal);
      try {
        return await fn();
      } finally {
        this.journals.delete(campaignId);
        // Even a command that failed half way is recorded, so what it did change can be undone.
        await this.commitJournal(campaignId, journal).catch(() => {});
      }
    };
    const result = previous.then(journalled, journalled);
    const tail = result.then(() => {}, () => {});
    this.chains.set(campaignId, tail);
    void tail.then(() => {
      if (this.chains.get(campaignId) === tail) this.chains.delete(campaignId);
    });
    return result;
  }

  // ---- undo and redo --------------------------------------------------------------------
  // Each command's writes are journalled as "this row looked like that before". Undo puts the
  // rows back. Chat, dice, membership and scripts' own stored state are not part of the history.

  /** Call before changing or deleting a row. The first call per row in a command captures it. */
  private async record(campaignId: string, table: UndoTable, id: string) {
    const journal = this.journals.get(campaignId);
    if (!journal || journal.frozen || journal.changes.some((c) => c.table === table && c.id === id)) return;
    journal.changes.push({ table, id, before: await this.rowFor(table, id) });
  }

  private async rowFor(table: UndoTable, id: string): Promise<Record<string, unknown> | null> {
    const row = await this.db.get(`SELECT * FROM ${table} WHERE id = ?`, [id]);
    if (!row) return null;
    // Only the parts of a campaign that play changes; never its invite code.
    return table === 'campaigns' ? Object.fromEntries(CAMPAIGN_UNDO_COLUMNS.map((c) => [c, row[c]])) : row;
  }

  private async commitJournal(campaignId: string, journal: Journal) {
    if (!journal.changes.length || journal.frozen) return;
    // A new action after an undo discards what could have been redone.
    await this.db.run('DELETE FROM history WHERE campaign_id = ? AND undone = 1', [campaignId]);
    await this.db.run('INSERT INTO history (campaign_id, label, actor, changes, ts) VALUES (?, ?, ?, ?, ?)',
      [campaignId, journal.label || 'change', JSON.stringify(journal.actor), JSON.stringify(journal.changes), Date.now()]);
    await this.db.run('DELETE FROM history WHERE campaign_id = ? AND id <= (SELECT MAX(id) FROM history WHERE campaign_id = ?) - ?',
      [campaignId, campaignId, HISTORY_KEEP]);
  }

  async history(ctx: Ctx) {
    this.gm(ctx);
    const rows = await this.db.all('SELECT id, label, actor, undone, ts FROM history WHERE campaign_id = ? ORDER BY id DESC LIMIT 30', [ctx.campaignId]);
    const entries = rows.map((r) => ({ id: Number(r.id), label: r.label as string, actor: JSON.parse(r.actor) as Actor | null, undone: !!r.undone, ts: Number(r.ts) }));
    return { entries, undo: entries.find((e) => !e.undone) ?? null, redo: [...entries].reverse().find((e) => e.undone) ?? null };
  }

  private async restore(change: Change) {
    const { table, id, before } = change;
    if (!before) await this.db.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
    else if (table === 'campaigns')
      await this.db.run(`UPDATE campaigns SET ${CAMPAIGN_UNDO_COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...CAMPAIGN_UNDO_COLUMNS.map((c) => before[c]), id]);
    else await this.upsert(table, before);
  }

  /** What the restored rows look like now, as the objects clients hold. Game masters only. */
  private async describe(ctx: Ctx, changes: Change[]) {
    const out: { kind: string; id: string; value: unknown }[] = [];
    for (const { table, id } of changes) {
      const row = await this.db.get(`SELECT * FROM ${table} WHERE id = ?`, [id]);
      if (table === 'campaigns') out.push({ kind: 'campaign', id, value: { campaign: await this.campaign(id, true), combat: await this.combat(id) } });
      else out.push({ kind: table, id, value: row ? UNDO_MAPPERS[table](row) : null });
    }
    return out;
  }

  private async travel(ctx: Ctx, direction: 'undo' | 'redo') {
    this.gm(ctx);
    const journal = this.journals.get(ctx.campaignId);
    if (journal) journal.frozen = true; // undoing is not itself an action to undo
    const row = direction === 'undo'
      ? await this.db.get('SELECT * FROM history WHERE campaign_id = ? AND undone = 0 ORDER BY id DESC LIMIT 1', [ctx.campaignId])
      : await this.db.get('SELECT * FROM history WHERE campaign_id = ? AND undone = 1 ORDER BY id LIMIT 1', [ctx.campaignId]);
    if (!row) throw new HttpError(400, direction === 'undo' ? 'There is nothing to undo' : 'There is nothing to redo');
    const changes: Change[] = JSON.parse(row.changes);
    if (direction === 'undo') {
      // Remember how things are now, so the action can be redone.
      const redo: Change[] = [];
      for (const c of changes) redo.push({ table: c.table, id: c.id, before: await this.rowFor(c.table, c.id) });
      for (const c of [...changes].reverse()) await this.restore(c);
      await this.db.run('UPDATE history SET undone = 1, redo = ? WHERE id = ?', [JSON.stringify(redo), row.id]);
    } else {
      for (const c of JSON.parse(row.redo) as Change[]) await this.restore(c);
      await this.db.run('UPDATE history SET undone = 0, redo = NULL WHERE id = ?', [row.id]);
    }
    // Players are told to load a fresh view: what they may see of the restored rows is decided there.
    await this.emit(ctx, direction === 'undo' ? 'history.undone' : 'history.redone',
      { label: row.label, changes: await this.describe(ctx, changes) }, vis({ label: row.label, refetch: true }));
    return this.history(ctx);
  }

  undo(ctx: Ctx) {
    return this.travel(ctx, 'undo');
  }
  redo(ctx: Ctx) {
    return this.travel(ctx, 'redo');
  }

  /**
   * What a stretch of play looked like: the state just before event `from`, and the events from
   * there to `to`. The state is rebuilt by folding the whole log from the start, the same way
   * clients fold live events, so a replay shows exactly what the game master's screen showed.
   */
  async replay(ctx: Ctx, me: User, from: number, to: number) {
    this.gm(ctx);
    const lastSeq = Number((await this.db.get('SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE campaign_id = ?', [ctx.campaignId]))!.s);
    const end = to > 0 ? Math.min(to, lastSeq) : lastSeq;
    let start: Snapshot = {
      campaign: { ...await this.campaign(ctx.campaignId, false), activeMapId: null, time: 0 }, role: 'gm', me, members: await this.members(ctx.campaignId),
      entities: [], templates: [], sessions: [], tracks: [], animations: [], tiles: [], maps: [], tokens: [], combat: EMPTY_COMBAT, log: [], lastSeq: 0,
    };
    const events: GameEvent[] = [];
    for (let after = 0; after < end;) {
      const rows = await this.db.all('SELECT * FROM events WHERE campaign_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT 1000', [ctx.campaignId, after, end]);
      if (!rows.length) break;
      for (const e of rows.map(eventFromRow)) {
        const view = viewFor(e, 'gm', ctx.userId)!;
        if (e.seq < from) start = applyEvent(start, view);
        else if (events.length < REPLAY_MAX_EVENTS) events.push(view);
      }
      after = Number(rows[rows.length - 1].seq);
    }
    return { start, events, lastSeq, truncated: events.length >= REPLAY_MAX_EVENTS };
  }

  async events(ctx: Ctx, after: number, limit: number): Promise<GameEvent[]> {
    const rows = await this.db.all('SELECT * FROM events WHERE campaign_id = ? AND seq > ? ORDER BY seq LIMIT ?', [ctx.campaignId, after, Math.min(Math.max(limit, 1), 500)]);
    return rows.map(eventFromRow).map((e) => viewFor(e, ctx.role, ctx.userId)).filter((e): e is GameEvent => !!e);
  }

  // ---- campaigns ------------------------------------------------------------------------

  private async campaignRow(id: string): Promise<any> {
    const row = await this.db.get('SELECT * FROM campaigns WHERE id = ?', [id]);
    if (!row) throw new HttpError(404, 'Campaign not found');
    return row;
  }

  async campaign(id: string, forGm: boolean): Promise<Campaign> {
    const r = await this.campaignRow(id);
    return {
      id: r.id, name: r.name, description: r.description, system: r.system, activeMapId: r.active_map_id,
      calendar: r.calendar ? JSON.parse(r.calendar) : DEFAULT_CALENDAR, time: Number(r.game_time),
      combatRules: { ...DEFAULT_COMBAT_RULES, ...(r.combat_rules ? JSON.parse(r.combat_rules) : {}) },
      progression: { ...DEFAULT_PROGRESSION, ...(r.progression ? JSON.parse(r.progression) : {}) },
      audio: r.audio ? JSON.parse(r.audio) : SILENCE,
      ...(forGm ? { inviteCode: r.invite_code } : {}),
    };
  }

  async members(campaignId: string): Promise<Member[]> {
    return await this.db.all('SELECT m.user_id AS "userId", u.username, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.campaign_id = ? ORDER BY u.username', [campaignId]) as Member[];
  }

  async listCampaigns(user: User) {
    return await this.db.all('SELECT c.id, c.name, c.description, c.system, m.role FROM campaigns c JOIN members m ON m.campaign_id = c.id WHERE m.user_id = ? ORDER BY c.created_at DESC', [user.id]);
  }

  async createCampaign(user: User, input: any): Promise<Campaign> {
    const id = newId();
    await this.db.run('INSERT INTO campaigns (id, name, description, system, invite_code, created_at) VALUES (?, ?, ?, ?, ?, ?)', [id, str(input.name, 'name', 100), str(input.description ?? '', 'description', 2000, 0),
        str(input.system ?? '', 'system', 100, 0), randomBytes(6).toString('base64url'), Date.now()]);
    await this.db.run('INSERT INTO members (campaign_id, user_id, role) VALUES (?, ?, ?)', [id, user.id, 'gm']);
    return await this.campaign(id, true);
  }

  async joinCampaign(user: User, code: unknown): Promise<Campaign> {
    const row = await this.db.get('SELECT id FROM campaigns WHERE invite_code = ?', [String(code ?? '').trim()]) as
      | { id: string } | undefined;
    if (!row) throw new HttpError(404, 'That invite code does not match any campaign');
    if (!await this.roleOf(row.id, user.id)) {
      await this.db.run('INSERT INTO members (campaign_id, user_id, role) VALUES (?, ?, ?)', [row.id, user.id, 'player']);
      await this.emit(await this.ctxForUser(row.id, user), 'member.joined', { members: await this.members(row.id) });
    }
    return await this.campaign(row.id, false);
  }

  async updateCampaign(ctx: Ctx, patch: any): Promise<Campaign> {
    this.gm(ctx);
    const before = await this.campaignRow(ctx.campaignId);
    const next = {
      name: patch.name === undefined ? before.name : str(patch.name, 'name', 100),
      description: patch.description === undefined ? before.description : str(patch.description, 'description', 2000, 0),
      system: patch.system === undefined ? before.system : str(patch.system, 'system', 100, 0),
      activeMapId: patch.activeMapId === undefined ? before.active_map_id : patch.activeMapId,
      calendar: patch.calendar === undefined ? before.calendar : JSON.stringify(calendar(patch.calendar)),
      combatRules: patch.combatRules === undefined ? before.combat_rules : JSON.stringify(rules(patch.combatRules, { ...DEFAULT_COMBAT_RULES, ...(before.combat_rules ? JSON.parse(before.combat_rules) : {}) })),
      progression: before.progression as string,
    };
    if (patch.progression !== undefined) {
      try { next.progression = JSON.stringify(parseProgression(patch.progression, { ...DEFAULT_PROGRESSION, ...(before.progression ? JSON.parse(before.progression) : {}) })); }
      catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'Invalid progression'); }
    }
    if (next.activeMapId !== null) await this.map(ctx, next.activeMapId);
    const old = before.active_map_id ? await this.map(ctx, before.active_map_id) : null;
    await this.record(ctx.campaignId, 'campaigns', ctx.campaignId);
    await this.db.run('UPDATE campaigns SET name = ?, description = ?, system = ?, active_map_id = ?, calendar = ?, combat_rules = ?, progression = ? WHERE id = ?',
      [next.name, next.description, next.system, next.activeMapId, next.calendar, next.combatRules, next.progression, ctx.campaignId]);
    await this.emit(ctx, 'campaign.updated', { campaign: await this.campaign(ctx.campaignId, true) },
      vis({ campaign: await this.campaign(ctx.campaignId, false) }));
    if (next.activeMapId !== before.active_map_id) {
      // Players only ever hold the active map, so switching maps swaps what they can see.
      if (old) await this.emit(ctx, 'map.updated', { map: old }, vis({ id: old.id, removed: true }));
      if (next.activeMapId) await this.emitMap(ctx, 'map.updated', await this.map(ctx, next.activeMapId));
      // A new map on the table brings its own ambience, or quiet.
      await this.playAmbience(ctx);
    }
    return await this.campaign(ctx.campaignId, true);
  }

  async regenerateInvite(ctx: Ctx): Promise<Campaign> {
    this.gm(ctx);
    await this.db.run('UPDATE campaigns SET invite_code = ? WHERE id = ?', [randomBytes(6).toString('base64url'), ctx.campaignId]);
    return await this.campaign(ctx.campaignId, true);
  }

  async setMemberRole(ctx: Ctx, userId: string, roleIn: unknown | null): Promise<Member[]> {
    this.gm(ctx);
    const current = await this.roleOf(ctx.campaignId, userId);
    if (!current) throw new HttpError(404, 'That person is not in this campaign');
    const role = roleIn === null ? null : oneOf(roleIn, 'role', ROLES);
    const gmCount = (await this.members(ctx.campaignId)).filter((m) => m.role === 'gm').length;
    if (current === 'gm' && role !== 'gm' && gmCount === 1) throw new HttpError(400, 'A campaign needs at least one game master');
    if (role) await this.db.run('UPDATE members SET role = ? WHERE campaign_id = ? AND user_id = ?', [role, ctx.campaignId, userId]);
    else await this.db.run('DELETE FROM members WHERE campaign_id = ? AND user_id = ?', [ctx.campaignId, userId]);
    const members = await this.members(ctx.campaignId);
    await this.emit(ctx, 'member.updated', { members, userId, role });
    return members;
  }

  async deleteCampaign(ctx: Ctx) {
    this.gm(ctx);
    await this.db.run('DELETE FROM campaigns WHERE id = ?', [ctx.campaignId]);
  }

  async snapshot(ctx: Ctx, me: User): Promise<Snapshot> {
    const isGm = ctx.role === 'gm';
    const campaign = await this.campaign(ctx.campaignId, isGm);
    const allMaps = await this.listMapsRaw(ctx.campaignId);
    const maps = isGm ? allMaps : allMaps.filter((m) => m.id === campaign.activeMapId).map(publicMap);
    const allTokens = (await this.db.all('SELECT * FROM tokens WHERE campaign_id = ?', [ctx.campaignId]) as any[]).map(tokenFromRow);
    const tokens = isGm ? allTokens : allTokens.filter((t) => this.tokenPublic(t, maps.find((m) => m.id === t.mapId), campaign.activeMapId));
    const combat = await this.combat(ctx.campaignId);
    const logRows = await this.db.all("SELECT * FROM events WHERE campaign_id = ? AND type IN ('chat.message', 'dice.rolled', 'damage.dealt') ORDER BY seq DESC LIMIT 200", [ctx.campaignId]) as any[];
    const lastSeq = (await this.db.get('SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE campaign_id = ?', [ctx.campaignId]) as { s: number }).s;
    return {
      campaign, role: ctx.role, me, members: await this.members(ctx.campaignId),
      entities: await this.listEntities(ctx), templates: await this.listTemplates(ctx), sessions: await this.listSessions(ctx),
      tracks: await this.listTracks(ctx), animations: await this.listAnimations(ctx), tiles: await this.listTiles(ctx.campaignId), maps, tokens,
      combat: isGm ? combat : publicCombat(combat),
      log: logRows.reverse().map(eventFromRow).map((e) => viewFor(e, ctx.role, ctx.userId)).filter((e): e is GameEvent => !!e),
      lastSeq,
    };
  }

  // ---- entities -------------------------------------------------------------------------

  /** A sheet by id, or by name when only one sheet has it. */
  async entityByRef(ctx: Ctx, ref: string): Promise<Entity> {
    const all = await this.listEntities(ctx);
    const named = all.filter((e) => e.name.toLowerCase() === ref.trim().toLowerCase());
    const found = all.find((e) => e.id === ref) ?? (named.length === 1 ? named[0] : undefined);
    if (!found) throw new HttpError(named.length ? 400 : 404, named.length ? `${named.length} sheets are called "${ref}". Use the id of the one you mean.` : `There is no sheet "${ref}"`);
    return found;
  }

  private async entityRaw(ctx: Ctx, id: string): Promise<Entity> {
    const row = await this.db.get('SELECT * FROM entities WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
    const entity = row ? entityFromRow(row) : null;
    // A hidden entity must look exactly like a missing one to players.
    if (!entity || (ctx.role !== 'gm' && !publicEntity(entity, ctx.userId))) throw new HttpError(404, 'Entity not found');
    return entity;
  }

  async entity(ctx: Ctx, id: string): Promise<Entity> {
    const e = await this.entityRaw(ctx, id);
    return ctx.role === 'gm' ? e : publicEntity(e, ctx.userId)!;
  }

  async listEntities(ctx: Ctx, kind?: string): Promise<Entity[]> {
    const rows = await this.db.all('SELECT * FROM entities WHERE campaign_id = ? ORDER BY kind, name', [ctx.campaignId]) as any[];
    const all = rows.map(entityFromRow).filter((e) => !kind || e.kind === kind);
    return ctx.role === 'gm' ? all : all.map((e) => publicEntity(e, ctx.userId)).filter((e): e is Entity => !!e);
  }

  /** Insert or replace a row by id. Column order comes from the object, so adding a column is a one-line change. */
  private async upsert(table: string, row: Record<string, unknown>) {
    if (table in UNDO_MAPPERS && typeof row.campaign_id === 'string') await this.record(row.campaign_id, table as UndoTable, String(row.id));
    const cols = Object.keys(row);
    await this.db.run(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
       ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`,
      Object.values(row),
    );
  }

  private saveEntity(e: Entity) {
    return this.upsert('entities', {
      id: e.id, campaign_id: e.campaignId, kind: e.kind, name: e.name, owner_id: e.ownerId, visibility: e.visibility, shared_with: JSON.stringify(e.sharedWith ?? []),
      data: JSON.stringify(e.data), body: e.body, gm_data: JSON.stringify(e.gmData ?? {}), updated_at: e.updatedAt,
    });
  }

  /** Tells each person what they may know of a sheet that was made or changed. `before` is how it was, if it existed. */
  private async emitEntity(ctx: Ctx, type: string, e: Entity, before: Entity | null) {
    const { gmData: _secret, ...open } = e;
    const pub = { entity: { ...open, sharedWith: [] } };
    const now = shownTo(e), was = before ? shownTo(before) : [];
    if (e.visibility === 'party') await this.emit(ctx, type, { entity: e }, vis(pub));
    else if (before?.visibility === 'party') {
      // It was open and no longer is: everyone drops it, then those it is still shown to get it back.
      await this.emit(ctx, type, { entity: e }, vis({ id: e.id, removed: true }));
      if (now.length) await this.emit(ctx, 'entity.shared', { id: e.id, userIds: now }, { audience: now, publicPayload: pub });
    } else await this.emit(ctx, type, { entity: e }, now.length ? { audience: now, publicPayload: pub } : vis(undefined));
    const lost = e.visibility === 'party' ? [] : was.filter((u) => !now.includes(u));
    if (lost.length) await this.emit(ctx, 'entity.unshared', { id: e.id, userIds: lost }, { audience: lost, publicPayload: { id: e.id, removed: true } });
  }

  /** The players named, as ids. Only players of this campaign can be shown a hidden sheet. */
  private async sharedWith(ctx: Ctx, input: unknown): Promise<string[]> {
    if (!Array.isArray(input) || input.length > 50) throw new HttpError(400, '"sharedWith" must be a list of players');
    const members = await this.members(ctx.campaignId);
    return [...new Set(input.map((ref) => {
      const m = members.find((x) => x.userId === ref || x.username.toLowerCase() === String(ref).toLowerCase());
      if (!m) throw new HttpError(400, `"${String(ref)}" is not a member of the campaign`);
      return m.userId;
    }))];
  }

  async createEntity(ctx: Ctx, input: any): Promise<Entity> {
    this.writer(ctx);
    const isGm = ctx.role === 'gm';
    const entity: Entity = {
      id: newId(), campaignId: ctx.campaignId,
      kind: str(input.kind ?? 'character', 'kind', 40).toLowerCase(),
      name: str(input.name, 'name', 120),
      ownerId: isGm ? (input.ownerId ?? null) : ctx.userId,
      visibility: isGm ? oneOf(input.visibility ?? 'gm', 'visibility', ['gm', 'party'] as const) : 'party',
      sharedWith: isGm && input.sharedWith !== undefined ? await this.sharedWith(ctx, input.sharedWith) : [],
      data: mergeData({}, input.data ?? {}, 'data'),
      body: str(input.body ?? '', 'body', MAX_BODY, 0),
      gmData: isGm ? mergeData({}, input.gmData ?? {}, 'gmData') : {},
      updatedAt: Date.now(),
    };
    if (entity.ownerId && !await this.roleOf(ctx.campaignId, entity.ownerId)) throw new HttpError(400, 'The owner must be a member of the campaign');
    const template = await this.templateFor(ctx.campaignId, entity.kind);
    if (template) entity.data = derive(template.fields, withDefaults(template.fields, entity.data));
    await this.saveEntity(entity);
    await this.emitEntity(ctx, 'entity.created', entity, null);
    return isGm ? entity : publicEntity(entity, ctx.userId)!;
  }

  async updateEntity(ctx: Ctx, id: string, patch: any): Promise<Entity> {
    this.writer(ctx);
    const before = await this.entityRaw(ctx, id);
    const isGm = ctx.role === 'gm';
    if (!isGm && before.ownerId !== ctx.userId) throw new HttpError(403, 'You can only edit sheets you own');
    if (!isGm && (patch.gmData !== undefined || patch.visibility !== undefined || patch.ownerId !== undefined || patch.sharedWith !== undefined))
      throw new HttpError(403, 'Only the game master can change secrets, visibility or ownership');
    const next: Entity = {
      ...before,
      name: patch.name === undefined ? before.name : str(patch.name, 'name', 120),
      kind: patch.kind === undefined ? before.kind : str(patch.kind, 'kind', 40).toLowerCase(),
      data: patch.data === undefined ? before.data : mergeData(before.data, patch.data, 'data'),
      body: patch.body === undefined ? before.body : str(patch.body, 'body', MAX_BODY, 0),
      gmData: patch.gmData === undefined ? before.gmData : mergeData(before.gmData ?? {}, patch.gmData, 'gmData'),
      visibility: patch.visibility === undefined ? before.visibility : oneOf(patch.visibility, 'visibility', ['gm', 'party'] as const),
      sharedWith: patch.sharedWith === undefined ? before.sharedWith : await this.sharedWith(ctx, patch.sharedWith),
      ownerId: patch.ownerId === undefined ? before.ownerId : patch.ownerId,
      updatedAt: Date.now(),
    };
    if (next.ownerId && !await this.roleOf(ctx.campaignId, next.ownerId)) throw new HttpError(400, 'The owner must be a member of the campaign');
    const template = await this.templateFor(ctx.campaignId, next.kind);
    if (template) next.data = derive(template.fields, next.data);
    await this.saveEntity(next);
    await this.emitEntity(ctx, 'entity.updated', next, before);
    if (next.ownerId !== before.ownerId) await this.refreshVisionFor(ctx, id);
    return isGm ? next : publicEntity(next, ctx.userId)!;
  }

  /** Whose token it is decides whether it lends its eyes to the party, so ownership changes move the view. */
  private async refreshVisionFor(ctx: Ctx, entityId: string) {
    const rows = await this.db.all<{ map_id: string }>('SELECT DISTINCT map_id FROM tokens WHERE entity_id = ?', [entityId]);
    for (const { map_id } of rows) {
      const seen = await this.refreshVision(mapFromRow(await this.db.get('SELECT * FROM maps WHERE id = ?', [map_id])));
      if (seen.changed) await this.emitMap(ctx, 'map.updated', seen.map);
    }
  }

  async deleteEntity(ctx: Ctx, id: string) {
    this.writer(ctx);
    const e = await this.entityRaw(ctx, id);
    if (ctx.role !== 'gm' && e.ownerId !== ctx.userId) throw new HttpError(403, 'You can only delete sheets you own');
    for (const t of await this.db.all<{ id: string }>('SELECT id FROM tokens WHERE entity_id = ?', [id])) await this.record(ctx.campaignId, 'tokens', t.id);
    await this.record(ctx.campaignId, 'entities', id);
    await this.db.run('UPDATE tokens SET entity_id = NULL WHERE entity_id = ?', [id]);
    await this.db.run('DELETE FROM entities WHERE id = ?', [id]);
    await this.emit(ctx, 'entity.deleted', { id }, e.visibility === 'party' ? vis({ id }) : e.sharedWith?.length ? { audience: e.sharedWith, publicPayload: { id } } : vis(undefined));
  }

  // ---- sheet templates ------------------------------------------------------------------

  async listTemplates(ctx: Ctx): Promise<Template[]> {
    return (await this.db.all('SELECT * FROM templates WHERE campaign_id = ? ORDER BY kind', [ctx.campaignId])).map(templateFromRow);
  }

  private async templateFor(campaignId: string, kind: string): Promise<Template | null> {
    const row = await this.db.get('SELECT * FROM templates WHERE campaign_id = ? AND kind = ?', [campaignId, kind]);
    return row ? templateFromRow(row) : null;
  }

  /** Creates the template for a kind of sheet, or replaces it when `id` is given. */
  async saveTemplate(ctx: Ctx, input: any, id?: string): Promise<Template> {
    this.gm(ctx);
    const before = id ? await this.db.get('SELECT * FROM templates WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]) : null;
    if (id && !before) throw new HttpError(404, 'Template not found');
    const kind = str(input.kind ?? before?.kind, 'kind', 40).toLowerCase();
    const clash = await this.templateFor(ctx.campaignId, kind);
    if (clash && clash.id !== id) throw new HttpError(409, `There is already a template for "${kind}" sheets`);
    const template: Template = {
      id: id ?? newId(), campaignId: ctx.campaignId, kind,
      name: str(input.name ?? before?.name ?? kind, 'name', 80),
      fields: templateFields(input.fields ?? (before ? JSON.parse(before.fields) : [])),
      updatedAt: Date.now(),
    };
    await this.upsert('templates', {
      id: template.id, campaign_id: template.campaignId, kind: template.kind, name: template.name,
      fields: JSON.stringify(template.fields), updated_at: template.updatedAt,
    });
    await this.emit(ctx, 'template.saved', { template });
    // Formulas may have changed: bring every sheet of this kind up to date.
    const rows = await this.db.all('SELECT * FROM entities WHERE campaign_id = ? AND kind = ?', [ctx.campaignId, kind]);
    for (const e of rows.map(entityFromRow)) {
      const data = derive(template.fields, e.data);
      if (JSON.stringify(data) === JSON.stringify(e.data)) continue;
      const next = { ...e, data, updatedAt: Date.now() };
      await this.saveEntity(next);
      await this.emitEntity(ctx, 'entity.updated', next, e);
    }
    return template;
  }

  async deleteTemplate(ctx: Ctx, id: string) {
    this.gm(ctx);
    if (!await this.db.get('SELECT id FROM templates WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId])) throw new HttpError(404, 'Template not found');
    await this.record(ctx.campaignId, 'templates', id);
    await this.db.run('DELETE FROM templates WHERE id = ?', [id]);
    await this.emit(ctx, 'template.deleted', { id });
  }

  // ---- maps -----------------------------------------------------------------------------

  private async listMapsRaw(campaignId: string): Promise<GridMap[]> {
    return (await this.db.all('SELECT * FROM maps WHERE campaign_id = ? ORDER BY name', [campaignId]) as any[]).map(mapFromRow);
  }

  private async activeMapId(campaignId: string): Promise<string | null> {
    return (await this.campaignRow(campaignId)).active_map_id;
  }

  async listMaps(ctx: Ctx): Promise<GridMap[]> {
    const maps = await this.listMapsRaw(ctx.campaignId);
    if (ctx.role === 'gm') return maps;
    const active = await this.activeMapId(ctx.campaignId);
    return maps.filter((m) => m.id === active).map(publicMap);
  }

  async map(ctx: Ctx, id: string): Promise<GridMap> {
    const row = await this.db.get('SELECT * FROM maps WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
    if (!row || (ctx.role !== 'gm' && id !== await this.activeMapId(ctx.campaignId))) throw new HttpError(404, 'Map not found');
    return ctx.role === 'gm' ? mapFromRow(row) : publicMap(mapFromRow(row));
  }

  private saveMap(m: GridMap) {
    return this.upsert('maps', {
      id: m.id, campaign_id: m.campaignId, parent_id: m.parentId, name: m.name, cols: m.cols, rows: m.rows,
      background_url: m.backgroundUrl, ambience_track_id: m.ambienceTrackId, fog_enabled: m.fogEnabled ? 1 : 0, revealed: JSON.stringify(m.revealed), walls: JSON.stringify(m.walls), edges: JSON.stringify(m.edges ?? []),
      grid_type: m.gridType, cell_units: m.cellUnits, unit_name: m.unitName, vision: m.vision ? 1 : 0, dark: m.dark ? 1 : 0, grid_shown: m.gridShown === false ? 0 : 1, view: m.view === 'iso' ? 'iso' : 'flat',
      visible: JSON.stringify(m.visible), drawings: JSON.stringify(m.drawings), tiles: JSON.stringify(m.tiles), areas: JSON.stringify(m.areas),
    });
  }

  private tokenPublic(t: Token, map: GridMap | undefined, activeMapId: string | null): boolean {
    return !!map && map.id === activeMapId && tokenVisibleToPlayers(t, map);
  }

  private async tokensOn(mapId: string): Promise<Token[]> {
    return (await this.db.all('SELECT * FROM tokens WHERE map_id = ?', [mapId]) as any[]).map(tokenFromRow);
  }

  /** Map events reach players only for the active map, and carry the tokens they may now see on it. */
  private async emitMap(ctx: Ctx, type: string, map: GridMap) {
    const active = await this.activeMapId(ctx.campaignId);
    const publicPayload = map.id === active
      ? { map: publicMap(map), tokens: (await this.tokensOn(map.id)).filter((t) => this.tokenPublic(t, map, active)) }
      : undefined;
    await this.emit(ctx, type, { map }, vis(publicPayload));
  }

  async createMap(ctx: Ctx, input: any): Promise<GridMap> {
    this.gm(ctx);
    const map: GridMap = {
      id: newId(), campaignId: ctx.campaignId, parentId: input.parentId ?? null,
      name: str(input.name, 'name', 120), cols: int(input.cols ?? 24, 'cols', 1, 200), rows: int(input.rows ?? 16, 'rows', 1, 200),
      backgroundUrl: input.backgroundUrl ? str(input.backgroundUrl, 'backgroundUrl', 2000) : null,
      ambienceTrackId: input.ambienceTrackId ? (await this.track(ctx, input.ambienceTrackId)).id : null,
      fogEnabled: !!input.fogEnabled, revealed: [], walls: [], edges: [],
      gridType: oneOf(input.gridType ?? 'square', 'gridType', GRID_TYPES),
      cellUnits: input.cellUnits === undefined ? 5 : positive(input.cellUnits, 'cellUnits'),
      unitName: str(input.unitName ?? 'ft', 'unitName', 12, 0),
      vision: !!input.vision, dark: !!input.dark, gridShown: input.gridShown !== false, view: input.view === 'iso' ? 'iso' : 'flat', visible: [],
      drawings: Array.isArray(input.drawings) ? input.drawings.slice(0, MAX_DRAWINGS).map((d: unknown) => drawing(d, null)) : [],
      tiles: {}, areas: [],
    };
    if (map.parentId) await this.map(ctx, map.parentId);
    await this.saveMap(map);
    await this.emitMap(ctx, 'map.created', map);
    if (!await this.activeMapId(ctx.campaignId)) await this.updateCampaign(ctx, { activeMapId: map.id });
    return map;
  }

  async updateMap(ctx: Ctx, id: string, patch: any): Promise<GridMap> {
    this.gm(ctx);
    const before = await this.map(ctx, id);
    const next: GridMap = {
      ...before,
      name: patch.name === undefined ? before.name : str(patch.name, 'name', 120),
      cols: patch.cols === undefined ? before.cols : int(patch.cols, 'cols', 1, 200),
      rows: patch.rows === undefined ? before.rows : int(patch.rows, 'rows', 1, 200),
      parentId: patch.parentId === undefined ? before.parentId : patch.parentId,
      backgroundUrl: patch.backgroundUrl === undefined ? before.backgroundUrl : patch.backgroundUrl ? str(patch.backgroundUrl, 'backgroundUrl', 2000) : null,
      ambienceTrackId: patch.ambienceTrackId === undefined ? before.ambienceTrackId : patch.ambienceTrackId ? (await this.track(ctx, patch.ambienceTrackId)).id : null,
      fogEnabled: patch.fogEnabled === undefined ? before.fogEnabled : !!patch.fogEnabled,
      gridType: patch.gridType === undefined ? before.gridType : oneOf(patch.gridType, 'gridType', GRID_TYPES),
      cellUnits: patch.cellUnits === undefined ? before.cellUnits : positive(patch.cellUnits, 'cellUnits'),
      unitName: patch.unitName === undefined ? before.unitName : str(patch.unitName, 'unitName', 12, 0),
      vision: patch.vision === undefined ? before.vision : !!patch.vision,
      dark: patch.dark === undefined ? before.dark : !!patch.dark,
      gridShown: patch.gridShown === undefined ? before.gridShown : !!patch.gridShown,
      view: patch.view === undefined ? before.view : patch.view === 'iso' ? 'iso' : 'flat',
    };
    if (next.parentId === id) throw new HttpError(400, 'A map cannot be its own parent');
    if (next.parentId) await this.map(ctx, next.parentId);
    const saved = await this.commitMap(ctx, next);
    // Changing the ambience of the map on the table is heard straight away.
    if (next.ambienceTrackId !== before.ambienceTrackId && id === await this.activeMapId(ctx.campaignId)) await this.playAmbience(ctx);
    return saved;
  }

  /** Adds or removes thin walls: "x,y,n" for the top edge of a cell, "x,y,w" for its left edge. */
  async setEdges(ctx: Ctx, id: string, edgesIn: unknown, on: boolean): Promise<GridMap> {
    this.gm(ctx);
    const map = await this.map(ctx, id);
    if (!Array.isArray(edgesIn) || edgesIn.length > 40_000) throw new HttpError(400, '"edges" must be a list like ["3,4,n", "3,4,w"]');
    if (map.gridType !== 'square') throw new HttpError(400, 'Thin walls need a square grid');
    const set = new Set(map.edges ?? []);
    for (const edge of edgesIn) {
      if (!parseEdge(map, edge)) continue;
      if (on) set.add(edge as string);
      else set.delete(edge as string);
    }
    return await this.commitMap(ctx, { ...map, edges: [...set] });
  }

  /** Adds or removes cells from a map layer: 'revealed' (fog of war) or 'walls'. */
  async setCells(ctx: Ctx, id: string, layerIn: unknown, cellsIn: unknown, on: boolean): Promise<GridMap> {
    this.gm(ctx);
    const layer = oneOf(layerIn, 'layer', ['revealed', 'walls'] as const);
    const map = await this.map(ctx, id);
    if (!Array.isArray(cellsIn) || cellsIn.length > 40_000) throw new HttpError(400, '"cells" must be a list of [x, y] pairs');
    const set = new Set(map[layer]);
    for (const cell of cellsIn) {
      const [x, y] = typeof cell === 'string' ? cell.split(',').map(Number) : (cell as number[]);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x! < 0 || y! < 0 || x! >= map.cols || y! >= map.rows) continue;
      if (on) set.add(cellKey(x!, y!));
      else set.delete(cellKey(x!, y!));
    }
    const next = { ...map, [layer]: [...set] };
    return await this.commitMap(ctx, next);
  }

  /** Saves a map after recomputing what the party sees, and tells everyone. */
  private async commitMap(ctx: Ctx, map: GridMap): Promise<GridMap> {
    const next = (await this.withVision(map)).map;
    await this.saveMap(next);
    await this.emitMap(ctx, 'map.updated', next);
    return next;
  }

  /**
   * Recomputes `visible` from the party's tokens. Vision is shared: every player sees what any
   * player-owned token sees, which keeps one public view of the map for all players. Cells that
   * have been seen stay explored (`revealed`) after the party moves on.
   */
  private async withVision(map: GridMap): Promise<{ map: GridMap; changed: boolean }> {
    if (!map.vision) return { map: map.visible.length ? { ...map, visible: [] } : map, changed: map.visible.length > 0 };
    const all = await this.tokensOn(map.id);
    const partyIds = new Set((await this.db.all<{ id: string }>(
      `SELECT t.id FROM tokens t JOIN entities e ON e.id = t.entity_id
       JOIN members m ON m.user_id = e.owner_id AND m.campaign_id = t.campaign_id
       WHERE t.map_id = ? AND m.role = 'player'`, [map.id])).map((r) => r.id));
    const sight = { ...map, walls: blockedCells(map, await this.listTiles(map.campaignId), 'blocksSight') };
    const visible = [...partyVision(sight, all.filter((t) => partyIds.has(t.id)), all)];
    const explored = new Set(map.revealed);
    const before = explored.size;
    for (const k of visible) explored.add(k);
    const same = visible.length === map.visible.length && visible.every((k, i) => k === map.visible[i]);
    const changed = !same || explored.size !== before;
    return { map: changed ? { ...map, visible, revealed: [...explored] } : map, changed };
  }

  /** After a token change: update vision, and return the map to judge token visibility against. */
  private async refreshVision(map: GridMap): Promise<{ map: GridMap; changed: boolean }> {
    const result = await this.withVision(map);
    if (result.changed) await this.saveMap(result.map);
    return result;
  }

  async addDrawing(ctx: Ctx, mapId: string, input: unknown): Promise<Drawing> {
    this.writer(ctx);
    const map = await this.mapRaw(ctx, mapId);
    if (map.drawings.length >= MAX_DRAWINGS) throw new HttpError(400, `A map can hold ${MAX_DRAWINGS} drawings. Erase some first.`);
    const d = drawing(input, ctx.userId);
    const next = { ...map, drawings: [...map.drawings, d] };
    await this.saveMap(next);
    await this.emitMap(ctx, 'map.updated', next);
    return d;
  }

  /** Removes one drawing, or all of them when `drawingId` is null. Players can erase only their own. */
  async removeDrawing(ctx: Ctx, mapId: string, drawingId: string | null) {
    this.writer(ctx);
    const map = await this.mapRaw(ctx, mapId);
    const mine = (d: Drawing) => ctx.role === 'gm' || (!!ctx.userId && d.authorId === ctx.userId);
    const target = map.drawings.filter((d) => (drawingId === null || d.id === drawingId) && mine(d));
    if (drawingId !== null && !target.length) throw new HttpError(404, 'Drawing not found');
    const gone = new Set(target.map((d) => d.id));
    const next = { ...map, drawings: map.drawings.filter((d) => !gone.has(d.id)) };
    await this.saveMap(next);
    await this.emitMap(ctx, 'map.updated', next);
  }

  /** The stored map, for members who may see it. Unlike map(), nothing is filtered out. */
  private async mapRaw(ctx: Ctx, id: string): Promise<GridMap> {
    await this.map(ctx, id);
    return mapFromRow(await this.db.get('SELECT * FROM maps WHERE id = ?', [id]));
  }

  async mapDistance(ctx: Ctx, id: string, a: unknown, b: unknown) {
    const map = await this.map(ctx, id);
    const steps = cellDistance(map.gridType, cell(a), cell(b));
    return { cells: steps, distance: steps * map.cellUnits, unit: map.unitName };
  }

  async mapLineOfSight(ctx: Ctx, id: string, a: unknown, b: unknown): Promise<boolean> {
    // Players (and their scripts) reason only about the walls they have uncovered.
    const map = ctx.role === 'gm' ? await this.mapRaw(ctx, id) : await this.map(ctx, id);
    return lineOfSight({ ...map, walls: blockedCells(map, await this.listTiles(ctx.campaignId), 'blocksSight') }, cell(a), cell(b));
  }

  async deleteMap(ctx: Ctx, id: string) {
    this.gm(ctx);
    await this.map(ctx, id);
    const wasActive = await this.activeMapId(ctx.campaignId) === id;
    // Deleting a map takes its tokens with it and orphans its child maps: remember all of them.
    for (const t of await this.db.all<{ id: string }>('SELECT id FROM tokens WHERE map_id = ?', [id])) await this.record(ctx.campaignId, 'tokens', t.id);
    for (const m of await this.db.all<{ id: string }>('SELECT id FROM maps WHERE parent_id = ?', [id])) await this.record(ctx.campaignId, 'maps', m.id);
    await this.record(ctx.campaignId, 'campaigns', ctx.campaignId);
    await this.record(ctx.campaignId, 'maps', id);
    if (wasActive) await this.db.run('UPDATE campaigns SET active_map_id = NULL WHERE id = ?', [ctx.campaignId]);
    await this.db.run('UPDATE maps SET parent_id = NULL WHERE parent_id = ?', [id]);
    await this.db.run('DELETE FROM maps WHERE id = ?', [id]);
    await this.emit(ctx, 'map.deleted', { id }, wasActive ? vis({ id }) : vis(undefined));
    if (wasActive)
      await this.emit(ctx, 'campaign.updated', { campaign: await this.campaign(ctx.campaignId, true) }, vis({ campaign: await this.campaign(ctx.campaignId, false) }));
  }

  // ---- tiles ----------------------------------------------------------------------------

  async listTiles(campaignId: string): Promise<Tile[]> {
    return (await this.db.all('SELECT * FROM tiles WHERE campaign_id = ? ORDER BY name', [campaignId]) as any[]).map(tileFromRow);
  }

  /** Finds a tile by id or, failing that, by name (ignoring case). */
  async tile(ctx: Ctx, ref: unknown): Promise<Tile> {
    const wanted = str(ref, 'tile', 120);
    const all = await this.listTiles(ctx.campaignId);
    const found = all.find((t) => t.id === wanted) ?? all.find((t) => t.name.toLowerCase() === wanted.toLowerCase());
    if (!found) throw new HttpError(404, `There is no tile called "${wanted}"`);
    return found;
  }

  /** `requireImage` checks that an asset is an image of this campaign; it lives with the uploads. */
  async saveTile(ctx: Ctx, input: any, id?: string, requireImage?: (assetId: string) => Promise<unknown>): Promise<Tile> {
    this.gm(ctx);
    const before = id ? await this.tile(ctx, id) : null;
    const given = obj(input, 'tile');
    const pick = <T>(key: string, fallback: T, read: (v: unknown) => T): T => (given[key] !== undefined ? read(given[key]) : before ? (before as any)[key] : fallback);
    const assetId = pick<string | null>('assetId', null, (v) => (v ? str(v, 'assetId', 64) : null));
    if (assetId && assetId !== before?.assetId) await requireImage?.(assetId);
    const tile: Tile = {
      id: before?.id ?? newId(), campaignId: ctx.campaignId, assetId, imageUrl: assetId ? `/api/assets/${assetId}` : null,
      name: pick('name', '', (v) => str(v, 'name', 60)),
      color: pick('color', '#6b6f76', (v) => {
        if (typeof v !== 'string' || !HEX_COLOR.test(v)) throw new HttpError(400, '"color" must be written like #6b6f76');
        return v.toLowerCase();
      }),
      blocksSight: pick('blocksSight', false, (v) => !!v),
      blocksMove: pick('blocksMove', false, (v) => !!v),
    };
    const all = await this.listTiles(ctx.campaignId);
    // Areas and scripts refer to tiles by name, so names are unique.
    if (all.some((t) => t.id !== tile.id && t.name.toLowerCase() === tile.name.toLowerCase())) throw new HttpError(400, `There is already a tile called "${tile.name}"`);
    if (!before && all.length >= MAX_TILES) throw new HttpError(400, `A campaign can hold ${MAX_TILES} tiles. Delete some first.`);
    await this.upsert('tiles', {
      id: tile.id, campaign_id: tile.campaignId, name: tile.name, color: tile.color, asset_id: tile.assetId,
      blocks_sight: tile.blocksSight ? 1 : 0, blocks_move: tile.blocksMove ? 1 : 0, created_at: Date.now(),
    });
    await this.emit(ctx, 'tile.saved', { tile });
    // A tile that starts or stops blocking sight changes what the party sees wherever it is painted.
    if (before && before.blocksSight !== tile.blocksSight)
      for (const m of await this.listMapsRaw(ctx.campaignId)) if (Object.values(m.tiles).includes(tile.id)) await this.commitMap(ctx, m);
    return tile;
  }

  /** Adds the starter set, skipping names that are taken. */
  async addStarterTiles(ctx: Ctx): Promise<Tile[]> {
    this.gm(ctx);
    const have = new Set((await this.listTiles(ctx.campaignId)).map((t) => t.name.toLowerCase()));
    for (const t of STARTER_TILES) if (!have.has(t.name.toLowerCase())) await this.saveTile(ctx, t);
    return await this.listTiles(ctx.campaignId);
  }

  async deleteTile(ctx: Ctx, id: string) {
    this.gm(ctx);
    const tile = await this.tile(ctx, id);
    for (const m of await this.listMapsRaw(ctx.campaignId)) {
      if (!Object.values(m.tiles).includes(tile.id)) continue;
      await this.commitMap(ctx, { ...m, tiles: Object.fromEntries(Object.entries(m.tiles).filter(([, t]) => t !== tile.id)) });
    }
    await this.db.run('DELETE FROM tiles WHERE id = ?', [tile.id]);
    await this.emit(ctx, 'tile.deleted', { id: tile.id });
  }

  /** Paints a tile onto cells of a map, or clears them when `tileRef` is null or ''. */
  async paintTiles(ctx: Ctx, mapId: string, tileRef: unknown, cellsIn: unknown): Promise<GridMap> {
    this.gm(ctx);
    const map = await this.map(ctx, mapId);
    const tile = tileRef === null || tileRef === undefined || tileRef === '' ? null : await this.tile(ctx, tileRef);
    if (!Array.isArray(cellsIn) || cellsIn.length > 40_000) throw new HttpError(400, '"cells" must be a list of [x, y] pairs');
    const tiles = { ...map.tiles };
    for (const c of cellsIn) {
      const [x, y] = typeof c === 'string' ? c.split(',').map(Number) : (c as number[]);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x! < 0 || y! < 0 || x! >= map.cols || y! >= map.rows) continue;
      if (tile) tiles[cellKey(x!, y!)] = tile.id;
      else delete tiles[cellKey(x!, y!)];
    }
    return await this.commitMap(ctx, { ...map, tiles });
  }

  /** Replaces every painted tile on a map. For imports and sync. Unknown tile ids are dropped. */
  async setTileMap(ctx: Ctx, mapId: string, input: unknown, ids?: Map<string, string>): Promise<GridMap> {
    this.gm(ctx);
    const map = await this.map(ctx, mapId);
    const known = new Set((await this.listTiles(ctx.campaignId)).map((t) => t.id));
    const tiles: Record<string, string> = {};
    for (const [key, raw] of Object.entries(obj(input ?? {}, 'tiles'))) {
      const [x, y] = key.split(',').map(Number);
      const id = ids ? ids.get(String(raw)) : String(raw);
      if (id && known.has(id) && Number.isInteger(x) && Number.isInteger(y) && x! >= 0 && y! >= 0 && x! < map.cols && y! < map.rows) tiles[cellKey(x!, y!)] = id;
    }
    return await this.commitMap(ctx, { ...map, tiles });
  }

  // ---- areas ----------------------------------------------------------------------------

  private readArea(input: unknown, before: Area | null, map: GridMap): Area {
    try {
      return parseArea(input, before, before?.id ?? newId(), map.cols, map.rows);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  }

  /** Finds an area on a map by id or name. Game masters only: players never look areas up. */
  private areaOn(map: GridMap, ref: unknown): Area {
    const wanted = str(ref, 'area', 120);
    const found = map.areas.find((a) => a.id === wanted) ?? map.areas.find((a) => a.name.toLowerCase() === wanted.toLowerCase());
    if (!found) throw new HttpError(404, `There is no area called "${wanted}" on ${map.name}`);
    return found;
  }

  async listAreas(ctx: Ctx, mapId: string): Promise<Area[]> {
    return (await this.map(ctx, mapId)).areas;
  }

  async saveArea(ctx: Ctx, mapId: string, input: unknown, ref?: string): Promise<Area> {
    this.gm(ctx);
    const map = await this.map(ctx, mapId);
    const before = ref ? this.areaOn(map, ref) : null;
    const area = this.readArea(input, before, map);
    if (map.areas.some((a) => a.id !== area.id && a.name.toLowerCase() === area.name.toLowerCase())) throw new HttpError(400, `This map already has an area called "${area.name}"`);
    if (!before && map.areas.length >= MAX_AREAS) throw new HttpError(400, `A map can hold ${MAX_AREAS} areas. Delete some first.`);
    const next = { ...map, areas: before ? map.areas.map((a) => (a.id === area.id ? area : a)) : [...map.areas, area] };
    await this.saveMap(next);
    await this.emitMap(ctx, 'map.updated', next);
    return area;
  }

  /** Replaces every area on a map. For imports and sync. */
  async setAreas(ctx: Ctx, mapId: string, input: unknown): Promise<GridMap> {
    this.gm(ctx);
    const map = await this.map(ctx, mapId);
    if (!Array.isArray(input) || input.length > MAX_AREAS) throw new HttpError(400, `"areas" must be a list of at most ${MAX_AREAS} areas`);
    const areas: Area[] = [];
    for (const raw of input) {
      const area = this.readArea(raw, null, map);
      const id = typeof raw?.id === 'string' && /^[\w-]{6,40}$/.test(raw.id) && !areas.some((a) => a.id === raw.id) ? raw.id : area.id;
      if (!areas.some((a) => a.name.toLowerCase() === area.name.toLowerCase())) areas.push({ ...area, id });
    }
    const next = { ...map, areas };
    await this.saveMap(next);
    await this.emitMap(ctx, 'map.updated', next);
    return next;
  }

  async deleteArea(ctx: Ctx, mapId: string, ref: string) {
    this.gm(ctx);
    const map = await this.map(ctx, mapId);
    const area = this.areaOn(map, ref);
    const next = { ...map, areas: map.areas.filter((a) => a.id !== area.id) };
    await this.saveMap(next);
    await this.emitMap(ctx, 'map.updated', next);
  }

  /** Lets an area's once-only actions happen again. */
  async resetArea(ctx: Ctx, mapId: string, ref: string): Promise<Area> {
    this.gm(ctx);
    const map = await this.map(ctx, mapId);
    const area = this.areaOn(map, ref);
    return await this.saveArea(ctx, mapId, { actions: area.actions.map((a) => ({ ...a, done: false })) }, area.id);
  }

  /** Someone clicks an area: a lever, a door, a chest. */
  async clickArea(ctx: Ctx, mapId: string, ref: string) {
    this.writer(ctx);
    const isGm = ctx.role === 'gm';
    // map() makes sure a player is asking about the map on the table.
    await this.map(ctx, mapId);
    const map = mapFromRow(await this.db.get('SELECT * FROM maps WHERE id = ?', [mapId]));
    const area = map.areas.find((a) => a.id === ref) ?? (isGm ? this.areaOn(map, ref) : undefined);
    if (!area || (!isGm && !(area.shown && area.clickable))) throw new HttpError(404, 'There is nothing to click there');
    // Whoever clicks acts through their nearest token, if they have one on the map.
    const mine = ctx.userId
      ? (await this.db.all('SELECT t.* FROM tokens t JOIN entities e ON e.id = t.entity_id WHERE t.map_id = ? AND e.owner_id = ?', [mapId, ctx.userId]) as any[]).map(tokenFromRow)
      : [];
    const nearest = mine.map((t) => ({ t, d: distanceToArea(map.gridType, area, t) })).sort((a, b) => a.d - b.d)[0];
    if (!isGm && area.reach > 0 && (!nearest || nearest.d > area.reach))
      throw new HttpError(400, `Move one of your tokens within ${area.reach} ${area.reach === 1 ? 'cell' : 'cells'} of ${area.name} to use it`);
    await this.trip(ctx, map, area, 'click', nearest?.t ?? null, true);
    return { area: isGm ? area : publicArea(area), tokenId: nearest?.t.id ?? null };
  }

  /** A token moved: tell every area it walked out of or into. */
  private async crossAreas(ctx: Ctx, map: GridMap, before: Token, after: Token) {
    if (!map.areas.length) return;
    const was = areasAt(map, before.x, before.y), now = areasAt(map, after.x, after.y);
    const left = was.filter((a) => !now.some((b) => b.id === a.id)), entered = now.filter((a) => !was.some((b) => b.id === a.id));
    if (!left.length && !entered.length) return;
    const party = !!after.entityId && !!await this.db.get(
      "SELECT 1 AS yes FROM entities e JOIN members m ON m.user_id = e.owner_id AND m.campaign_id = e.campaign_id WHERE e.id = ? AND m.role = 'player'", [after.entityId]);
    for (const a of left) await this.trip(ctx, map, a, 'leave', after, party);
    for (const a of entered) await this.trip(ctx, map, a, 'enter', after, party);
  }

  /**
   * An area was entered, left or clicked. Scripts hear about it first, then the area's own
   * actions run with game master authority, in order. An action that cannot run (a track that
   * was deleted, say) is reported to the game master and does not stop the rest.
   */
  private async trip(ctx: Ctx, map: GridMap, area: Area, on: Trigger, token: Token | null, party: boolean) {
    const type = { enter: 'area.entered', leave: 'area.left', click: 'area.clicked' }[on];
    const active = await this.activeMapId(ctx.campaignId);
    const payload = { area, mapId: map.id, token, party, by: ctx.userId };
    const open = area.shown && map.id === active && (!token || this.tokenPublic(token, map, active));
    await this.emit(ctx, type, payload, vis(open ? { ...payload, area: publicArea(area) } : undefined));
    if (on !== 'click' && area.trips === 'party' && !party) return;

    const sys: Ctx = { ...ctx, role: 'gm', actor: { type: 'system', id: `area:${area.id}`, name: area.name } };
    const fired: number[] = [];
    for (const [i, action] of area.actions.entries()) {
      if (action.on !== on || (action.once && action.done)) continue;
      fired.push(i);
      try {
        await this.act(sys, map, area, action, token);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        await this.emit(sys, 'chat.message', { text: `Could not ${on === 'click' ? 'answer the click' : `react to ${token?.label ?? 'a token'}`}: ${err.message}` }, { audience: 'gm' });
      }
    }
    const spent = fired.filter((i) => area.actions[i]!.once);
    if (!spent.length) return;
    // The actions may have changed the map (lifted fog, swapped tiles), so start from what is stored now.
    const fresh = mapFromRow(await this.db.get('SELECT * FROM maps WHERE id = ?', [map.id]));
    const next = { ...fresh, areas: fresh.areas.map((a) => (a.id === area.id ? { ...a, actions: a.actions.map((x, i) => (spent.includes(i) ? { ...x, done: true } : x)) } : a)) };
    await this.saveMap(next);
    await this.emitMap(sys, 'map.updated', next);
  }

  private async act(sys: Ctx, map: GridMap, area: Area, action: AreaAction, token: Token | null) {
    const text = () => fillText(action.value, { token: token?.label, area: area.name });
    switch (action.do) {
      case 'message': return void await this.emit(sys, 'chat.message', { text: str(text(), 'value', 2000) });
      case 'whisper': return void await this.emit(sys, 'chat.message', { text: str(text(), 'value', 2000) }, { audience: 'gm' });
      case 'music': return void await this.playTrack(sys, action.value);
      case 'ambience': return void await this.playAmbience(sys);
      case 'sound': return void await this.playEffect(sys, action.value);
      case 'animation': return void await this.playAnimation(sys, action.value, { mapId: map.id, from: token ? token.id : areaCentre(area) });
      case 'reveal': return void await this.setCells(sys, map.id, 'revealed', area.cells, true);
      case 'tile': return void await this.paintTiles(sys, map.id, action.value, area.cells);
      // The page is opened by whoever clicks the area's name; there is nothing for the server to do.
      case 'page': return;
      case 'travel': {
        // Floors of one place are maps of their own, and stairs carry a token from one to the next.
        if (!token) throw new HttpError(400, 'Only a token can be taken to another map, so use "when a token enters"');
        const [, name = '', atX, atY] = /^(.*?)(?:\s+at\s+(\d+)\s*,\s*(\d+))?$/i.exec(action.value.trim()) ?? [];
        const dest = (await this.listMapsRaw(sys.campaignId)).find((m) => m.name.toLowerCase() === name.trim().toLowerCase());
        if (!dest) throw new HttpError(400, `There is no map called "${name.trim()}"`);
        if (dest.id === map.id) return;
        const active = await this.activeMapId(sys.campaignId);
        const wasVisible = this.tokenPublic(token, map, active);
        const arrived: Token = { ...token, mapId: dest.id, x: Math.min(dest.cols - 1, atX === undefined ? token.x : Number(atX)), y: Math.min(dest.rows - 1, atY === undefined ? token.y : Number(atY)) };
        await this.record(sys.campaignId, 'tokens', token.id);
        await this.saveToken(arrived);
        // When a player's character takes the stairs from the map on the table, the table follows it.
        const owned = token.entityId ? !!(await this.db.get('SELECT owner_id FROM entities WHERE id = ?', [token.entityId]) as { owner_id: string | null } | undefined)?.owner_id : false;
        if (owned && map.id === active) await this.updateCampaign(sys, { activeMapId: dest.id });
        const left = await this.refreshVision(map);
        const seen = await this.refreshVision(dest);
        await this.emitToken(sys, 'token.updated', arrived, seen.map, wasVisible);
        if (left.changed) await this.emitMap(sys, 'map.updated', left.map);
        if (seen.changed) await this.emitMap(sys, 'map.updated', seen.map);
        return;
      }
      case 'command': {
        const [name = '', ...args] = action.value.trim().replace(/^!/, '').split(/\s+/);
        if (!name || !await this.commandHook?.(sys, name.toLowerCase(), args)) throw new HttpError(400, `No script provides the command "!${name}"`);
      }
    }
  }

  // ---- tokens ---------------------------------------------------------------------------

  private async tokenRaw(ctx: Ctx, id: string): Promise<{ token: Token; map: GridMap; visible: boolean }> {
    const row = await this.db.get('SELECT * FROM tokens WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
    if (!row) throw new HttpError(404, 'Token not found');
    const token = tokenFromRow(row);
    const map = mapFromRow(await this.db.get('SELECT * FROM maps WHERE id = ?', [token.mapId]));
    const visible = this.tokenPublic(token, map, await this.activeMapId(ctx.campaignId));
    if (ctx.role !== 'gm' && !visible) throw new HttpError(404, 'Token not found');
    return { token, map, visible };
  }

  async token(ctx: Ctx, id: string): Promise<Token> {
    return (await this.tokenRaw(ctx, id)).token;
  }

  async listTokens(ctx: Ctx, mapId?: string): Promise<Token[]> {
    const active = await this.activeMapId(ctx.campaignId);
    const maps = new Map((await this.listMapsRaw(ctx.campaignId)).map((m) => [m.id, m]));
    const all = (await this.db.all('SELECT * FROM tokens WHERE campaign_id = ?', [ctx.campaignId]) as any[]).map(tokenFromRow);
    return all.filter((t) => (!mapId || t.mapId === mapId) && (ctx.role === 'gm' || this.tokenPublic(t, maps.get(t.mapId), active)));
  }

  private saveToken(t: Token) {
    return this.upsert('tokens', {
      id: t.id, campaign_id: t.campaignId, map_id: t.mapId, entity_id: t.entityId, label: t.label,
      x: t.x, y: t.y, size: t.size, color: t.color, hidden: t.hidden ? 1 : 0,
      image_url: t.imageUrl, sight: t.sight, light: t.light, darkvision: t.darkvision, motion: JSON.stringify(t.motion),
    });
  }

  private async emitToken(ctx: Ctx, type: string, token: Token, map: GridMap, wasVisible: boolean, extra: object = {}) {
    const visible = this.tokenPublic(token, map, await this.activeMapId(ctx.campaignId));
    await this.emit(ctx, type, { token, ...extra },
      visible ? vis({ token, ...extra }) : wasVisible ? vis({ id: token.id, removed: true }) : vis(undefined));
  }

  async createToken(ctx: Ctx, input: any): Promise<Token> {
    this.gm(ctx);
    const map = await this.map(ctx, str(input.mapId, 'mapId', 40));
    const token: Token = {
      id: newId(), campaignId: ctx.campaignId, mapId: map.id, entityId: input.entityId ?? null,
      label: str(input.label, 'label', 60), x: int(input.x ?? 0, 'x', 0, map.cols - 1), y: int(input.y ?? 0, 'y', 0, map.rows - 1),
      size: int(input.size ?? 1, 'size', 1, 8), color: str(input.color ?? '#3d5a80', 'color', 30), hidden: !!input.hidden,
      imageUrl: input.imageUrl ? str(input.imageUrl, 'imageUrl', 2000) : null,
      sight: int(input.sight ?? 0, 'sight', 0, 200), light: int(input.light ?? 0, 'light', 0, 200),
      darkvision: int(input.darkvision ?? 0, 'darkvision', 0, 200),
      motion: motion(input.motion),
    };
    if (token.entityId) await this.entityRaw(ctx, token.entityId);
    await this.saveToken(token);
    const seen = await this.refreshVision(map);
    await this.emitToken(ctx, 'token.created', token, seen.map, false);
    if (seen.changed) await this.emitMap(ctx, 'map.updated', seen.map);
    return token;
  }

  async updateToken(ctx: Ctx, id: string, patch: any): Promise<Token> {
    this.writer(ctx);
    const { token: before, map, visible } = await this.tokenRaw(ctx, id);
    const isGm = ctx.role === 'gm';
    const moveOnly = Object.keys(patch).every((k) => k === 'x' || k === 'y');
    // A player may also choose how their own character moves.
    const ownersOnly = Object.keys(patch).every((k) => k === 'x' || k === 'y' || k === 'motion');
    if (!isGm) {
      const owner = before.entityId
        ? (await this.db.get('SELECT owner_id FROM entities WHERE id = ?', [before.entityId]) as { owner_id: string | null } | undefined)?.owner_id
        : null;
      if (!ownersOnly || !owner || owner !== ctx.userId) throw new HttpError(403, 'You can only move tokens for sheets you own');
    }
    const want = { x: patch.x === undefined ? before.x : int(patch.x, 'x', 0, map.cols - 1), y: patch.y === undefined ? before.y : int(patch.y, 'y', 0, map.rows - 1) };
    if (want.x !== before.x || want.y !== before.y) {
      const to = (await this.rule(ctx, 'move', { to: want, from: { x: before.x, y: before.y }, token: { id: before.id, label: before.label, size: before.size }, map: { id: map.id, name: map.name }, ...(await this.ruleSheet(ctx.campaignId, before.entityId)) })).to;
      if (to) Object.assign(want, { x: Math.max(0, Math.min(map.cols - 1, to.x)), y: Math.max(0, Math.min(map.rows - 1, to.y)) });
    }
    const next: Token = {
      ...before,
      x: want.x,
      y: want.y,
      label: patch.label === undefined ? before.label : str(patch.label, 'label', 60),
      size: patch.size === undefined ? before.size : int(patch.size, 'size', 1, 8),
      color: patch.color === undefined ? before.color : str(patch.color, 'color', 30),
      hidden: patch.hidden === undefined ? before.hidden : !!patch.hidden,
      entityId: patch.entityId === undefined ? before.entityId : patch.entityId,
      imageUrl: patch.imageUrl === undefined ? before.imageUrl : patch.imageUrl ? str(patch.imageUrl, 'imageUrl', 2000) : null,
      sight: patch.sight === undefined ? before.sight : int(patch.sight, 'sight', 0, 200),
      light: patch.light === undefined ? before.light : int(patch.light, 'light', 0, 200),
      darkvision: patch.darkvision === undefined ? before.darkvision : int(patch.darkvision, 'darkvision', 0, 200),
      motion: patch.motion === undefined ? before.motion : motion(patch.motion),
    };
    if (!isGm && (next.x !== before.x || next.y !== before.y)) {
      // A player's token goes only where it could walk: not into a wall, and not past one.
      const blocked = new Set(blockedCells(map, await this.listTiles(ctx.campaignId), 'blocksMove'));
      if (blocked.has(cellKey(next.x, next.y)) || !reachable(map, { x: before.x, y: before.y }, blocked).has(cellKey(next.x, next.y))) throw new HttpError(400, 'A wall is in the way');
    }
    if (next.entityId && next.entityId !== before.entityId) await this.entityRaw(ctx, next.entityId);
    await this.saveToken(next);
    const moved = next.x !== before.x || next.y !== before.y;
    const seen = await this.refreshVision(map);
    await this.emitToken(ctx, moved && moveOnly ? 'token.moved' : 'token.updated', next, seen.map, visible,
      moved ? { from: { x: before.x, y: before.y } } : {});
    if (seen.changed) await this.emitMap(ctx, 'map.updated', seen.map);
    if (moved) await this.crossAreas(ctx, seen.map, before, next);
    return next;
  }

  async deleteToken(ctx: Ctx, id: string) {
    this.gm(ctx);
    const { visible, map } = await this.tokenRaw(ctx, id);
    await this.record(ctx.campaignId, 'tokens', id);
    await this.db.run('DELETE FROM tokens WHERE id = ?', [id]);
    await this.emit(ctx, 'token.deleted', { id }, visible ? vis({ id }) : vis(undefined));
    const seen = await this.refreshVision(map);
    if (seen.changed) await this.emitMap(ctx, 'map.updated', seen.map);
  }

  // ---- combat ---------------------------------------------------------------------------

  async combat(campaignId: string): Promise<Combat> {
    return JSON.parse((await this.campaignRow(campaignId)).combat);
  }

  async viewCombat(ctx: Ctx): Promise<Combat> {
    const c = await this.combat(ctx.campaignId);
    return ctx.role === 'gm' ? c : publicCombat(c);
  }

  private async saveCombat(ctx: Ctx, combat: Combat, type: string, extra: (c: Combat) => object = () => ({})) {
    await this.record(ctx.campaignId, 'campaigns', ctx.campaignId);
    await this.db.run('UPDATE campaigns SET combat = ? WHERE id = ?', [JSON.stringify(combat), ctx.campaignId]);
    const pub = publicCombat(combat);
    await this.emit(ctx, type, { combat, ...extra(combat) }, vis({ combat: pub, ...extra(pub) }));
  }

  private combatants(input: unknown): Combatant[] {
    if (!Array.isArray(input) || input.length > 200) throw new HttpError(400, '"combatants" must be a list');
    return input
      .map((c: any): Combatant => ({
        id: typeof c.id === 'string' ? c.id : newId(), name: str(c.name, 'combatant name', 80),
        initiative: num(c.initiative ?? 0, 'initiative'), tokenId: c.tokenId ?? null, entityId: c.entityId ?? null, hidden: !!c.hidden,
      }))
      .sort((a, b) => b.initiative - a.initiative);
  }

  private current = (c: Combat) => ({ combatant: c.combatants.find((x) => x.id === c.currentId) ?? null });

  async startCombat(ctx: Ctx, input: any): Promise<Combat> {
    this.gm(ctx);
    let combatants = this.combatants(input.combatants ?? []);
    // "roll" gives every combatant with a sheet a d20 plus the sheet's initiative field. The rest keep what they were given.
    if (input.roll) {
      const field = (await this.campaign(ctx.campaignId, false)).combatRules.initiative;
      const sheets = new Map((await this.db.all('SELECT * FROM entities WHERE campaign_id = ?', [ctx.campaignId])).map((r) => { const e = entityFromRow(r); return [e.id, e] as const; }));
      combatants = combatants.map((c) => {
        const sheet = c.entityId ? sheets.get(c.entityId) : undefined;
        if (!sheet) return c;
        const bonus = field ? sheet.data[field] : 0;
        return { ...c, initiative: rollDice('1d20').total + (typeof bonus === 'number' ? bonus : 0) };
      });
    }
    if (this.ruleHook) {
      const ruled: typeof combatants = [];
      for (const c of combatants) ruled.push({ ...c, initiative: (await this.rule(ctx, 'initiative', { value: c.initiative, name: c.name, rolled: !!input.roll, ...(await this.ruleSheet(ctx.campaignId, c.entityId)) })).value ?? c.initiative });
      combatants = ruled;
    }
    if (input.roll || this.ruleHook) combatants = [...combatants].sort((a, b) => b.initiative - a.initiative);
    const combat: Combat = { active: true, round: 1, currentId: combatants[0]?.id ?? null, combatants };
    await this.saveCombat(ctx, combat, 'combat.started');
    if (combat.currentId) await this.emitTurn(ctx, combat);
    return combat;
  }

  /** Replaces the combatant list mid-fight (reinforcements, deaths, re-rolled initiative). */
  async updateCombat(ctx: Ctx, input: any): Promise<Combat> {
    this.gm(ctx);
    const before = await this.combat(ctx.campaignId);
    if (!before.active) throw new HttpError(400, 'No combat is running');
    const combatants = this.combatants(input.combatants ?? []);
    const currentId = combatants.some((c) => c.id === before.currentId) ? before.currentId : (combatants[0]?.id ?? null);
    const combat = { ...before, combatants, currentId };
    await this.saveCombat(ctx, combat, 'combat.updated');
    return combat;
  }

  /** Writes fields of a sheet on the table's behalf, whoever set it off, and tells everyone who may see the sheet. */
  private async saveEntityData(ctx: Ctx, id: string, data: Record<string, unknown>) {
    const sys: Ctx = { ...ctx, role: 'gm' };
    return this.updateEntity(sys, id, { data });
  }

  /** At the start of a turn, a spent ability that recharges rolls a d6 to come back. */
  private async recharge(ctx: Ctx, combat: Combat) {
    const id = combat.combatants.find((c) => c.id === combat.currentId)?.entityId;
    const row = id ? await this.db.get('SELECT * FROM entities WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]) : null;
    if (!row) return;
    const sheet = entityFromRow(row);
    const used = sheet.data[USES_FIELD];
    if (!used || typeof used !== 'object') return;
    const left = { ...(used as Record<string, number>) };
    for (const a of abilitiesOf(sheet.data)) {
      if (!a.recharge || !usesSpent(sheet.data, a.name)) continue;
      const rolled = rollDice('1d6').total;
      if (rolled >= a.recharge) left[a.name] = 0;
      await this.emit(ctx, 'chat.message', { text: `${sheet.name}: ${a.name} ${rolled >= a.recharge ? 'is ready again' : 'has not recharged'} (rolled ${rolled}, needs ${a.recharge}).` }, { audience: sheet.visibility === 'party' ? 'all' : 'gm' });
    }
    await this.saveEntityData(ctx, sheet.id, { [USES_FIELD]: left });
  }

  private async emitTurn(ctx: Ctx, combat: Combat) {
    await this.recharge(ctx, combat);
    const pub = publicCombat(combat);
    await this.emit(ctx, 'turn.started', { combat, round: combat.round, ...this.current(combat) },
      vis({ combat: pub, round: combat.round, ...this.current(pub) }));
  }

  async nextTurn(ctx: Ctx): Promise<Combat> {
    this.writer(ctx);
    const before = await this.combat(ctx.campaignId);
    if (!before.active || !before.combatants.length) throw new HttpError(400, 'No combat is running');
    const index = before.combatants.findIndex((c) => c.id === before.currentId);
    if (ctx.role !== 'gm') {
      const entityId = before.combatants[index]?.entityId;
      const owner = entityId
        ? (await this.db.get('SELECT owner_id FROM entities WHERE id = ?', [entityId]) as { owner_id: string | null } | undefined)?.owner_id
        : null;
      if (!owner || owner !== ctx.userId) throw new HttpError(403, 'You can only end your own turn');
    }
    const nextIndex = (index + 1) % before.combatants.length;
    const wrapped = nextIndex <= index;
    const combat: Combat = { ...before, currentId: before.combatants[nextIndex]!.id, round: before.round + (wrapped ? 1 : 0) };
    await this.record(ctx.campaignId, 'campaigns', ctx.campaignId);
    await this.db.run('UPDATE campaigns SET combat = ? WHERE id = ?', [JSON.stringify(combat), ctx.campaignId]);
    if (wrapped) {
      await this.emit(ctx, 'round.started', { combat, round: combat.round }, vis({ combat: publicCombat(combat), round: combat.round }));
      await this.passRound(ctx, combat);
    }
    await this.emitTurn(ctx, combat);
    return combat;
  }

  /** A new round: conditions that were given a number of rounds count down, and end when it runs out. */
  private async passRound(ctx: Ctx, combat: Combat) {
    const system: Ctx = { ...ctx, role: 'gm', actor: { type: 'system', id: 'system', name: 'Campaign Forge' } };
    for (const id of new Set(combat.combatants.map((c) => c.entityId).filter((x): x is string => !!x))) {
      const row = await this.db.get('SELECT * FROM entities WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
      const tick = row && tickConditions(entityFromRow(row).data);
      if (!tick) continue;
      const sheet = await this.updateEntity(system, id, { data: tick.changes });
      if (tick.ended.length) {
        await this.emit(system, 'chat.message', { text: `${sheet.name} is no longer ${tick.ended.join(' or ')}.` }, { audience: sheet.visibility === 'party' ? 'all' : 'gm' });
        await this.emit(system, 'condition.ended', { entity: { id: sheet.id, name: sheet.name }, conditions: tick.ended }, { audience: sheet.visibility === 'party' ? 'all' : 'gm' });
      }
    }
  }

  async endCombat(ctx: Ctx): Promise<Combat> {
    this.gm(ctx);
    const combat: Combat = { active: false, round: 0, currentId: null, combatants: [] };
    await this.saveCombat(ctx, combat, 'combat.ended');
    return combat;
  }

  /** Rolls on a table written in a sheet's notes: its first column is headed by a die. */
  async rollTable(ctx: Ctx, entityId: string, index: unknown = 0) {
    this.writer(ctx);
    const sheet = await this.entity(ctx, entityId);
    const tables = rollTables(sheet.body);
    const table = tables[int(index ?? 0, 'table', 0, 200)];
    if (!table) throw new HttpError(404, `${sheet.name} has ${tables.length ? `${tables.length} table${tables.length === 1 ? '' : 's'} to roll on` : 'no table to roll on. Head the first column with a die, such as d6.'}`);
    const secret = sheet.visibility !== 'party';
    const rolled = await this.roll(ctx, table.die, { label: sheet.name, secret });
    const row = table.rows.find((r) => rolled.total >= r.from && rolled.total <= r.to) ?? null;
    if (row?.text) await this.emit(ctx, 'chat.message', { text: `${sheet.name}, ${rolled.total}: ${row.text}`.slice(0, 2000) }, { audience: secret ? 'gm' : 'all' });
    return { total: rolled.total, text: row?.text ?? '' };
  }

  // ---- encounters ------------------------------------------------------------------------

  /**
   * Brings monsters onto a map and into the fight. Each one is a copy of its sheet, so each has
   * its own hit points and conditions. The copies are marked, and clearEncounter removes them.
   */
  async startEncounter(ctx: Ctx, input: any): Promise<{ created: { name: string; entityId: string; tokenId: string }[]; missing: string[]; combat: Combat }> {
    this.gm(ctx);
    const wanted = Array.isArray(input?.monsters) ? input.monsters : [];
    if (!wanted.length) throw new HttpError(400, 'An encounter needs at least one monster');
    const mapId = input.mapId ?? await this.activeMapId(ctx.campaignId);
    if (!mapId) throw new HttpError(400, 'Put a map on the table first');
    const map = await this.map(ctx, str(mapId, 'mapId', 40));
    const sheets = (await this.db.all('SELECT * FROM entities WHERE campaign_id = ?', [ctx.campaignId])).map(entityFromRow);
    const models = sheets.filter((e) => !e.gmData?.copyOf);
    const here = (await this.db.all('SELECT * FROM tokens WHERE map_id = ?', [map.id])).map(tokenFromRow);
    const taken = new Set<string>();
    const claim = (x: number, y: number, size: number) => { for (let dx = 0; dx < size; dx++) for (let dy = 0; dy < size; dy++) taken.add(`${x + dx},${y + dy}`); };
    const free = (x: number, y: number, size: number) => {
      if (x < 0 || y < 0 || x + size > map.cols || y + size > map.rows) return false;
      for (let dx = 0; dx < size; dx++) for (let dy = 0; dy < size; dy++) if (taken.has(`${x + dx},${y + dy}`)) return false;
      return true;
    };
    for (const t of here) claim(t.x, t.y, t.size);
    const at = {
      x: int(input.at?.x ?? Math.floor(map.cols * 0.6), 'at.x', 0, Math.max(0, map.cols - 1)),
      y: int(input.at?.y ?? Math.floor(map.rows * 0.3), 'at.y', 0, Math.max(0, map.rows - 1)),
    };
    // The nearest free place to the gathering point, looking outwards ring by ring.
    const place = (size: number) => {
      for (let r = 0; r <= Math.max(map.cols, map.rows); r++) {
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (free(at.x + dx, at.y + dy, size)) return { x: at.x + dx, y: at.y + dy };
        }
      }
      return { x: Math.min(at.x, map.cols - size), y: Math.min(at.y, map.rows - size) };
    };
    const created: { name: string; entityId: string; tokenId: string }[] = [];
    const missing: string[] = [];
    let total = 0;
    for (const want of wanted) {
      const name = str(want?.name, 'name', 120).trim();
      const count = int(want?.count ?? 1, 'count', 1, MAX_ENCOUNTER);
      const model = models.find((e) => e.name.toLowerCase() === name.toLowerCase());
      if (!model) { missing.push(name); continue; }
      if ((total += count) > MAX_ENCOUNTER) throw new HttpError(400, `An encounter can bring at most ${MAX_ENCOUNTER} monsters at once`);
      // Numbering carries on from the copies already there: a second wave of skeletons starts after the first.
      const prefix = `${model.name} #`;
      let number = Math.max(0, ...sheets.filter((e) => e.gmData?.copyOf === model.id && e.name.startsWith(prefix)).map((e) => Number(e.name.slice(prefix.length)) || 0));
      const size = typeof model.data.token_size === 'number' ? Math.max(1, Math.min(8, Math.round(model.data.token_size))) : TOKEN_SIZES[String(model.data.size ?? '').toLowerCase()] ?? 1;
      const picture = typeof model.data.token === 'string' && /^\/api\/assets\/[0-9a-f]{32}$/.test(model.data.token) ? model.data.token : null;
      for (let i = 0; i < count; i++) {
        const label = `${prefix}${++number}`.slice(0, 60);
        const copy = await this.createEntity(ctx, {
          kind: model.kind, name: `${prefix}${number}`, visibility: 'gm', data: structuredClone(model.data),
          body: `One of the [[${model.name}]] in this fight.`, gmData: { ...(model.gmData ?? {}), copyOf: model.id },
        });
        sheets.push(copy);
        const spot = place(size);
        claim(spot.x, spot.y, size);
        const token = await this.createToken(ctx, { mapId: map.id, label, x: spot.x, y: spot.y, size, color: '#b3364a', entityId: copy.id, imageUrl: picture });
        created.push({ name: copy.name, entityId: copy.id, tokenId: token.id });
      }
    }
    // The characters with a token on this map fight too. Whoever is already fighting keeps their place.
    const before = await this.combat(ctx.campaignId);
    const fighting = new Set(before.active ? before.combatants.map((c) => c.tokenId) : []);
    const party = here.filter((t) => t.entityId && !fighting.has(t.id) && sheets.find((e) => e.id === t.entityId)?.kind === 'character')
      .map((t) => ({ name: t.label, tokenId: t.id, entityId: t.entityId }));
    const joining = [...party, ...created.map((c) => ({ name: c.name, tokenId: c.tokenId, entityId: c.entityId }))];
    let combat = before;
    if (input.fight !== false && joining.length) {
      if (!before.active) combat = await this.startCombat(ctx, { combatants: joining, roll: true });
      else {
        const field = (await this.campaign(ctx.campaignId, false)).combatRules.initiative;
        const rolled = joining.map((c) => {
          const bonus = field ? sheets.find((e) => e.id === c.entityId)?.data[field] : 0;
          return { ...c, initiative: rollDice('1d20').total + (typeof bonus === 'number' ? bonus : 0) };
        });
        combat = await this.updateCombat(ctx, { combatants: [...before.combatants, ...rolled] });
      }
    }
    return { created, missing, combat };
  }

  /** Removes every copy an encounter made, with its tokens, and ends the fight. */
  async clearEncounter(ctx: Ctx): Promise<{ removed: number }> {
    this.gm(ctx);
    const copies = (await this.db.all('SELECT * FROM entities WHERE campaign_id = ?', [ctx.campaignId])).map(entityFromRow).filter((e) => e.gmData?.copyOf);
    const ids = new Set(copies.map((e) => e.id));
    for (const row of await this.db.all('SELECT * FROM tokens WHERE campaign_id = ?', [ctx.campaignId])) {
      if (row.entity_id && ids.has(row.entity_id)) await this.deleteToken(ctx, row.id);
    }
    for (const e of copies) await this.deleteEntity(ctx, e.id);
    if ((await this.combat(ctx.campaignId)).active) await this.endCombat(ctx);
    return { removed: copies.length };
  }

  // ---- music and ambience --------------------------------------------------------------
  // One track plays for the whole table. What is playing is not part of undo history, like chat.

  /** Game masters see the whole library. Everyone else gets only the track that is playing, so track names cannot spoil what is coming. */
  async listTracks(ctx: Ctx): Promise<Track[]> {
    const tracks = (await this.db.all('SELECT * FROM tracks WHERE campaign_id = ? ORDER BY name', [ctx.campaignId]) as any[]).map(trackFromRow);
    if (ctx.role === 'gm') return tracks;
    const playing = (await this.campaign(ctx.campaignId, false)).audio.trackId;
    return tracks.filter((t) => t.id === playing);
  }

  /** Finds a track by id or, failing that, by name (ignoring case). Game masters only. */
  async track(ctx: Ctx, ref: unknown): Promise<Track> {
    this.gm(ctx);
    const wanted = str(ref, 'track', 120);
    const tracks = (await this.db.all('SELECT * FROM tracks WHERE campaign_id = ? ORDER BY name', [ctx.campaignId]) as any[]).map(trackFromRow);
    const found = tracks.find((t) => t.id === wanted) ?? tracks.find((t) => t.name.toLowerCase() === wanted.toLowerCase());
    if (!found) throw new HttpError(404, `There is no track called "${wanted}"`);
    return found;
  }

  /** Creates a track for an uploaded audio file, or changes how an existing one plays. */
  async saveTrack(ctx: Ctx, input: any, id?: string): Promise<Track> {
    this.gm(ctx);
    const before = id ? await this.track(ctx, id) : null;
    const given = obj(input, 'track');
    const pick = <K extends keyof Track>(key: K, fallback: Track[K], read: (v: unknown) => Track[K]): Track[K] =>
      given[key] === undefined ? before?.[key] ?? fallback : read(given[key]);
    const assetId = before?.assetId ?? str(given.assetId, 'assetId', 32);
    if (!/^[0-9a-f]{32}$/.test(assetId)) throw new HttpError(400, '"assetId" must be the id of an uploaded audio file');
    // A new sound effect starts out as a one-shot with no fades; music starts out as a gentle loop.
    const kind = pick('kind', 'music', (v) => oneOf(v, 'kind', TRACK_KINDS));
    const music = kind === 'music';
    const track: Track = {
      id: before?.id ?? newId(), campaignId: ctx.campaignId, assetId, url: `/api/assets/${assetId}`, kind,
      name: pick('name', '', (v) => str(v, 'name', 80)),
      volume: pick('volume', 1, (v) => within(v, 'volume', 0, 1)),
      loop: pick('loop', music, (v) => !!v),
      loopStart: pick('loopStart', 0, (v) => within(v, 'loopStart', 0, 86400)),
      loopEnd: given.loopEnd === undefined ? before?.loopEnd ?? null : given.loopEnd === null || given.loopEnd === 0 ? null : within(given.loopEnd, 'loopEnd', 0, 86400),
      fadeIn: pick('fadeIn', music ? 2 : 0, (v) => within(v, 'fadeIn', 0, MAX_FADE_SECONDS)),
      fadeOut: pick('fadeOut', music ? 2 : 0, (v) => within(v, 'fadeOut', 0, MAX_FADE_SECONDS)),
    };
    if (!track.name) throw new HttpError(400, 'A track needs a name');
    if (track.loopEnd !== null && track.loopEnd <= track.loopStart) throw new HttpError(400, 'The loop must end after it starts');
    const count = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE campaign_id = ?', [ctx.campaignId]))!.n;
    if (!before && count >= MAX_TRACKS) throw new HttpError(400, `A campaign can hold ${MAX_TRACKS} tracks. Delete some first.`);
    await this.upsert('tracks', {
      id: track.id, campaign_id: track.campaignId, name: track.name, kind: track.kind, asset_id: track.assetId, volume: track.volume, looping: track.loop ? 1 : 0,
      loop_start: track.loopStart, loop_end: track.loopEnd, fade_in: track.fadeIn, fade_out: track.fadeOut,
      created_at: Date.now(),
    });
    // A track that became a sound effect can no longer be a map's ambience.
    if (before?.kind === 'music' && kind === 'effect')
      for (const m of await this.listMapsRaw(ctx.campaignId)) if (m.ambienceTrackId === track.id) await this.updateMap(ctx, m.id, { ambienceTrackId: null });
    // Players hear about a track only while it is the one playing.
    const playing = (await this.campaign(ctx.campaignId, false)).audio.trackId === track.id;
    await this.emit(ctx, 'track.saved', { track }, vis(playing ? { track } : undefined));
    return track;
  }

  /** Deletes a track. If it was playing, the table goes quiet; maps that used it lose their ambience. */
  async deleteTrack(ctx: Ctx, id: string): Promise<Track> {
    const track = await this.track(ctx, id);
    if ((await this.campaign(ctx.campaignId, false)).audio.trackId === track.id) await this.setAudio(ctx, { ...SILENCE, fadeOut: null }, null);
    for (const m of await this.listMapsRaw(ctx.campaignId)) if (m.ambienceTrackId === track.id) await this.updateMap(ctx, m.id, { ambienceTrackId: null });
    await this.db.run('DELETE FROM tracks WHERE id = ?', [track.id]);
    await this.emit(ctx, 'track.deleted', { id: track.id }, vis(undefined));
    return track;
  }

  private async setAudio(ctx: Ctx, audio: NowPlaying, track: Track | null) {
    const next = { ...audio, startedAt: Date.now() };
    await this.db.run('UPDATE campaigns SET audio = ? WHERE id = ?', [JSON.stringify(next), ctx.campaignId]);
    await this.emit(ctx, 'audio.changed', { audio: next, track });
    return { ...next, track };
  }

  async nowPlaying(ctx: Ctx): Promise<NowPlaying & { track: Track | null }> {
    const audio = (await this.campaign(ctx.campaignId, false)).audio;
    const row = audio.trackId ? await this.db.get('SELECT * FROM tracks WHERE id = ? AND campaign_id = ?', [audio.trackId, ctx.campaignId]) : null;
    return { ...audio, track: row ? trackFromRow(row) : null };
  }

  private fades(input: any) {
    const o = obj(input ?? {}, 'options');
    const seconds = (key: string) => (o[key] === undefined || o[key] === null ? null : within(o[key], key, 0, MAX_FADE_SECONDS));
    return { volume: o.volume === undefined || o.volume === null ? null : within(o.volume, 'volume', 0, 1), fadeIn: seconds('fadeIn'), fadeOut: seconds('fadeOut'), restart: !!o.restart };
  }

  /**
   * Plays a track for everyone, by id or name. Asking for the track that is already playing does
   * nothing unless `restart` is set, so a script can call this on every step without the music
   * starting over. Options: `volume`, `fadeIn`, `fadeOut` (of whatever was playing), `restart`.
   */
  async playTrack(ctx: Ctx, ref: unknown, options?: any) {
    const track = await this.track(ctx, ref);
    const { restart, ...o } = this.fades(options);
    const now = await this.nowPlaying(ctx);
    if (now.trackId === track.id && !restart && (o.volume === null || o.volume === now.volume)) return now;
    return await this.setAudio(ctx, { trackId: track.id, startedAt: 0, ...o }, track);
  }

  /**
   * Plays a track once for everyone, over whatever music is playing and without disturbing it.
   * Any number can sound at the same time. It is a moment, not a state: someone who joins a
   * second later does not hear it. Options: `volume`.
   */
  async playEffect(ctx: Ctx, ref: unknown, options?: any) {
    const track = await this.track(ctx, ref);
    const { volume } = this.fades(options);
    await this.emit(ctx, 'audio.effect', { track, volume });
    return { track, volume };
  }

  async stopAudio(ctx: Ctx, options?: any) {
    this.gm(ctx);
    const now = await this.nowPlaying(ctx);
    if (!now.trackId) return now;
    return await this.setAudio(ctx, { ...SILENCE, fadeOut: this.fades(options).fadeOut }, null);
  }

  /** Goes back to the ambience of the map on the table, or to quiet if it has none. */
  async playAmbience(ctx: Ctx, options?: any) {
    this.gm(ctx);
    const activeId = await this.activeMapId(ctx.campaignId);
    const map = activeId ? (await this.listMapsRaw(ctx.campaignId)).find((m) => m.id === activeId) : null;
    const exists = map?.ambienceTrackId && await this.db.get('SELECT id FROM tracks WHERE id = ? AND campaign_id = ?', [map.ambienceTrackId, ctx.campaignId]);
    return exists ? await this.playTrack(ctx, map!.ambienceTrackId, options) : await this.stopAudio(ctx, options);
  }

  // ---- animations and abilities ----------------------------------------------------------

  async listAnimations(ctx: Ctx): Promise<Animation[]> {
    return (await this.db.all('SELECT * FROM animations WHERE campaign_id = ? ORDER BY name', [ctx.campaignId]) as any[]).map(animationFromRow);
  }

  /** Finds an animation by id or, failing that, by name (ignoring case). */
  async animation(ctx: Ctx, ref: unknown): Promise<Animation> {
    const wanted = str(ref, 'animation', 120);
    const all = await this.listAnimations(ctx);
    const found = all.find((a) => a.id === wanted) ?? all.find((a) => a.name.toLowerCase() === wanted.toLowerCase());
    if (!found) throw new HttpError(404, `There is no animation called "${wanted}"`);
    return found;
  }

  async saveAnimation(ctx: Ctx, input: any, id?: string): Promise<Animation> {
    this.gm(ctx);
    const before = id ? await this.animation(ctx, id) : null;
    const given = obj(input, 'animation');
    let steps = before?.steps ?? [];
    if (given.steps !== undefined || !before) {
      try {
        steps = parseSteps(given.steps);
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
    }
    const animation: Animation = {
      id: before?.id ?? newId(), campaignId: ctx.campaignId, steps,
      name: given.name === undefined && before ? before.name : str(given.name, 'name', 60),
      sound: given.sound === undefined ? before?.sound ?? '' : str(given.sound ?? '', 'sound', 80, 0),
    };
    const all = await this.listAnimations(ctx);
    // Abilities and scripts refer to animations by name, so names are unique.
    if (all.some((a) => a.id !== animation.id && a.name.toLowerCase() === animation.name.toLowerCase())) throw new HttpError(400, `There is already an animation called "${animation.name}"`);
    if (!before && all.length >= MAX_ANIMATIONS) throw new HttpError(400, `A campaign can hold ${MAX_ANIMATIONS} animations. Delete some first.`);
    await this.upsert('animations', { id: animation.id, campaign_id: animation.campaignId, name: animation.name, steps: JSON.stringify(animation.steps), sound: animation.sound, created_at: Date.now() });
    await this.emit(ctx, 'animation.saved', { animation });
    return animation;
  }

  async deleteAnimation(ctx: Ctx, id: string) {
    this.gm(ctx);
    const animation = await this.animation(ctx, id);
    await this.db.run('DELETE FROM animations WHERE id = ?', [animation.id]);
    await this.emit(ctx, 'animation.deleted', { id: animation.id });
  }

  /** A place on a map, in the map's drawing units: the middle of a token (given its id) or of a cell (`{ x, y }`). */
  private async pointOn(ctx: Ctx, map: GridMap, where: unknown, name: string): Promise<{ px: number; py: number }> {
    const tokenId = typeof where === 'string' ? where : typeof (where as any)?.tokenId === 'string' ? (where as any).tokenId : null;
    if (tokenId) {
      const t = await this.token(ctx, tokenId);
      if (t.mapId !== map.id) throw new HttpError(400, `"${name}" is a token on another map`);
      return map.gridType === 'hex' ? cellCenter('hex', t.x, t.y) : { px: t.x + t.size / 2, py: t.y + t.size / 2 };
    }
    const cell = obj(where, name);
    const x = within(cell.x, `${name}.x`, -1, map.cols), y = within(cell.y, `${name}.y`, -1, map.rows);
    return map.gridType === 'hex' ? cellCenter('hex', Math.round(x), Math.round(y)) : { px: x + 0.5, py: y + 0.5 };
  }

  /**
   * Draws an animation on a map for everyone looking at it. `from` and `to` are each a token id
   * or a cell `{ x, y }`; without `to`, it plays where it starts. Like a sound effect, it is a
   * moment: nobody who arrives later sees it. `delay` holds it back by up to 10 seconds.
   */
  async playAnimation(ctx: Ctx, ref: unknown, input: any) {
    this.writer(ctx);
    const animation = await this.animation(ctx, ref);
    const options = obj(input ?? {}, 'options');
    const mapId = options.mapId ?? await this.activeMapId(ctx.campaignId);
    if (!mapId) throw new HttpError(400, 'There is no map on the table to play an animation on');
    const map = await this.map(ctx, str(mapId, 'mapId', 64));
    if (options.from === undefined && options.to === undefined) throw new HttpError(400, 'Say where the animation goes: "from", "to", or both');
    const from = await this.pointOn(ctx, map, options.from ?? options.to, 'from');
    const to = options.to === undefined ? from : await this.pointOn(ctx, map, options.to, 'to');
    // Lets a script time one effect to another, such as a blast when the projectile lands.
    const delay = options.delay === undefined ? 0 : within(options.delay, 'delay', 0, 10);
    await this.emit(ctx, 'animation.played', { animation, mapId: map.id, from, to, delay });
    if (animation.sound) {
      const row = (await this.db.all('SELECT * FROM tracks WHERE campaign_id = ?', [ctx.campaignId]) as any[]).find((r) => r.name.toLowerCase() === animation.sound.toLowerCase());
      if (row) await this.emit(ctx, 'audio.effect', { track: trackFromRow(row), volume: null });
    }
    return { animation, mapId: map.id, from, to, delay };
  }

  /**
   * Uses one of a sheet's abilities: rolls its dice, tells scripts (`ability.used`), and plays its
   * animation from the sheet's token to the target. The sheet's owner and game masters may.
   */
  async useAbility(ctx: Ctx, entityId: string, input: any) {
    this.writer(ctx);
    const entity = await this.entity(ctx, entityId);
    if (ctx.role !== 'gm' && entity.ownerId !== ctx.userId) throw new HttpError(403, 'You can only use the abilities of your own sheets');
    const given = obj(input, 'ability');
    const wanted = str(given.ability ?? given.name, 'ability', 60).toLowerCase();
    const ability = abilitiesOf(entity.data).find((a) => a.name.toLowerCase() === wanted);
    if (!ability) throw new HttpError(404, `${entity.name} has no ability called "${wanted}"`);
    const limit = usesOf(ability);
    const spent = usesSpent(entity.data, ability.name);
    if (limit && spent >= limit) throw new HttpError(400, ability.recharge ? `${ability.name} has not recharged yet` : `${entity.name} has no uses of ${ability.name} left. A rest brings them back.`);
    // An ability that draws on a pool, such as spell slots, needs enough left in it.
    const pools = resourcesOf(entity.data);
    const paid = ability.resource ? spendResource(pools, ability.resource, ability.cost) : null;
    if (ability.resource && !paid) {
      throw new HttpError(400, pools.some((r) => r.name.toLowerCase() === ability.resource.toLowerCase())
        ? `${entity.name} has no ${ability.resource} left for ${ability.name}. A rest brings it back.`
        : `${ability.name} draws on "${ability.resource}", which ${entity.name} does not have. Add it under Resources on the sheet.`);
    }

    // Where it comes from: the sheet's token on the map on the table (or the one named).
    const activeId = await this.activeMapId(ctx.campaignId);
    const map = activeId ? (await this.listMapsRaw(ctx.campaignId)).find((m) => m.id === activeId) ?? null : null;
    const onMap = map ? (await this.tokensOn(map.id)).filter((t) => t.entityId === entity.id) : [];
    const token = onMap.find((t) => t.id === given.tokenId) ?? onMap[0] ?? null;
    let target: { x: number; y: number } | null = null;
    if (given.target !== undefined && given.target !== null) {
      if (!map) throw new HttpError(400, 'There is no map on the table to aim at');
      const t = obj(given.target, 'target');
      target = { x: int(t.x, 'target.x', 0, map.cols - 1), y: int(t.y, 'target.y', 0, map.rows - 1) };
    } else if (ability.target === 'cell') throw new HttpError(400, `Choose where ${ability.name} goes: send "target" as a cell { x, y }`);

    // Who it lands on: whoever stands on the target, or, for healing with no target, the user.
    const heal = ability.effect === 'heal';
    const struck: Entity[] = [];
    if (ability.effect !== 'none') {
      const ids = target && map
        ? [...new Set((await this.tokensOn(map.id)).filter((t) => t.entityId && target!.x >= t.x && target!.x < t.x + t.size && target!.y >= t.y && target!.y < t.y + t.size).map((t) => t.entityId!))]
          .filter((id) => heal || id !== entity.id)
        : heal ? [entity.id] : [];
      for (const id of ids) {
        const row = await this.db.get('SELECT * FROM entities WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
        if (row) struck.push(entityFromRow(row));
      }
    }
    const campaign = await this.campaign(ctx.campaignId, false);
    const numbers = (e: Entity) => Object.fromEntries(Object.entries({ ...e.data, ...(e.gmData ?? {}) }).filter(([, v]) => typeof v === 'number')) as Record<string, number>;
    const quiet = (expr: string, vars: Record<string, number>) => {
      try { return rollDice(expr, { vars }); } catch (err) { if (err instanceof DiceError) throw new HttpError(400, err.message); throw err; }
    };
    // An attack rolls to hit each target before any damage is rolled: a d20 plus the bonus, against the target's armour.
    const attacks = ability.effect === 'damage' && !!ability.attack;
    const shared = entity.visibility === 'party';
    const hits: unknown[] = [];
    // One strike: the roll to hit, then the dice. An ability that strikes several times does this once for each.
    const strike = async () => {
    const landed = new Map<string, { crit: boolean }>();
    if (attacks) {
      const d20 = given.advantage === 'advantage' ? '2d20kh1' : given.advantage === 'disadvantage' ? '2d20kl1' : '1d20';
      const bonus = ability.attack.replace(/^\+\s*/, '');
      for (const t of struck) {
        const open = t.visibility === 'party';
        const toHit = await this.roll(ctx, `${d20} + ${bonus}`, { entityId: entity.id, label: `${entity.name}: ${ability.name}, to hit${open ? ` ${t.name}` : ''}` });
        const natural = toHit.terms[0]?.rolls.find((r) => r.kept)?.value ?? 0;
        const armor = campaign.combatRules.armor ? t.data[campaign.combatRules.armor] : undefined;
        const hit = natural === 20 || (natural !== 1 && (typeof armor !== 'number' || toHit.total >= armor));
        if (hit) landed.set(t.id, { crit: natural === 20 });
        else await this.emit(ctx, 'chat.message', { text: `${ability.name} misses ${t.name}.` }, open ? { audience: 'all' } : vis({ text: `${ability.name} misses.` }));
      }
    }
    const worthRolling = !attacks || !struck.length || landed.size > 0;
    const rolled = ability.roll && worthRolling ? await this.roll(ctx, ability.roll, { entityId: entity.id, label: `${entity.name}: ${ability.name}` }) : null;
    return { landed, rolled, worthRolling };
    };
    const land = async ({ landed, rolled }: Awaited<ReturnType<typeof strike>>) => {
    if (ability.effect !== 'none' && rolled) {
      for (const t of struck) {
        if (attacks && !landed.has(t.id)) continue;
        let amount = Math.max(0, rolled.total);
        const notes: HitNote[] = [];
        const change = (to: number, text: string) => { notes.push({ by: '', text, from: amount, to }); amount = to; };
        // A natural 20 rolls the damage dice a second time. Flat bonuses are not doubled.
        if (landed.get(t.id)?.crit) change(amount + quiet(ability.roll, numbers(entity)).terms.reduce((sum, term) => sum + term.total, 0), 'a critical hit');
        if (!heal && ability.save) {
          const bonus = t.data[ability.save];
          const save = quiet('1d20', {}).total + (typeof bonus === 'number' ? bonus : 0);
          if (save >= ability.saveDc) change(ability.saveHalf ? Math.floor(amount / 2) : 0, `a save of ${save} against ${ability.saveDc}`);
          else notes.push({ by: '', text: `a failed save of ${save} against ${ability.saveDc}`, from: amount, to: amount });
        }
        hits.push(await this.dealDamage(ctx, { target: t.id, amount, original: Math.max(0, rolled.total), notes, type: ability.damageType, heal, magical: ability.magical, sourceId: entity.id, ability: ability.name }, true));
      }
    }
    };
    const first = await strike();
    const { rolled, worthRolling } = first;
    if (limit) await this.saveEntityData(ctx, entity.id, { [USES_FIELD]: { ...(typeof entity.data[USES_FIELD] === 'object' && entity.data[USES_FIELD] ? entity.data[USES_FIELD] as Record<string, number> : {}), [ability.name]: spent + 1 } });
    if (paid) await this.saveEntityData(ctx, entity.id, { resources: paid });
    // A swing that missed everyone has already been told.
    if (!rolled && worthRolling) await this.emit(ctx, 'chat.message', { text: `${entity.name} uses ${ability.name}.` }, { audience: shared ? 'all' : 'gm' });
    const payload = {
      entity: { id: entity.id, name: entity.name, kind: entity.kind, ownerId: entity.ownerId }, ability,
      mapId: map?.id ?? null, tokenId: token?.id ?? null, from: token ? { x: token.x, y: token.y } : null, target,
      roll: rolled ? { total: rolled.total, text: rolled.text } : null,
    };
    // A hidden sheet acting is still seen to act, but not named.
    await this.emit(ctx, 'ability.used', payload, shared ? { audience: 'all' } : vis({ ...payload, entity: null, tokenId: token && !token.hidden ? token.id : null }));
    if (ability.animation && map && (token || target)) {
      const exists = (await this.listAnimations(ctx)).some((a) => a.name.toLowerCase() === ability.animation.toLowerCase());
      if (exists) await this.playAnimation(ctx, ability.animation, { mapId: map.id, from: token?.id ?? target, to: target ?? undefined });
    }
    // An ability marked as damage or healing applies its roll to those it landed on.
    await land(first);
    for (let n = 1; n < ability.times && ability.effect === 'damage'; n++) await land(await strike());
    return { ...payload, hits };
  }

  // ---- damage ---------------------------------------------------------------------------

  /**
   * Deals damage or healing to a sheet. The hit is described, offered to the scripts that change
   * damage, and what is left comes off the hit points the campaign's rules name. Game masters can
   * hit anything; players only their own sheets, except through an ability (`internal`).
   */
  async dealDamage(ctx: Ctx, input: any, internal = false) {
    this.writer(ctx);
    if (ctx.filtering) throw new HttpError(400, 'A damage handler cannot deal damage or healing itself. Change the hit it was given, or react to "damage.dealt" instead.');
    const given = obj(input, 'damage');
    const isGm = ctx.role === 'gm';
    const sheets = async () => (await this.db.all('SELECT * FROM entities WHERE campaign_id = ?', [ctx.campaignId])).map(entityFromRow);
    let all = await sheets();
    const combat = await this.combat(ctx.campaignId);
    const combatant = given.combatantId ? combat.combatants.find((c) => c.id === given.combatantId) : undefined;
    if (given.combatantId && !combatant?.entityId) throw new HttpError(400, 'That combatant has no sheet to take the damage. Link it to a sheet first.');
    const targetId = combatant?.entityId ?? given.target;
    let target = all.find((e) => e.id === targetId);
    if (!target || (!isGm && !internal && target.visibility !== 'party')) throw new HttpError(404, 'There is no sheet to take that. Send "target" as a sheet id.');
    if (!isGm && !internal && target.ownerId !== ctx.userId) throw new HttpError(403, 'Only the game master can deal damage or healing to a sheet that is not yours');
    if (typeof given.amount !== 'number' || !Number.isFinite(given.amount) || given.amount < 0 || given.amount > 1_000_000) throw new HttpError(400, '"amount" must be a number from 0 to 1000000');
    const heal = !!given.heal;
    const type = heal ? '' : str(given.type ?? '', 'type', 30, 0).trim().toLowerCase();
    const source = (isGm || internal) && given.sourceId ? all.find((e) => e.id === given.sourceId) ?? null : null;
    const party = (e: Entity) => ({ id: e.id, name: e.name, kind: e.kind, ownerId: e.ownerId });
    const equipped = (e: Entity | null) => (e ? itemsOf(e.data).filter((i) => i.equipped).map((i) => all.find((x) => x.id === i.id)?.name).filter((n): n is string => !!n) : []);
    let hit: Hit = {
      target: party(target), source: source ? party(source) : null, amount: given.amount, original: given.amount, type, heal, magical: !heal && !!given.magical,
      ability: given.ability ? str(given.ability, 'ability', 60) : null, items: equipped(target), sourceItems: equipped(source), notes: [],
    };
    // An ability has already settled whether it hit and whether the target saved.
    if (internal && Array.isArray(given.notes)) hit = { ...hit, original: typeof given.original === 'number' ? given.original : hit.original, notes: given.notes };
    if (this.damageHook) hit = await this.damageHook(ctx, hit);

    // A handler may have changed the sheet (used up a charge, say), so it is read again before the hit lands.
    all = await sheets();
    target = all.find((e) => e.id === target!.id);
    if (!target) throw new HttpError(404, 'The sheet was deleted before the hit landed');
    const amount = finalAmount(hit.amount);
    const campaign = await this.campaign(ctx.campaignId, false);
    const settled = settle(target.data, campaign.combatRules, amount, heal);
    if (Object.keys(settled.changes).length) await this.updateEntity({ ...ctx, role: 'gm' }, target.id, { data: settled.changes });

    const said = { target: hit.target, source: hit.source, amount, original: hit.original, type, heal, ability: hit.ability, notes: hit.notes, absorbed: settled.absorbed };
    const payload = {
      ...said, text: describeHit(said), tracked: settled.tracked, hpBefore: settled.before, hpAfter: settled.after, hpMax: settled.max,
      down: settled.tracked && !heal && settled.after === 0 && settled.before > 0,
    };
    // Everyone sees a hit on a sheet the party can see. A hidden sheet's hit is shown only if it
    // is openly in the fight, under the name it fights under, and without its hit points.
    if (target.visibility === 'party') await this.emit(ctx, 'damage.dealt', payload);
    else {
      const shown = combat.active ? combat.combatants.find((c) => c.entityId === target!.id && !c.hidden) : undefined;
      const named = { id: '', name: shown?.name ?? '', kind: '', ownerId: null };
      const open = shown && { ...said, target: named, source: hit.source && all.find((e) => e.id === hit.source!.id)?.visibility === 'party' ? hit.source : null };
      await this.emit(ctx, 'damage.dealt', payload, vis(open ? { ...open, text: describeHit(open), down: payload.down } : undefined));
    }
    // Holding something in mind: a hit puts it at risk, and going down ends it.
    if (!heal && amount > 0 && conditionsOf(target.data).includes('concentrating')) {
      const system: Ctx = { ...ctx, role: 'gm', actor: { type: 'system', id: 'system', name: 'Campaign Forge' } };
      const audience = target.visibility === 'party' ? 'all' as const : 'gm' as const;
      if (payload.down) {
        await this.updateEntity(system, target.id, { data: { conditions: conditionsOf(target.data).filter((c) => c !== 'concentrating') } });
        await this.emit(system, 'chat.message', { text: `${target.name} goes down and loses concentration.` }, { audience });
      } else {
        const dc = Math.max(10, Math.floor(amount / 2));
        await this.emit(system, 'chat.message', { text: `${target.name} is concentrating and took ${amount} damage. Keeping it takes a save against ${dc} (10, or half the damage if that is more).` }, { audience });
        await this.emit(system, 'concentration.tested', { entity: { id: target.id, name: target.name }, damage: amount, dc }, { audience });
      }
    }
    return payload;
  }

  // ---- game time ------------------------------------------------------------------------

  async now(campaignId: string) {
    const c = await this.campaign(campaignId, false);
    return gameDate(c.calendar, c.time);
  }

  /** Moves the clock: forward or back by an amount ({ days, hours, minutes, years }), or to an exact `time`. */
  async setTime(ctx: Ctx, input: any) {
    this.gm(ctx);
    const c = await this.campaign(ctx.campaignId, false);
    const amount = obj(input, 'time');
    for (const k of ['time', 'years', 'days', 'hours', 'minutes']) if (amount[k] !== undefined) num(amount[k], k);
    const time = amount.time !== undefined ? Math.round(amount.time) : c.time + gameMinutes(c.calendar, amount);
    if (!Number.isSafeInteger(time) || time < 0) throw new HttpError(400, 'Game time cannot go before the start of year 1');
    await this.record(ctx.campaignId, 'campaigns', ctx.campaignId);
    await this.db.run('UPDATE campaigns SET game_time = ? WHERE id = ?', [time, ctx.campaignId]);
    const date = gameDate(c.calendar, time);
    await this.emit(ctx, 'time.advanced', { time, by: time - c.time, date });
    return date;
  }

  // ---- sessions -------------------------------------------------------------------------

  async listSessions(ctx: Ctx): Promise<Session[]> {
    const all = (await this.db.all('SELECT * FROM sessions WHERE campaign_id = ? ORDER BY created_at', [ctx.campaignId])).map(sessionFromRow);
    return ctx.role === 'gm' ? all : all.map(publicSession);
  }

  private async sessionRaw(ctx: Ctx, id: string): Promise<Session> {
    const row = await this.db.get('SELECT * FROM sessions WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
    if (!row) throw new HttpError(404, 'Session not found');
    return sessionFromRow(row);
  }

  private async saveSession(ctx: Ctx, s: Session, type = 'session.saved', createdAt = Date.now()): Promise<Session> {
    const row = {
      id: s.id, campaign_id: s.campaignId, title: s.title, scheduled_at: s.scheduledAt, status: s.status, recap: s.recap, gm_notes: s.gmNotes ?? '',
      rsvps: JSON.stringify(s.rsvps), started_at: s.startedAt, ended_at: s.endedAt, first_seq: s.firstSeq, last_seq: s.lastSeq,
    };
    const cols = Object.keys(row);
    await this.db.run(
      `INSERT INTO sessions (${cols.join(', ')}, created_at) VALUES (${cols.map(() => '?').join(', ')}, ?)
       ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`,
      [...Object.values(row), createdAt]);
    await this.emit(ctx, type, { session: s }, vis({ session: publicSession(s) }));
    return ctx.role === 'gm' ? s : publicSession(s);
  }

  async currentSeq(campaignId: string): Promise<number> {
    return Number((await this.db.get('SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE campaign_id = ?', [campaignId]))!.s);
  }

  private when(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const t = typeof value === 'number' ? value : Date.parse(String(value));
    if (!Number.isFinite(t)) throw new HttpError(400, '"scheduledAt" must be a date and time');
    return t;
  }

  async createSession(ctx: Ctx, input: any): Promise<Session> {
    this.gm(ctx);
    return this.saveSession(ctx, {
      id: newId(), campaignId: ctx.campaignId, title: str(input.title, 'title', 120), scheduledAt: this.when(input.scheduledAt), status: 'planned',
      recap: str(input.recap ?? '', 'recap', MAX_BODY, 0), gmNotes: str(input.gmNotes ?? '', 'gmNotes', MAX_BODY, 0), rsvps: {},
      startedAt: null, endedAt: null, firstSeq: null, lastSeq: null,
    });
  }

  async updateSession(ctx: Ctx, id: string, patch: any): Promise<Session> {
    this.gm(ctx);
    const before = await this.sessionRaw(ctx, id);
    const scheduledAt = patch.scheduledAt === undefined ? before.scheduledAt : this.when(patch.scheduledAt);
    // A session moved to another time is reminded about again.
    if (scheduledAt !== before.scheduledAt) await this.db.run('UPDATE sessions SET reminded_at = NULL WHERE id = ?', [id]);
    return this.saveSession(ctx, {
      ...before,
      title: patch.title === undefined ? before.title : str(patch.title, 'title', 120),
      scheduledAt,
      recap: patch.recap === undefined ? before.recap : str(patch.recap, 'recap', MAX_BODY, 0),
      gmNotes: patch.gmNotes === undefined ? before.gmNotes : str(patch.gmNotes, 'gmNotes', MAX_BODY, 0),
    });
  }

  /** Anyone in the campaign says whether they are coming. An empty answer withdraws it. */
  async rsvp(ctx: Ctx, id: string, answer: unknown): Promise<Session> {
    if (!ctx.userId) throw new HttpError(400, 'Only people can answer an invitation');
    const before = await this.sessionRaw(ctx, id);
    const rsvps = { ...before.rsvps };
    if (answer === null || answer === '') delete rsvps[ctx.userId];
    else rsvps[ctx.userId] = oneOf(answer, 'answer', ['yes', 'no', 'maybe'] as const);
    return this.saveSession(ctx, { ...before, rsvps });
  }

  /** Starts play. The events from here until the session ends are what its replay shows. */
  async startSession(ctx: Ctx, id: string): Promise<Session> {
    this.gm(ctx);
    const before = await this.sessionRaw(ctx, id);
    const running = await this.db.get<{ title: string }>("SELECT title FROM sessions WHERE campaign_id = ? AND status = 'running' AND id <> ?", [ctx.campaignId, id]);
    if (running) throw new HttpError(409, `"${running.title}" is still running. End it first.`);
    if (before.status === 'running') return before;
    return this.saveSession(ctx, { ...before, status: 'running', startedAt: Date.now(), endedAt: null, firstSeq: await this.currentSeq(ctx.campaignId) + 1, lastSeq: null }, 'session.started');
  }

  async endSession(ctx: Ctx, id: string, input: any = {}): Promise<Session> {
    this.gm(ctx);
    const before = await this.sessionRaw(ctx, id);
    if (before.status !== 'running') throw new HttpError(400, 'This session is not running');
    // The "ended" event itself is the last event of the session.
    return this.saveSession(ctx, {
      ...before, status: 'done', endedAt: Date.now(), lastSeq: await this.currentSeq(ctx.campaignId) + 1,
      recap: input.recap === undefined ? before.recap : str(input.recap, 'recap', MAX_BODY, 0),
    }, 'session.ended');
  }

  /**
   * A first draft of a session's recap, written from what the log recorded while it ran. Built from
   * the players' view of the events, so nothing the game master kept hidden reaches the recap.
   */
  async draftRecap(ctx: Ctx, id: string): Promise<{ recap: string }> {
    this.gm(ctx);
    const s = await this.sessionRaw(ctx, id);
    if (s.firstSeq === null) throw new HttpError(400, 'This session has not been played yet. Start it, play, and the draft is written from what happens.');
    const rows = await this.db.all('SELECT * FROM events WHERE campaign_id = ? AND seq >= ? AND seq <= ? ORDER BY seq LIMIT 20000',
      [ctx.campaignId, s.firstSeq, s.lastSeq ?? Number.MAX_SAFE_INTEGER]);
    const seen = rows.map(eventFromRow).map((e) => viewFor(e, 'player', null)).filter((e): e is GameEvent => !!e);
    return { recap: draftRecap(seen, { title: s.title, startedAt: s.startedAt, endedAt: s.endedAt ?? Date.now() }) };
  }

  /** Announces a session's recap, so webhooks can carry it to wherever the group talks. */
  async postRecap(ctx: Ctx, id: string): Promise<Session> {
    this.gm(ctx);
    const s = await this.sessionRaw(ctx, id);
    if (!s.recap.trim()) throw new HttpError(400, 'There is no recap to post yet');
    await this.emit(ctx, 'session.recap', { session: publicSession(s), recap: s.recap });
    return s;
  }

  /**
   * Sends the reminder for every planned session that starts within a day and has not had one.
   * Called on a timer. The reminder is an event, so it reaches the log's listeners and webhooks.
   */
  async sendReminders(now = Date.now()): Promise<number> {
    const due = await this.db.all('SELECT * FROM sessions WHERE status = ? AND scheduled_at IS NOT NULL AND scheduled_at > ? AND scheduled_at <= ? AND reminded_at IS NULL',
      ['planned', now, now + 24 * 3_600_000]);
    for (const row of due) {
      const s = sessionFromRow(row);
      await this.db.run('UPDATE sessions SET reminded_at = ? WHERE id = ?', [now, s.id]);
      const ctx: Ctx = { campaignId: s.campaignId, actor: { type: 'system', id: 'system', name: 'Campaign Forge' }, role: 'gm', userId: null, depth: 0 };
      const hours = Math.round((s.scheduledAt! - now) / 3_600_000);
      const waiting = (await this.members(s.campaignId)).filter((m) => m.role !== 'spectator' && !s.rsvps[m.userId]).map((m) => m.username);
      await this.emit(ctx, 'session.reminder', { session: publicSession(s), when: hours <= 1 ? 'within the hour' : `in about ${hours} hours`, at: s.scheduledAt, waiting });
    }
    return due.length;
  }

  async deleteSession(ctx: Ctx, id: string) {
    this.gm(ctx);
    await this.sessionRaw(ctx, id);
    await this.db.run('DELETE FROM sessions WHERE id = ?', [id]);
    await this.emit(ctx, 'session.deleted', { id });
  }

  // ---- dice and chat --------------------------------------------------------------------

  async roll(ctx: Ctx, exprIn: unknown, opts: any = {}): Promise<RollResult> {
    this.writer(ctx);
    const expr = str(exprIn, 'expr', 200);
    const vars: Record<string, number> = {};
    if (opts.entityId) {
      // Numeric sheet fields become @variables, so "1d20+@str" works in any game system.
      const e = await this.entity(ctx, opts.entityId);
      for (const [k, v] of Object.entries({ ...e.data, ...(e.gmData ?? {}) })) if (typeof v === 'number') vars[k] = v;
    }
    if (opts.vars) for (const [k, v] of Object.entries(obj(opts.vars, 'vars'))) if (typeof v === 'number') vars[k] = v;
    let result: RollResult;
    try {
      result = rollDice(expr, { vars });
    } catch (err) {
      if (err instanceof DiceError) throw new HttpError(400, err.message);
      throw err;
    }
    // Only scripts may roll without a trace; people's rolls are always logged.
    if (opts.silent && ctx.actor.type === 'script') return result;
    const label = opts.label ? str(opts.label, 'label', 120) : '';
    const ruled = await this.rule(ctx, 'roll', { value: result.total, expr: result.expr, label, text: result.text, secret: !!opts.secret, ...(await this.ruleSheet(ctx.campaignId, opts.entityId)) });
    if (ruled.notes.length && ruled.value !== null) {
      result = { ...result, total: ruled.value, text: `${result.text} ${ruled.notes.map((n) => `${n.to - n.from < 0 ? '−' : '+'} ${Math.abs(n.to - n.from)}${n.text ? ` (${n.text})` : ''}`).join(' ')}`, notes: ruled.notes };
    }
    const audience = opts.secret ? (ctx.userId ? [ctx.userId] : 'gm') : 'all';
    await this.emit(ctx, 'dice.rolled', { ...result, label, secret: !!opts.secret }, { audience });
    return result;
  }

  async chat(ctx: Ctx, textIn: unknown, opts: any = {}) {
    this.writer(ctx);
    const text = str(textIn, 'text', 2000);
    await this.emit(ctx, 'chat.message', { text }, { audience: opts.gmOnly ? 'gm' : 'all' });
    if (text.startsWith('!') && ctx.actor.type === 'user') {
      const [name = '', ...args] = text.slice(1).trim().split(/\s+/);
      const handled = !!name && !!(await this.commandHook?.(ctx, name.toLowerCase(), args));
      if (!handled) {
        const system: Ctx = { ...ctx, actor: { type: 'system', id: 'system', name: 'Campaign Forge' } };
        await this.emit(system, 'chat.message', { text: `No script provides the command "!${name}".` }, { audience: ctx.userId ? [ctx.userId] : 'gm' });
      }
    }
  }

  // ---- import and export ----------------------------------------------------------------

  async exportCampaign(ctx: Ctx) {
    this.gm(ctx);
    const c = await this.campaign(ctx.campaignId, false);
    return {
      format: 'campaign-forge/v1',
      campaign: { name: c.name, description: c.description, system: c.system, activeMapId: c.activeMapId, calendar: c.calendar, time: c.time, combatRules: c.combatRules, progression: c.progression },
      sessions: (await this.listSessions(ctx)).map(({ title, scheduledAt, recap, gmNotes, status }) => ({ title, scheduledAt, recap, gmNotes, status })),
      templates: (await this.listTemplates(ctx)).map(({ kind, name, fields }) => ({ kind, name, fields })),
      animations: (await this.listAnimations(ctx)).map(({ name, steps, sound }) => ({ name, steps, sound })),
      // Like tracks, a tile's picture stays on the server it was uploaded to.
      tiles: (await this.listTiles(ctx.campaignId)).map(({ campaignId: _c, imageUrl: _u, ...t }) => t),
      // Tracks travel as settings that point at an uploaded file; the audio itself stays on the server it was uploaded to.
      tracks: (await this.listTracks(ctx)).map(({ campaignId: _c, url: _u, ...t }) => t),
      entities: (await this.listEntities(ctx)).map(({ campaignId: _c, updatedAt: _u, ownerId: _o, sharedWith: _s, ...e }) => e),
      maps: (await this.listMapsRaw(ctx.campaignId)).map(({ campaignId: _c, ...m }) => m),
      tokens: (await this.listTokens(ctx)).map(({ campaignId: _c, ...t }) => t),
      combat: await this.combat(ctx.campaignId),
      scripts: (await this.db.all('SELECT name, source, enabled, run_as, status FROM scripts WHERE campaign_id = ? ORDER BY name', [ctx.campaignId]) as any[])
        .map((s) => ({ name: s.name, source: s.source, enabled: !!s.enabled, runAs: s.run_as as 'gm' | 'player', status: s.status as string })),
    };
  }

  /** Creates a new campaign from an export file. Ids are regenerated and references remapped. */
  async importCampaign(user: User, file: any, saveScript: (ctx: Ctx, input: any) => Promise<unknown>, ids = new Map<string, string>(), prepare?: (ctx: Ctx) => Promise<void>): Promise<Campaign> {
    if (obj(file, 'file').format !== 'campaign-forge/v1') throw new HttpError(400, 'This is not a Campaign Forge export (format "campaign-forge/v1")');
    const campaign = await this.createCampaign(user, obj(file.campaign, 'campaign'));
    const ctx = await this.ctxForUser(campaign.id, user);
    // For a file whose uploads have to be made once the campaign exists to hold them.
    await prepare?.(ctx);
    if (file.campaign.calendar) await this.updateCampaign(ctx, { calendar: file.campaign.calendar });
    if (file.campaign.combatRules) await this.updateCampaign(ctx, { combatRules: file.campaign.combatRules });
    if (file.campaign.progression) await this.updateCampaign(ctx, { progression: file.campaign.progression });
    if (file.campaign.time) await this.setTime(ctx, { time: file.campaign.time });
    for (const s of file.sessions ?? []) {
      const created = await this.createSession(ctx, s);
      // Play does not travel with an export, so a session that was played arrives as a finished one with its recap.
      if (s.status !== 'planned') await this.db.run("UPDATE sessions SET status = 'done' WHERE id = ?", [created.id]);
    }
    for (const t of file.templates ?? []) await this.saveTemplate(ctx, t);
    for (const e of file.entities ?? []) ids.set(e.id, (await this.createEntity(ctx, { ...e, ownerId: null, sharedWith: undefined })).id);
    // What a sheet carries is a list of other sheets, which have new ids now.
    for (const e of file.entities ?? []) {
      const held = itemsOf(e.data);
      if (held.length) await this.updateEntity(ctx, ids.get(e.id)!, { data: { items: held.filter((i) => ids.has(i.id)).map((i) => ({ ...i, id: ids.get(i.id)! })) } });
    }
    for (const t of file.tracks ?? []) ids.set(t.id, (await this.saveTrack(ctx, t)).id);
    for (const a of file.animations ?? []) await this.saveAnimation(ctx, a);
    for (const t of file.tiles ?? []) ids.set(t.id, (await this.saveTile(ctx, t)).id);
    const maps: any[] = file.maps ?? [];
    for (const m of maps) {
      const created = await this.createMap(ctx, { ...m, parentId: null, ambienceTrackId: ids.get(m.ambienceTrackId) ?? null });
      ids.set(m.id, created.id);
      await this.setCells(ctx, created.id, 'revealed', m.revealed ?? [], true);
      await this.setCells(ctx, created.id, 'walls', m.walls ?? [], true);
      if (m.edges?.length && created.gridType === 'square') await this.setEdges(ctx, created.id, m.edges, true);
      if (m.tiles && Object.keys(m.tiles).length) await this.setTileMap(ctx, created.id, m.tiles, ids);
      if (m.areas?.length) await this.setAreas(ctx, created.id, m.areas);
    }
    for (const m of maps) if (m.parentId && ids.has(m.parentId)) await this.updateMap(ctx, ids.get(m.id)!, { parentId: ids.get(m.parentId) });
    for (const t of file.tokens ?? [])
      if (ids.has(t.mapId)) ids.set(t.id, (await this.createToken(ctx, { ...t, mapId: ids.get(t.mapId), entityId: ids.get(t.entityId) ?? null })).id);
    const active = ids.get(file.campaign.activeMapId);
    if (active) await this.updateCampaign(ctx, { activeMapId: active });
    if (file.combat?.active && Array.isArray(file.combat.combatants)) {
      const combatants = this.combatants(file.combat.combatants.map((c: any) => ({ ...c, id: undefined, entityId: ids.get(c.entityId) ?? null, tokenId: ids.get(c.tokenId) ?? null })));
      const index = Math.max(0, file.combat.combatants.findIndex((c: any) => c.id === file.combat.currentId));
      await this.saveCombat(ctx, { active: true, round: int(file.combat.round ?? 1, 'round', 0, 100000), currentId: combatants[index]?.id ?? null, combatants }, 'combat.updated');
    }
    // Scripts come last, so they do not react to the campaign being put together. The importer
    // becomes the author of every script, so a script a player wrote arrives switched off: it
    // would otherwise gain game master authority that nobody decided to give it.
    for (const s of file.scripts ?? []) await saveScript(ctx, { ...s, enabled: s.runAs === 'player' ? false : s.enabled });
    return await this.campaign(campaign.id, true);
  }
}
