import {
  changedFields, fieldOf, sameValue, SYNC_FORMAT,
  type SyncChange, type SyncDoc, type SyncProblem, type SyncResult, type SyncType,
} from '@campaign-forge/core';
import type { Ctx, Engine } from './engine.js';
import type { ScriptRunner } from './scripts.js';
import { HttpError } from './util.js';

const MAX_CHANGES = 5000;
/** Creation and update order: things come after what they refer to. Deletion runs the other way. */
const ORDER: SyncType[] = ['templates', 'entities', 'maps', 'tokens', 'scripts', 'sessions', 'campaign'];
const label = (item: Record<string, any> | null | undefined) => String(item?.name ?? item?.title ?? item?.label ?? item?.kind ?? '');

/** Reads a campaign as a sync document and applies changes pushed back by the command line tool. */
export class Sync {
  constructor(private engine: Engine, private scripts: ScriptRunner) {}

  async pull(ctx: Ctx): Promise<SyncDoc> {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only a game master can sync a campaign');
    const e = this.engine;
    const file = await e.exportCampaign(ctx);
    const members = await e.members(ctx.campaignId);
    const entities = await e.listEntities(ctx);
    const owners = new Map(entities.map((x) => [x.id, x.ownerId]));
    const scripts = (await this.scripts.list(ctx)).filter((s) => s.runAs === 'gm');
    const sessions = await e.listSessions(ctx);
    return {
      format: SYNC_FORMAT, campaignId: ctx.campaignId, seq: await e.currentSeq(ctx.campaignId),
      members: members.map((m) => ({ id: m.userId, username: m.username, role: m.role })),
      campaign: file.campaign,
      templates: (await e.listTemplates(ctx)).map(({ id, kind, name, fields }) => ({ id, kind, name, fields })),
      entities: file.entities.map((x: any) => ({
        id: x.id, kind: x.kind, name: x.name, ownerId: owners.get(x.id) ?? null, visibility: x.visibility, data: x.data, gmData: x.gmData ?? {}, body: x.body,
      })),
      maps: file.maps.map(({ visible: _seen, ambienceTrackId: _music, ...m }: any) => m),
      tokens: file.tokens,
      scripts: scripts.map(({ id, name, source, enabled }) => ({ id, name, source, enabled })),
      sessions: sessions.map(({ id, title, scheduledAt, recap, gmNotes, status }) => ({ id, title, scheduledAt, recap, gmNotes: gmNotes ?? '', status })),
    };
  }

  async push(ctx: Ctx, input: any): Promise<SyncResult> {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only a game master can sync a campaign');
    if (input?.format !== SYNC_FORMAT) throw new HttpError(400, `Expected format "${SYNC_FORMAT}". Update the command line tool or the server so they match.`);
    if (!Array.isArray(input.changes) || input.changes.length > MAX_CHANGES) throw new HttpError(400, `"changes" must be a list of at most ${MAX_CHANGES} changes`);
    const changes: SyncChange[] = input.changes.map((c: any) => {
      if (!c || !ORDER.includes(c.type) || typeof c.id !== 'string' || (!c.base && !c.next)) throw new HttpError(400, 'Each change needs a type, an id, and a base or a next version');
      return { type: c.type, id: c.id, base: c.base ?? null, next: c.next ?? null };
    });

    const doc = await this.pull(ctx);
    const current = (c: SyncChange): Record<string, any> | undefined =>
      c.type === 'campaign' ? doc.campaign : (doc[c.type] as any[]).find((i) => i.id === c.id);

    // What each change really asks for, given what the server holds now.
    const result: SyncResult = { applied: false, conflicts: [], errors: [], created: 0, updated: 0, deleted: 0, ids: {} };
    const plan: { change: SyncChange; action: 'create' | 'update' | 'delete'; fields: string[] }[] = [];
    for (const change of changes) {
      const now = current(change);
      const problem = (message: string) => result.conflicts.push({ type: change.type, id: change.id, name: label(change.next ?? change.base), message });
      if (!change.base) {
        if (!now) plan.push({ change, action: 'create', fields: [] });
        else if (changedFields(now, change.next!).length) problem('Something with this id already exists on the server');
      } else if (!change.next) {
        if (!now) continue;
        const theirs = changedFields(change.base, now);
        if (theirs.length && !input.force) problem(`Deleted here, but changed on the server since the last pull (${theirs.join(', ')})`);
        else plan.push({ change, action: 'delete', fields: [] });
      } else if (!now) {
        if (input.force) plan.push({ change: { ...change, base: null }, action: 'create', fields: [] });
        else problem('Changed here, but deleted on the server since the last pull');
      } else {
        const mine = changedFields(change.base, change.next).filter((f) => !sameValue(fieldOf(now, f), fieldOf(change.next!, f)));
        const clash = mine.filter((f) => !sameValue(fieldOf(now, f), fieldOf(change.base!, f)));
        if (clash.length && !input.force) problem(`Changed both here and on the server since the last pull (${clash.join(', ')})`);
        else if (mine.length) plan.push({ change, action: 'update', fields: mine });
      }
    }
    if (result.conflicts.length || input.dryRun) {
      for (const p of plan) result[p.action === 'create' ? 'created' : p.action === 'update' ? 'updated' : 'deleted']++;
      return result;
    }

    const ids = new Map<string, string>();
    const ref = (id: unknown) => (typeof id === 'string' ? ids.get(id) ?? id : id ?? null);
    const attempt = async (p: (typeof plan)[number], fn: () => Promise<void>) => {
      try {
        await fn();
        result[p.action === 'create' ? 'created' : p.action === 'update' ? 'updated' : 'deleted']++;
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        result.errors.push({ type: p.change.type, id: p.change.id, name: label(p.change.next ?? p.change.base), message: err.message });
      }
    };
    for (const type of ORDER) {
      for (const p of plan.filter((x) => x.change.type === type && x.action !== 'delete')) {
        await attempt(p, async () => {
          const created = await this.write(ctx, p.change, p.fields, current(p.change), ref);
          if (created) ids.set(p.change.id, created);
        });
      }
    }
    for (const type of [...ORDER].reverse()) {
      for (const p of plan.filter((x) => x.change.type === type && x.action === 'delete')) {
        await attempt(p, async () => {
          try {
            await this.remove(ctx, p.change);
          } catch (err) {
            // Deleting a map takes its tokens with it, so a token may already be gone.
            if (!(err instanceof HttpError) || err.status !== 404) throw err;
          }
        });
      }
    }
    result.applied = true;
    result.ids = Object.fromEntries(ids);
    return result;
  }

  /** Creates or updates one item. Returns the new id when it created something. */
  private async write(ctx: Ctx, change: SyncChange, fields: string[], now: Record<string, any> | undefined, ref: (id: unknown) => any): Promise<string | void> {
    const e = this.engine;
    const next = change.next!;
    const creating = !change.base;
    /** For updates, only the fields that changed here; for new items, everything. */
    const patch = (names: string[]) => Object.fromEntries(names.filter((n) => creating ? next[n] !== undefined : fields.includes(n)).map((n) => [n, next[n]]));
    /** A merge patch for a sheet's data: changed keys, with null for removed ones. */
    const data = (name: 'data' | 'gmData') => {
      if (creating) return next[name] ?? {};
      const keys = fields.filter((f) => f.startsWith(`${name}.`)).map((f) => f.slice(name.length + 1));
      return keys.length ? Object.fromEntries(keys.map((k) => [k, (next[name] ?? {})[k] ?? null])) : undefined;
    };
    switch (change.type) {
      case 'campaign': {
        const p = patch(['name', 'description', 'system', 'calendar', 'combatRules', 'progression']);
        if (creating || fields.includes('activeMapId')) Object.assign(p, { activeMapId: ref(next.activeMapId) });
        if (Object.keys(p).length) await e.updateCampaign(ctx, p);
        if (fields.includes('time')) await e.setTime(ctx, { time: next.time });
        return;
      }
      case 'templates':
        if (creating) return (await e.saveTemplate(ctx, next)).id;
        await e.saveTemplate(ctx, patch(['kind', 'name', 'fields']), change.id);
        return;
      case 'entities': {
        const p = { ...patch(['kind', 'name', 'ownerId', 'visibility', 'body']), data: data('data'), gmData: data('gmData') };
        if (creating) return (await e.createEntity(ctx, p)).id;
        await e.updateEntity(ctx, change.id, p);
        return;
      }
      case 'maps': {
        const p = patch(['name', 'cols', 'rows', 'gridType', 'cellUnits', 'unitName', 'backgroundUrl', 'fogEnabled', 'vision', 'dark', 'gridShown', 'view']);
        if (creating || fields.includes('parentId')) Object.assign(p, { parentId: ref(next.parentId) });
        const id = creating ? (await e.createMap(ctx, p)).id : change.id;
        if (!creating && Object.keys(p).length) await e.updateMap(ctx, id, p);
        for (const layer of ['walls', 'revealed'] as const) {
          if (!creating && !fields.includes(layer)) continue;
          const want = new Set<string>(next[layer] ?? []);
          const have = new Set<string>(creating ? [] : now?.[layer] ?? []);
          const add = [...want].filter((c) => !have.has(c)), drop = [...have].filter((c) => !want.has(c));
          if (drop.length) await e.setCells(ctx, id, layer, drop, false);
          if (add.length) await e.setCells(ctx, id, layer, add, true);
        }
        if ((creating && next.edges?.length) || (!creating && fields.includes('edges'))) {
          const want = new Set<string>(next.edges ?? []);
          const have = new Set<string>(creating ? [] : now?.edges ?? []);
          const add = [...want].filter((c) => !have.has(c)), drop = [...have].filter((c) => !want.has(c));
          if (drop.length) await e.setEdges(ctx, id, drop, false);
          if (add.length) await e.setEdges(ctx, id, add, true);
        }
        if ((creating && next.tiles) || fields.includes('tiles')) await e.setTileMap(ctx, id, next.tiles ?? {});
        if ((creating && next.areas) || fields.includes('areas')) await e.setAreas(ctx, id, next.areas ?? []);
        if (creating || fields.includes('drawings')) {
          const want: any[] = next.drawings ?? [];
          const have: any[] = creating ? [] : now?.drawings ?? [];
          for (const d of have) if (!want.some((w) => sameValue(w, d))) await e.removeDrawing(ctx, id, d.id);
          for (const d of want) if (!have.some((h) => sameValue(h, d))) await e.addDrawing(ctx, id, d);
        }
        return creating ? id : undefined;
      }
      case 'tokens': {
        const p = patch(['label', 'x', 'y', 'size', 'color', 'hidden', 'imageUrl', 'sight', 'light', 'darkvision', 'motion']);
        if (creating || fields.includes('entityId')) Object.assign(p, { entityId: ref(next.entityId) });
        if (creating) return (await e.createToken(ctx, { ...p, mapId: ref(next.mapId) })).id;
        if (fields.includes('mapId')) throw new HttpError(400, 'A token cannot move to another map. Delete it and add a new one there.');
        await e.updateToken(ctx, change.id, p);
        return;
      }
      case 'scripts':
        if (creating) return (await this.scripts.create(ctx, next)).id;
        await this.scripts.update(ctx, change.id, patch(['name', 'source', 'enabled']));
        return;
      case 'sessions': {
        const p = patch(['title', 'scheduledAt', 'recap', 'gmNotes']);
        if (creating) return (await e.createSession(ctx, p)).id;
        if (Object.keys(p).length) await e.updateSession(ctx, change.id, p);
        return;
      }
    }
  }

  private async remove(ctx: Ctx, change: SyncChange) {
    const e = this.engine;
    switch (change.type) {
      case 'campaign': throw new HttpError(400, 'A push cannot delete the campaign');
      case 'templates': return e.deleteTemplate(ctx, change.id);
      case 'entities': return e.deleteEntity(ctx, change.id);
      case 'maps': return e.deleteMap(ctx, change.id);
      case 'tokens': return e.deleteToken(ctx, change.id);
      case 'scripts': return this.scripts.remove(ctx, change.id);
      case 'sessions': return e.deleteSession(ctx, change.id);
    }
  }
}
