import { randomBytes } from 'node:crypto';
import {
  cellKey, DiceError, roll as rollDice, tokenVisibleToPlayers,
  type Actor, type Campaign, type Combat, type Combatant, type Data, type Entity, type GameEvent,
  type GridMap, type Member, type Role, type RollResult, type Snapshot, type Token, type User,
} from '@campaign-forge/core';
import type { Db } from './db.js';
import { HttpError, int, newId, num, obj, oneOf, str } from './util.js';

/** Who is acting, and with what authority. Every engine command takes one. */
export interface Ctx {
  campaignId: string;
  actor: Actor;
  role: Role;
  userId: string | null;
  /** 0 for people; scripts reacting to an event act at that event's depth + 1. */
  depth: number;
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
  if (Array.isArray(e.audience)) return userId && e.audience.includes(userId) ? { ...base, payload: e.payload } : null;
  if (e.publicPayload !== undefined && e.publicPayload !== null) return { ...base, payload: e.publicPayload };
  return e.audience === 'all' ? { ...base, payload: e.payload } : null;
}

const MAX_DATA_BYTES = 100_000;
const MAX_CASCADE = 500;
const ROLES = ['gm', 'player', 'spectator'] as const;

const entityFromRow = (r: any): Entity => ({
  id: r.id, campaignId: r.campaign_id, kind: r.kind, name: r.name, ownerId: r.owner_id, visibility: r.visibility,
  data: JSON.parse(r.data), gmData: JSON.parse(r.gm_data), updatedAt: r.updated_at,
});
const mapFromRow = (r: any): GridMap => ({
  id: r.id, campaignId: r.campaign_id, parentId: r.parent_id, name: r.name, cols: r.cols, rows: r.rows,
  backgroundUrl: r.background_url, fogEnabled: !!r.fog_enabled, revealed: JSON.parse(r.revealed), walls: JSON.parse(r.walls),
});
const tokenFromRow = (r: any): Token => ({
  id: r.id, campaignId: r.campaign_id, mapId: r.map_id, entityId: r.entity_id, label: r.label,
  x: r.x, y: r.y, size: r.size, color: r.color, hidden: !!r.hidden,
});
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

function publicEntity(e: Entity): Entity | null {
  if (e.visibility !== 'party') return null;
  const { gmData: _secret, ...rest } = e;
  return rest;
}

/** Players do not learn the layout of walls they have not uncovered yet. */
function publicMap(m: GridMap): GridMap {
  if (!m.fogEnabled) return m;
  const revealed = new Set(m.revealed);
  return { ...m, walls: m.walls.filter((w) => revealed.has(w)) };
}

function publicCombat(c: Combat): Combat {
  const combatants = c.combatants.filter((x) => !x.hidden);
  return { ...c, combatants, currentId: combatants.some((x) => x.id === c.currentId) ? c.currentId : null };
}

export class Engine {
  listeners = new Set<(e: StoredEvent) => void>();
  /** Set by the script runner. Called once per event, after the command that caused it has finished its writes. */
  scriptHook: ((e: StoredEvent) => void) | null = null;
  commandHook: ((ctx: Ctx, name: string, args: string[]) => boolean) | null = null;
  private queue: StoredEvent[] = [];
  private draining = false;

  constructor(readonly db: Db) {}

  // ---- membership and permissions -------------------------------------------------------

  roleOf(campaignId: string, userId: string): Role | null {
    const row = this.db.prepare('SELECT role FROM members WHERE campaign_id = ? AND user_id = ?').get(campaignId, userId) as
      | { role: Role } | undefined;
    return row?.role ?? null;
  }

  ctxForUser(campaignId: string, user: User): Ctx {
    const role = this.roleOf(campaignId, user.id);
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

  emit(ctx: Ctx, type: string, payload: unknown, v: Visibility = { audience: 'all' }): StoredEvent {
    const ts = Date.now();
    const info = this.db.prepare(
      'INSERT INTO events (campaign_id, type, payload, public_payload, audience, actor, depth, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      ctx.campaignId, type, JSON.stringify(payload ?? {}),
      v.publicPayload === undefined ? null : JSON.stringify(v.publicPayload),
      typeof v.audience === 'string' ? v.audience : JSON.stringify(v.audience),
      JSON.stringify(ctx.actor), ctx.depth, ts,
    );
    const event: StoredEvent = {
      seq: Number(info.lastInsertRowid), campaignId: ctx.campaignId, type, payload: payload ?? {},
      publicPayload: v.publicPayload, audience: v.audience, actor: ctx.actor, depth: ctx.depth, ts,
    };
    for (const listener of this.listeners) listener(event);
    // Script diagnostics never trigger scripts, so a failing script cannot feed itself.
    if (!type.startsWith('script.')) {
      this.queue.push(event);
      this.drain();
    }
    return event;
  }

  /** Runs scripts for queued events. Scripts emit more events, which join the same queue instead of recursing. */
  private drain() {
    if (this.draining || !this.scriptHook) return;
    this.draining = true;
    let handled = 0;
    try {
      while (this.queue.length) {
        const event = this.queue.shift()!;
        if (++handled > MAX_CASCADE) {
          this.queue.length = 0;
          break;
        }
        this.scriptHook(event);
      }
    } finally {
      this.draining = false;
    }
  }

  events(ctx: Ctx, after: number, limit: number): GameEvent[] {
    const rows = this.db.prepare('SELECT * FROM events WHERE campaign_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(ctx.campaignId, after, Math.min(Math.max(limit, 1), 500));
    return rows.map(eventFromRow).map((e) => viewFor(e, ctx.role, ctx.userId)).filter((e): e is GameEvent => !!e);
  }

  // ---- campaigns ------------------------------------------------------------------------

  private campaignRow(id: string): any {
    const row = this.db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'Campaign not found');
    return row;
  }

  campaign(id: string, forGm: boolean): Campaign {
    const r = this.campaignRow(id);
    return {
      id: r.id, name: r.name, description: r.description, system: r.system, activeMapId: r.active_map_id,
      ...(forGm ? { inviteCode: r.invite_code } : {}),
    };
  }

  members(campaignId: string): Member[] {
    return this.db.prepare(
      'SELECT m.user_id AS userId, u.username, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.campaign_id = ? ORDER BY u.username',
    ).all(campaignId) as Member[];
  }

  listCampaigns(user: User) {
    return this.db.prepare(
      'SELECT c.id, c.name, c.description, c.system, m.role FROM campaigns c JOIN members m ON m.campaign_id = c.id WHERE m.user_id = ? ORDER BY c.created_at DESC',
    ).all(user.id);
  }

  createCampaign(user: User, input: any): Campaign {
    const id = newId();
    this.db.prepare('INSERT INTO campaigns (id, name, description, system, invite_code, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, str(input.name, 'name', 100), str(input.description ?? '', 'description', 2000, 0),
        str(input.system ?? '', 'system', 100, 0), randomBytes(6).toString('base64url'), Date.now());
    this.db.prepare('INSERT INTO members (campaign_id, user_id, role) VALUES (?, ?, ?)').run(id, user.id, 'gm');
    return this.campaign(id, true);
  }

  joinCampaign(user: User, code: unknown): Campaign {
    const row = this.db.prepare('SELECT id FROM campaigns WHERE invite_code = ?').get(String(code ?? '').trim()) as
      | { id: string } | undefined;
    if (!row) throw new HttpError(404, 'That invite code does not match any campaign');
    if (!this.roleOf(row.id, user.id)) {
      this.db.prepare('INSERT INTO members (campaign_id, user_id, role) VALUES (?, ?, ?)').run(row.id, user.id, 'player');
      this.emit(this.ctxForUser(row.id, user), 'member.joined', { members: this.members(row.id) });
    }
    return this.campaign(row.id, false);
  }

  updateCampaign(ctx: Ctx, patch: any): Campaign {
    this.gm(ctx);
    const before = this.campaignRow(ctx.campaignId);
    const next = {
      name: patch.name === undefined ? before.name : str(patch.name, 'name', 100),
      description: patch.description === undefined ? before.description : str(patch.description, 'description', 2000, 0),
      system: patch.system === undefined ? before.system : str(patch.system, 'system', 100, 0),
      activeMapId: patch.activeMapId === undefined ? before.active_map_id : patch.activeMapId,
    };
    if (next.activeMapId !== null) this.map(ctx, next.activeMapId);
    const old = before.active_map_id ? this.map(ctx, before.active_map_id) : null;
    this.db.prepare('UPDATE campaigns SET name = ?, description = ?, system = ?, active_map_id = ? WHERE id = ?')
      .run(next.name, next.description, next.system, next.activeMapId, ctx.campaignId);
    this.emit(ctx, 'campaign.updated', { campaign: this.campaign(ctx.campaignId, true) },
      vis({ campaign: this.campaign(ctx.campaignId, false) }));
    if (next.activeMapId !== before.active_map_id) {
      // Players only ever hold the active map, so switching maps swaps what they can see.
      if (old) this.emit(ctx, 'map.updated', { map: old }, vis({ id: old.id, removed: true }));
      if (next.activeMapId) this.emitMap(ctx, 'map.updated', this.map(ctx, next.activeMapId));
    }
    return this.campaign(ctx.campaignId, true);
  }

  regenerateInvite(ctx: Ctx): Campaign {
    this.gm(ctx);
    this.db.prepare('UPDATE campaigns SET invite_code = ? WHERE id = ?').run(randomBytes(6).toString('base64url'), ctx.campaignId);
    return this.campaign(ctx.campaignId, true);
  }

  setMemberRole(ctx: Ctx, userId: string, roleIn: unknown | null): Member[] {
    this.gm(ctx);
    const current = this.roleOf(ctx.campaignId, userId);
    if (!current) throw new HttpError(404, 'That person is not in this campaign');
    const role = roleIn === null ? null : oneOf(roleIn, 'role', ROLES);
    const gmCount = this.members(ctx.campaignId).filter((m) => m.role === 'gm').length;
    if (current === 'gm' && role !== 'gm' && gmCount === 1) throw new HttpError(400, 'A campaign needs at least one game master');
    if (role) this.db.prepare('UPDATE members SET role = ? WHERE campaign_id = ? AND user_id = ?').run(role, ctx.campaignId, userId);
    else this.db.prepare('DELETE FROM members WHERE campaign_id = ? AND user_id = ?').run(ctx.campaignId, userId);
    const members = this.members(ctx.campaignId);
    this.emit(ctx, 'member.updated', { members, userId, role });
    return members;
  }

  deleteCampaign(ctx: Ctx) {
    this.gm(ctx);
    this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(ctx.campaignId);
  }

  snapshot(ctx: Ctx, me: User): Snapshot {
    const isGm = ctx.role === 'gm';
    const campaign = this.campaign(ctx.campaignId, isGm);
    const allMaps = this.listMapsRaw(ctx.campaignId);
    const maps = isGm ? allMaps : allMaps.filter((m) => m.id === campaign.activeMapId).map(publicMap);
    const allTokens = (this.db.prepare('SELECT * FROM tokens WHERE campaign_id = ?').all(ctx.campaignId) as any[]).map(tokenFromRow);
    const tokens = isGm ? allTokens : allTokens.filter((t) => this.tokenPublic(t, maps.find((m) => m.id === t.mapId), campaign.activeMapId));
    const combat = this.combat(ctx.campaignId);
    const logRows = this.db.prepare(
      "SELECT * FROM events WHERE campaign_id = ? AND type IN ('chat.message', 'dice.rolled') ORDER BY seq DESC LIMIT 200",
    ).all(ctx.campaignId) as any[];
    const lastSeq = (this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM events WHERE campaign_id = ?').get(ctx.campaignId) as { s: number }).s;
    return {
      campaign, role: ctx.role, me, members: this.members(ctx.campaignId),
      entities: this.listEntities(ctx), maps, tokens,
      combat: isGm ? combat : publicCombat(combat),
      log: logRows.reverse().map(eventFromRow).map((e) => viewFor(e, ctx.role, ctx.userId)).filter((e): e is GameEvent => !!e),
      lastSeq,
    };
  }

  // ---- entities -------------------------------------------------------------------------

  private entityRaw(ctx: Ctx, id: string): Entity {
    const row = this.db.prepare('SELECT * FROM entities WHERE id = ? AND campaign_id = ?').get(id, ctx.campaignId);
    const entity = row ? entityFromRow(row) : null;
    // A hidden entity must look exactly like a missing one to players.
    if (!entity || (ctx.role !== 'gm' && entity.visibility !== 'party')) throw new HttpError(404, 'Entity not found');
    return entity;
  }

  entity(ctx: Ctx, id: string): Entity {
    const e = this.entityRaw(ctx, id);
    return ctx.role === 'gm' ? e : publicEntity(e)!;
  }

  listEntities(ctx: Ctx, kind?: string): Entity[] {
    const rows = this.db.prepare('SELECT * FROM entities WHERE campaign_id = ? ORDER BY kind, name').all(ctx.campaignId) as any[];
    const all = rows.map(entityFromRow).filter((e) => !kind || e.kind === kind);
    return ctx.role === 'gm' ? all : all.map(publicEntity).filter((e): e is Entity => !!e);
  }

  private saveEntity(e: Entity) {
    this.db.prepare(
      `INSERT INTO entities (id, campaign_id, kind, name, owner_id, visibility, data, gm_data, updated_at)
       VALUES (@id, @campaignId, @kind, @name, @ownerId, @visibility, @data, @gmData, @updatedAt)
       ON CONFLICT(id) DO UPDATE SET kind = @kind, name = @name, owner_id = @ownerId, visibility = @visibility,
         data = @data, gm_data = @gmData, updated_at = @updatedAt`,
    ).run({ ...e, data: JSON.stringify(e.data), gmData: JSON.stringify(e.gmData ?? {}) });
  }

  private emitEntity(ctx: Ctx, type: string, e: Entity, wasVisible: boolean) {
    const pub = publicEntity(e);
    this.emit(ctx, type, { entity: e }, pub ? vis({ entity: pub }) : wasVisible ? vis({ id: e.id, removed: true }) : vis(undefined));
  }

  createEntity(ctx: Ctx, input: any): Entity {
    this.writer(ctx);
    const isGm = ctx.role === 'gm';
    const entity: Entity = {
      id: newId(), campaignId: ctx.campaignId,
      kind: str(input.kind ?? 'character', 'kind', 40).toLowerCase(),
      name: str(input.name, 'name', 120),
      ownerId: isGm ? (input.ownerId ?? null) : ctx.userId,
      visibility: isGm ? oneOf(input.visibility ?? 'gm', 'visibility', ['gm', 'party'] as const) : 'party',
      data: mergeData({}, input.data ?? {}, 'data'),
      gmData: isGm ? mergeData({}, input.gmData ?? {}, 'gmData') : {},
      updatedAt: Date.now(),
    };
    if (entity.ownerId && !this.roleOf(ctx.campaignId, entity.ownerId)) throw new HttpError(400, 'The owner must be a member of the campaign');
    this.saveEntity(entity);
    this.emitEntity(ctx, 'entity.created', entity, false);
    return isGm ? entity : publicEntity(entity)!;
  }

  updateEntity(ctx: Ctx, id: string, patch: any): Entity {
    this.writer(ctx);
    const before = this.entityRaw(ctx, id);
    const isGm = ctx.role === 'gm';
    if (!isGm && before.ownerId !== ctx.userId) throw new HttpError(403, 'You can only edit sheets you own');
    if (!isGm && (patch.gmData !== undefined || patch.visibility !== undefined || patch.ownerId !== undefined))
      throw new HttpError(403, 'Only the game master can change secrets, visibility or ownership');
    const next: Entity = {
      ...before,
      name: patch.name === undefined ? before.name : str(patch.name, 'name', 120),
      kind: patch.kind === undefined ? before.kind : str(patch.kind, 'kind', 40).toLowerCase(),
      data: patch.data === undefined ? before.data : mergeData(before.data, patch.data, 'data'),
      gmData: patch.gmData === undefined ? before.gmData : mergeData(before.gmData ?? {}, patch.gmData, 'gmData'),
      visibility: patch.visibility === undefined ? before.visibility : oneOf(patch.visibility, 'visibility', ['gm', 'party'] as const),
      ownerId: patch.ownerId === undefined ? before.ownerId : patch.ownerId,
      updatedAt: Date.now(),
    };
    if (next.ownerId && !this.roleOf(ctx.campaignId, next.ownerId)) throw new HttpError(400, 'The owner must be a member of the campaign');
    this.saveEntity(next);
    this.emitEntity(ctx, 'entity.updated', next, before.visibility === 'party');
    return isGm ? next : publicEntity(next)!;
  }

  deleteEntity(ctx: Ctx, id: string) {
    this.writer(ctx);
    const e = this.entityRaw(ctx, id);
    if (ctx.role !== 'gm' && e.ownerId !== ctx.userId) throw new HttpError(403, 'You can only delete sheets you own');
    this.db.prepare('DELETE FROM entities WHERE id = ?').run(id);
    this.db.prepare('UPDATE tokens SET entity_id = NULL WHERE entity_id = ?').run(id);
    this.emit(ctx, 'entity.deleted', { id }, e.visibility === 'party' ? vis({ id }) : vis(undefined));
  }

  // ---- maps -----------------------------------------------------------------------------

  private listMapsRaw(campaignId: string): GridMap[] {
    return (this.db.prepare('SELECT * FROM maps WHERE campaign_id = ? ORDER BY name').all(campaignId) as any[]).map(mapFromRow);
  }

  private activeMapId(campaignId: string): string | null {
    return this.campaignRow(campaignId).active_map_id;
  }

  listMaps(ctx: Ctx): GridMap[] {
    const maps = this.listMapsRaw(ctx.campaignId);
    return ctx.role === 'gm' ? maps : maps.filter((m) => m.id === this.activeMapId(ctx.campaignId)).map(publicMap);
  }

  map(ctx: Ctx, id: string): GridMap {
    const row = this.db.prepare('SELECT * FROM maps WHERE id = ? AND campaign_id = ?').get(id, ctx.campaignId);
    if (!row || (ctx.role !== 'gm' && id !== this.activeMapId(ctx.campaignId))) throw new HttpError(404, 'Map not found');
    return ctx.role === 'gm' ? mapFromRow(row) : publicMap(mapFromRow(row));
  }

  private saveMap(m: GridMap) {
    this.db.prepare(
      `INSERT INTO maps (id, campaign_id, parent_id, name, cols, rows, background_url, fog_enabled, revealed, walls)
       VALUES (@id, @campaignId, @parentId, @name, @cols, @rows, @backgroundUrl, @fog, @revealed, @walls)
       ON CONFLICT(id) DO UPDATE SET parent_id = @parentId, name = @name, cols = @cols, rows = @rows,
         background_url = @backgroundUrl, fog_enabled = @fog, revealed = @revealed, walls = @walls`,
    ).run({ ...m, fog: m.fogEnabled ? 1 : 0, revealed: JSON.stringify(m.revealed), walls: JSON.stringify(m.walls), fogEnabled: undefined });
  }

  private tokenPublic(t: Token, map: GridMap | undefined, activeMapId: string | null): boolean {
    return !!map && map.id === activeMapId && tokenVisibleToPlayers(t, map);
  }

  private tokensOn(mapId: string): Token[] {
    return (this.db.prepare('SELECT * FROM tokens WHERE map_id = ?').all(mapId) as any[]).map(tokenFromRow);
  }

  /** Map events reach players only for the active map, and carry the tokens they may now see on it. */
  private emitMap(ctx: Ctx, type: string, map: GridMap) {
    const active = this.activeMapId(ctx.campaignId);
    const publicPayload = map.id === active
      ? { map: publicMap(map), tokens: this.tokensOn(map.id).filter((t) => this.tokenPublic(t, map, active)) }
      : undefined;
    this.emit(ctx, type, { map }, vis(publicPayload));
  }

  createMap(ctx: Ctx, input: any): GridMap {
    this.gm(ctx);
    const map: GridMap = {
      id: newId(), campaignId: ctx.campaignId, parentId: input.parentId ?? null,
      name: str(input.name, 'name', 120), cols: int(input.cols ?? 24, 'cols', 1, 200), rows: int(input.rows ?? 16, 'rows', 1, 200),
      backgroundUrl: input.backgroundUrl ? str(input.backgroundUrl, 'backgroundUrl', 2000) : null,
      fogEnabled: !!input.fogEnabled, revealed: [], walls: [],
    };
    if (map.parentId) this.map(ctx, map.parentId);
    this.saveMap(map);
    this.emitMap(ctx, 'map.created', map);
    if (!this.activeMapId(ctx.campaignId)) this.updateCampaign(ctx, { activeMapId: map.id });
    return map;
  }

  updateMap(ctx: Ctx, id: string, patch: any): GridMap {
    this.gm(ctx);
    const before = this.map(ctx, id);
    const next: GridMap = {
      ...before,
      name: patch.name === undefined ? before.name : str(patch.name, 'name', 120),
      cols: patch.cols === undefined ? before.cols : int(patch.cols, 'cols', 1, 200),
      rows: patch.rows === undefined ? before.rows : int(patch.rows, 'rows', 1, 200),
      parentId: patch.parentId === undefined ? before.parentId : patch.parentId,
      backgroundUrl: patch.backgroundUrl === undefined ? before.backgroundUrl : patch.backgroundUrl ? str(patch.backgroundUrl, 'backgroundUrl', 2000) : null,
      fogEnabled: patch.fogEnabled === undefined ? before.fogEnabled : !!patch.fogEnabled,
    };
    if (next.parentId === id) throw new HttpError(400, 'A map cannot be its own parent');
    if (next.parentId) this.map(ctx, next.parentId);
    this.saveMap(next);
    this.emitMap(ctx, 'map.updated', next);
    return next;
  }

  /** Adds or removes cells from a map layer: 'revealed' (fog of war) or 'walls'. */
  setCells(ctx: Ctx, id: string, layerIn: unknown, cellsIn: unknown, on: boolean): GridMap {
    this.gm(ctx);
    const layer = oneOf(layerIn, 'layer', ['revealed', 'walls'] as const);
    const map = this.map(ctx, id);
    if (!Array.isArray(cellsIn) || cellsIn.length > 40_000) throw new HttpError(400, '"cells" must be a list of [x, y] pairs');
    const set = new Set(map[layer]);
    for (const cell of cellsIn) {
      const [x, y] = typeof cell === 'string' ? cell.split(',').map(Number) : (cell as number[]);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x! < 0 || y! < 0 || x! >= map.cols || y! >= map.rows) continue;
      if (on) set.add(cellKey(x!, y!));
      else set.delete(cellKey(x!, y!));
    }
    const next = { ...map, [layer]: [...set] };
    this.saveMap(next);
    this.emitMap(ctx, 'map.updated', next);
    return next;
  }

  deleteMap(ctx: Ctx, id: string) {
    this.gm(ctx);
    this.map(ctx, id);
    const wasActive = this.activeMapId(ctx.campaignId) === id;
    if (wasActive) this.db.prepare('UPDATE campaigns SET active_map_id = NULL WHERE id = ?').run(ctx.campaignId);
    this.db.prepare('UPDATE maps SET parent_id = NULL WHERE parent_id = ?').run(id);
    this.db.prepare('DELETE FROM maps WHERE id = ?').run(id);
    this.emit(ctx, 'map.deleted', { id }, wasActive ? vis({ id }) : vis(undefined));
    if (wasActive)
      this.emit(ctx, 'campaign.updated', { campaign: this.campaign(ctx.campaignId, true) }, vis({ campaign: this.campaign(ctx.campaignId, false) }));
  }

  // ---- tokens ---------------------------------------------------------------------------

  private tokenRaw(ctx: Ctx, id: string): { token: Token; map: GridMap; visible: boolean } {
    const row = this.db.prepare('SELECT * FROM tokens WHERE id = ? AND campaign_id = ?').get(id, ctx.campaignId);
    if (!row) throw new HttpError(404, 'Token not found');
    const token = tokenFromRow(row);
    const map = mapFromRow(this.db.prepare('SELECT * FROM maps WHERE id = ?').get(token.mapId));
    const visible = this.tokenPublic(token, map, this.activeMapId(ctx.campaignId));
    if (ctx.role !== 'gm' && !visible) throw new HttpError(404, 'Token not found');
    return { token, map, visible };
  }

  token(ctx: Ctx, id: string): Token {
    return this.tokenRaw(ctx, id).token;
  }

  listTokens(ctx: Ctx, mapId?: string): Token[] {
    const active = this.activeMapId(ctx.campaignId);
    const maps = new Map(this.listMapsRaw(ctx.campaignId).map((m) => [m.id, m]));
    const all = (this.db.prepare('SELECT * FROM tokens WHERE campaign_id = ?').all(ctx.campaignId) as any[]).map(tokenFromRow);
    return all.filter((t) => (!mapId || t.mapId === mapId) && (ctx.role === 'gm' || this.tokenPublic(t, maps.get(t.mapId), active)));
  }

  private saveToken(t: Token) {
    this.db.prepare(
      `INSERT INTO tokens (id, campaign_id, map_id, entity_id, label, x, y, size, color, hidden)
       VALUES (@id, @campaignId, @mapId, @entityId, @label, @x, @y, @size, @color, @hidden)
       ON CONFLICT(id) DO UPDATE SET entity_id = @entityId, label = @label, x = @x, y = @y, size = @size, color = @color, hidden = @hidden`,
    ).run({ ...t, hidden: t.hidden ? 1 : 0 });
  }

  private emitToken(ctx: Ctx, type: string, token: Token, map: GridMap, wasVisible: boolean, extra: object = {}) {
    const visible = this.tokenPublic(token, map, this.activeMapId(ctx.campaignId));
    this.emit(ctx, type, { token, ...extra },
      visible ? vis({ token, ...extra }) : wasVisible ? vis({ id: token.id, removed: true }) : vis(undefined));
  }

  createToken(ctx: Ctx, input: any): Token {
    this.gm(ctx);
    const map = this.map(ctx, str(input.mapId, 'mapId', 40));
    const token: Token = {
      id: newId(), campaignId: ctx.campaignId, mapId: map.id, entityId: input.entityId ?? null,
      label: str(input.label, 'label', 60), x: int(input.x ?? 0, 'x', 0, map.cols - 1), y: int(input.y ?? 0, 'y', 0, map.rows - 1),
      size: int(input.size ?? 1, 'size', 1, 8), color: str(input.color ?? '#3d5a80', 'color', 30), hidden: !!input.hidden,
    };
    if (token.entityId) this.entityRaw(ctx, token.entityId);
    this.saveToken(token);
    this.emitToken(ctx, 'token.created', token, map, false);
    return token;
  }

  updateToken(ctx: Ctx, id: string, patch: any): Token {
    this.writer(ctx);
    const { token: before, map, visible } = this.tokenRaw(ctx, id);
    const isGm = ctx.role === 'gm';
    const moveOnly = Object.keys(patch).every((k) => k === 'x' || k === 'y');
    if (!isGm) {
      const owner = before.entityId
        ? (this.db.prepare('SELECT owner_id FROM entities WHERE id = ?').get(before.entityId) as { owner_id: string | null } | undefined)?.owner_id
        : null;
      if (!moveOnly || !owner || owner !== ctx.userId) throw new HttpError(403, 'You can only move tokens for sheets you own');
    }
    const next: Token = {
      ...before,
      x: patch.x === undefined ? before.x : int(patch.x, 'x', 0, map.cols - 1),
      y: patch.y === undefined ? before.y : int(patch.y, 'y', 0, map.rows - 1),
      label: patch.label === undefined ? before.label : str(patch.label, 'label', 60),
      size: patch.size === undefined ? before.size : int(patch.size, 'size', 1, 8),
      color: patch.color === undefined ? before.color : str(patch.color, 'color', 30),
      hidden: patch.hidden === undefined ? before.hidden : !!patch.hidden,
      entityId: patch.entityId === undefined ? before.entityId : patch.entityId,
    };
    if (!isGm && map.walls.includes(cellKey(next.x, next.y))) throw new HttpError(400, 'A wall is in the way');
    if (next.entityId && next.entityId !== before.entityId) this.entityRaw(ctx, next.entityId);
    this.saveToken(next);
    const moved = next.x !== before.x || next.y !== before.y;
    this.emitToken(ctx, moved && moveOnly ? 'token.moved' : 'token.updated', next, map, visible,
      moved ? { from: { x: before.x, y: before.y } } : {});
    return next;
  }

  deleteToken(ctx: Ctx, id: string) {
    this.gm(ctx);
    const { visible } = this.tokenRaw(ctx, id);
    this.db.prepare('DELETE FROM tokens WHERE id = ?').run(id);
    this.emit(ctx, 'token.deleted', { id }, visible ? vis({ id }) : vis(undefined));
  }

  // ---- combat ---------------------------------------------------------------------------

  combat(campaignId: string): Combat {
    return JSON.parse(this.campaignRow(campaignId).combat);
  }

  viewCombat(ctx: Ctx): Combat {
    const c = this.combat(ctx.campaignId);
    return ctx.role === 'gm' ? c : publicCombat(c);
  }

  private saveCombat(ctx: Ctx, combat: Combat, type: string, extra: (c: Combat) => object = () => ({})) {
    this.db.prepare('UPDATE campaigns SET combat = ? WHERE id = ?').run(JSON.stringify(combat), ctx.campaignId);
    const pub = publicCombat(combat);
    this.emit(ctx, type, { combat, ...extra(combat) }, vis({ combat: pub, ...extra(pub) }));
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

  startCombat(ctx: Ctx, input: any): Combat {
    this.gm(ctx);
    const combatants = this.combatants(input.combatants ?? []);
    const combat: Combat = { active: true, round: 1, currentId: combatants[0]?.id ?? null, combatants };
    this.saveCombat(ctx, combat, 'combat.started');
    if (combat.currentId) this.emitTurn(ctx, combat);
    return combat;
  }

  /** Replaces the combatant list mid-fight (reinforcements, deaths, re-rolled initiative). */
  updateCombat(ctx: Ctx, input: any): Combat {
    this.gm(ctx);
    const before = this.combat(ctx.campaignId);
    if (!before.active) throw new HttpError(400, 'No combat is running');
    const combatants = this.combatants(input.combatants ?? []);
    const currentId = combatants.some((c) => c.id === before.currentId) ? before.currentId : (combatants[0]?.id ?? null);
    const combat = { ...before, combatants, currentId };
    this.saveCombat(ctx, combat, 'combat.updated');
    return combat;
  }

  private emitTurn(ctx: Ctx, combat: Combat) {
    const pub = publicCombat(combat);
    this.emit(ctx, 'turn.started', { combat, round: combat.round, ...this.current(combat) },
      vis({ combat: pub, round: combat.round, ...this.current(pub) }));
  }

  nextTurn(ctx: Ctx): Combat {
    this.writer(ctx);
    const before = this.combat(ctx.campaignId);
    if (!before.active || !before.combatants.length) throw new HttpError(400, 'No combat is running');
    const index = before.combatants.findIndex((c) => c.id === before.currentId);
    if (ctx.role !== 'gm') {
      const entityId = before.combatants[index]?.entityId;
      const owner = entityId
        ? (this.db.prepare('SELECT owner_id FROM entities WHERE id = ?').get(entityId) as { owner_id: string | null } | undefined)?.owner_id
        : null;
      if (!owner || owner !== ctx.userId) throw new HttpError(403, 'You can only end your own turn');
    }
    const nextIndex = (index + 1) % before.combatants.length;
    const wrapped = nextIndex <= index;
    const combat: Combat = { ...before, currentId: before.combatants[nextIndex]!.id, round: before.round + (wrapped ? 1 : 0) };
    this.db.prepare('UPDATE campaigns SET combat = ? WHERE id = ?').run(JSON.stringify(combat), ctx.campaignId);
    if (wrapped) this.emit(ctx, 'round.started', { combat, round: combat.round }, vis({ combat: publicCombat(combat), round: combat.round }));
    this.emitTurn(ctx, combat);
    return combat;
  }

  endCombat(ctx: Ctx): Combat {
    this.gm(ctx);
    const combat: Combat = { active: false, round: 0, currentId: null, combatants: [] };
    this.saveCombat(ctx, combat, 'combat.ended');
    return combat;
  }

  // ---- dice and chat --------------------------------------------------------------------

  roll(ctx: Ctx, exprIn: unknown, opts: any = {}): RollResult {
    this.writer(ctx);
    const expr = str(exprIn, 'expr', 200);
    const vars: Record<string, number> = {};
    if (opts.entityId) {
      // Numeric sheet fields become @variables, so "1d20+@str" works in any game system.
      const e = this.entity(ctx, opts.entityId);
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
    const audience = opts.secret ? (ctx.userId ? [ctx.userId] : 'gm') : 'all';
    this.emit(ctx, 'dice.rolled', { ...result, label, secret: !!opts.secret }, { audience });
    return result;
  }

  chat(ctx: Ctx, textIn: unknown, opts: any = {}) {
    this.writer(ctx);
    const text = str(textIn, 'text', 2000);
    this.emit(ctx, 'chat.message', { text }, { audience: opts.gmOnly ? 'gm' : 'all' });
    if (text.startsWith('!') && ctx.actor.type === 'user') {
      const [name = '', ...args] = text.slice(1).trim().split(/\s+/);
      const handled = !!name && !!this.commandHook?.(ctx, name.toLowerCase(), args);
      if (!handled) {
        const system: Ctx = { ...ctx, actor: { type: 'system', id: 'system', name: 'Campaign Forge' } };
        this.emit(system, 'chat.message', { text: `No script provides the command "!${name}".` }, { audience: ctx.userId ? [ctx.userId] : 'gm' });
      }
    }
  }

  // ---- import and export ----------------------------------------------------------------

  exportCampaign(ctx: Ctx) {
    this.gm(ctx);
    const c = this.campaign(ctx.campaignId, false);
    return {
      format: 'campaign-forge/v1',
      campaign: { name: c.name, description: c.description, system: c.system, activeMapId: c.activeMapId },
      entities: this.listEntities(ctx).map(({ campaignId: _c, updatedAt: _u, ownerId: _o, ...e }) => e),
      maps: this.listMapsRaw(ctx.campaignId).map(({ campaignId: _c, ...m }) => m),
      tokens: this.listTokens(ctx).map(({ campaignId: _c, ...t }) => t),
      scripts: (this.db.prepare('SELECT name, source, enabled FROM scripts WHERE campaign_id = ?').all(ctx.campaignId) as any[])
        .map((s) => ({ name: s.name, source: s.source, enabled: !!s.enabled })),
    };
  }

  /** Creates a new campaign from an export file. Ids are regenerated and references remapped. */
  importCampaign(user: User, file: any, saveScript: (ctx: Ctx, input: any) => unknown): Campaign {
    if (obj(file, 'file').format !== 'campaign-forge/v1') throw new HttpError(400, 'This is not a Campaign Forge export (format "campaign-forge/v1")');
    const campaign = this.createCampaign(user, obj(file.campaign, 'campaign'));
    const ctx = this.ctxForUser(campaign.id, user);
    const ids = new Map<string, string>();
    for (const e of file.entities ?? []) ids.set(e.id, this.createEntity(ctx, { ...e, ownerId: null }).id);
    const maps: any[] = file.maps ?? [];
    for (const m of maps) {
      const created = this.createMap(ctx, { ...m, parentId: null });
      ids.set(m.id, created.id);
      this.setCells(ctx, created.id, 'revealed', m.revealed ?? [], true);
      this.setCells(ctx, created.id, 'walls', m.walls ?? [], true);
    }
    for (const m of maps) if (m.parentId && ids.has(m.parentId)) this.updateMap(ctx, ids.get(m.id)!, { parentId: ids.get(m.parentId) });
    for (const t of file.tokens ?? [])
      if (ids.has(t.mapId)) this.createToken(ctx, { ...t, mapId: ids.get(t.mapId), entityId: ids.get(t.entityId) ?? null });
    const active = ids.get(file.campaign.activeMapId);
    if (active) this.updateCampaign(ctx, { activeMapId: active });
    for (const s of file.scripts ?? []) saveScript(ctx, s);
    return this.campaign(campaign.id, true);
  }
}
