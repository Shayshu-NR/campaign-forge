import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Entity, User } from '@campaign-forge/core';
import type { Db } from './db.js';
import type { Ctx, Engine } from './engine.js';
import { HttpError, newId, obj, str } from './util.js';

export const PACK_FORMAT = 'campaign-forge-pack/v1';
export const MAX_PACK_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
const MAX_ENTRY_BYTES = 90_000;

export interface PackInfo {
  id: string; slug: string; version: string; name: string; system: string; description: string;
  license: string; attribution: string; entryCount: number; kinds?: { kind: string; count: number }[];
}
export interface PackEntry { id: string; packId: string; kind: string; name: string; summary: string; data?: Record<string, unknown> }

const packFromRow = (r: any): PackInfo => ({
  id: r.id, slug: r.slug, version: r.version, name: r.name, system: r.system, description: r.description,
  license: r.license, attribution: r.attribution, entryCount: r.entry_count,
});
const entryFromRow = (r: any, full: boolean): PackEntry => ({
  id: r.id, packId: r.pack_id, kind: r.kind, name: r.name, summary: r.summary, ...(full ? { data: JSON.parse(r.data) } : {}),
});

/**
 * Rules content that campaigns copy from: monsters, spells, items and so on. Packs belong to the
 * whole server. Anyone signed in can read them; server admins install and remove them. Adding an
 * entry to a campaign copies it into an ordinary sheet, so later edits never touch the pack.
 */
export class Compendium {
  constructor(private db: Db, private engine: Engine) {}

  async packs(): Promise<PackInfo[]> {
    const kinds = await this.db.all<{ pack_id: string; kind: string; n: number }>('SELECT pack_id, kind, COUNT(*) AS n FROM pack_entries GROUP BY pack_id, kind ORDER BY kind');
    return (await this.db.all('SELECT * FROM packs ORDER BY name')).map((r) => ({
      ...packFromRow(r), kinds: kinds.filter((k) => k.pack_id === r.id).map((k) => ({ kind: k.kind, count: Number(k.n) })),
    }));
  }

  /**
   * Entries whose name contains the query, names starting with it first. Where two packs hold the
   * same name, the pack whose slug sorts first comes first, so a lookup by name gives the same
   * answer after another pack is installed.
   */
  async search(options: { packId?: string; kind?: string; query?: string; limit?: number; offset?: number }): Promise<PackEntry[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const term = (options.query ?? '').trim().toLowerCase().slice(0, 80).replace(/[\\%_]/g, (c) => `\\${c}`);
    // A pack is named by its id, or by its slug, which stays the same when the pack is updated.
    if (options.packId) { where.push('(pack_id = ? OR pack_id = (SELECT id FROM packs WHERE slug = ?))'); params.push(options.packId, options.packId); }
    if (options.kind) { where.push('kind = ?'); params.push(options.kind); }
    if (term) { where.push("name_key LIKE ? ESCAPE '\\'"); params.push(`%${term}%`); }
    const limit = Math.min(Math.max(1, Math.floor(Number(options.limit) || 50)), 200);
    const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
    const rows = await this.db.all(
      `SELECT id, pack_id, kind, name, summary FROM pack_entries ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY CASE WHEN name_key LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, name_key, (SELECT slug FROM packs WHERE packs.id = pack_entries.pack_id) LIMIT ${limit} OFFSET ${offset}`,
      [...params, `${term}%`]);
    return rows.map((r) => entryFromRow(r, false));
  }

  async entry(id: string): Promise<PackEntry> {
    const row = await this.db.get('SELECT * FROM pack_entries WHERE id = ?', [str(id, 'entry id', 40)]);
    if (!row) throw new HttpError(404, 'Compendium entry not found');
    return entryFromRow(row, true);
  }

  /**
   * Copies an entry into the campaign as a sheet. The first time a game master adds an entry of
   * some kind, the pack's template for that kind comes along, unless the campaign has its own.
   */
  async addToCampaign(ctx: Ctx, entryId: string, overrides: any = {}): Promise<Entity> {
    const entry = await this.entry(entryId);
    if (ctx.role === 'gm') {
      const pack = await this.db.get<{ templates: string }>('SELECT templates FROM packs WHERE id = ?', [entry.packId]);
      const template = (JSON.parse(pack!.templates) as any[]).find((t) => t.kind === entry.kind);
      if (template && !(await this.engine.listTemplates(ctx)).some((t) => t.kind === entry.kind)) await this.engine.saveTemplate(ctx, template);
    }
    // A pack lists a monster's attacks as numbers. On a sheet they become abilities: buttons that roll to hit and deal the damage.
    const data = entry.data ?? {};
    const attacks = Array.isArray(data.attacks) ? (data.attacks as any[]).filter((a) => a && typeof a.name === 'string' && typeof a.damage === 'string') : [];
    const abilities = attacks.length && !Array.isArray(data.abilities)
      ? { abilities: attacks.map((a) => ({ name: a.name, description: '', target: 'cell', animation: '', roll: a.damage, effect: 'damage', damageType: typeof a.type === 'string' ? a.type : '', attack: String(a.bonus ?? '') })) }
      : {};
    return this.engine.createEntity(ctx, {
      kind: entry.kind, name: overrides.name ?? entry.name, visibility: overrides.visibility, ownerId: overrides.ownerId,
      data: { ...data, ...abilities, ...(overrides.data && typeof overrides.data === 'object' ? overrides.data : {}) },
    });
  }

  /**
   * Copies into the campaign every entry of a pack that characters can take levels in: its classes,
   * subclasses, species and backgrounds. Sheets the campaign already has by name are left alone.
   */
  async addPaths(ctx: Ctx, packId: string): Promise<{ added: string[] }> {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can do this');
    const rows = await this.db.all<{ id: string; name: string; data: string }>('SELECT id, name, data FROM pack_entries WHERE pack_id = ? AND data LIKE ? ORDER BY kind, name', [str(packId, 'pack id', 40), '%"path":{%']);
    if (!rows.length) throw new HttpError(404, 'That pack has nothing to take levels in');
    const have = new Set((await this.engine.listEntities(ctx)).map((e) => e.name.toLowerCase()));
    const added: string[] = [];
    for (const row of rows) {
      if (have.has(row.name.toLowerCase())) continue;
      added.push((await this.addToCampaign(ctx, row.id, { visibility: 'party' })).name);
    }
    return { added };
  }

  /** Installs a pack file, replacing any installed pack with the same slug. */
  async install(file: unknown): Promise<PackInfo> {
    const f = obj(file, 'pack');
    if (f.format !== PACK_FORMAT) throw new HttpError(400, `This is not a compendium pack (format "${PACK_FORMAT}")`);
    const slug = str(f.slug, 'slug', 60);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new HttpError(400, '"slug" must be lower-case letters, digits and dashes');
    if (!Array.isArray(f.entries) || f.entries.length > MAX_ENTRIES) throw new HttpError(400, `"entries" must be a list of at most ${MAX_ENTRIES} entries`);
    const rows = f.entries.map((raw: unknown, i: number) => {
      const e = obj(raw, `entries[${i}]`);
      const data = JSON.stringify(obj(e.data ?? {}, `entries[${i}].data`));
      if (data.length > MAX_ENTRY_BYTES) throw new HttpError(400, `Entry "${e.name}" is too large`);
      const name = str(e.name, `entries[${i}].name`, 120);
      return [newId(), '', str(e.kind, `entries[${i}].kind`, 40).toLowerCase(), name, name.toLowerCase(), str(e.summary ?? '', 'summary', 200, 0), data];
    });
    const pack = {
      id: newId(), slug, version: str(f.version ?? '1', 'version', 40), name: str(f.name, 'name', 120), system: str(f.system ?? '', 'system', 60, 0),
      description: str(f.description ?? '', 'description', 1000, 0), license: str(f.license ?? '', 'license', 200, 0),
      attribution: str(f.attribution ?? '', 'attribution', 2000, 0), templates: JSON.stringify(Array.isArray(f.templates) ? f.templates : []),
      entry_count: rows.length, created_at: Date.now(),
    };
    await this.db.run('DELETE FROM packs WHERE slug = ?', [slug]);
    const cols = Object.keys(pack);
    await this.db.run(`INSERT INTO packs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, Object.values(pack));
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      for (const r of chunk) r[1] = pack.id;
      await this.db.run(
        `INSERT INTO pack_entries (id, pack_id, kind, name, name_key, summary, data) VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
        chunk.flat());
    }
    return packFromRow(pack);
  }

  async remove(id: string) {
    if (!await this.db.get('SELECT id FROM packs WHERE id = ?', [id])) throw new HttpError(404, 'Pack not found');
    await this.db.run('DELETE FROM packs WHERE id = ?', [id]);
  }

  /** Installs every pack file in a folder that is not installed yet at that version. Returns what it installed. */
  async installFolder(dir: string): Promise<string[]> {
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
    } catch {
      return [];
    }
    const installed: string[] = [];
    for (const name of files) {
      const file = JSON.parse(await readFile(join(dir, name), 'utf8'));
      if (file?.format !== PACK_FORMAT) continue;
      const have = await this.db.get<{ version: string }>('SELECT version FROM packs WHERE slug = ?', [file.slug]);
      if (have?.version === String(file.version ?? '1')) continue;
      await this.install(file);
      installed.push(`${file.slug} ${file.version}`);
    }
    return installed;
  }
}

export function requireAdmin(user: User) {
  if (!user.isAdmin) throw new HttpError(403, 'Only a server admin can do this');
}
