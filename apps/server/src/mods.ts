import type { Json } from '@campaign-forge/core';
import type { Ctx, Engine } from './engine.js';
import type { ScriptRunner } from './scripts.js';
import { HttpError, newId, obj, str } from './util.js';

/**
 * A mod is one file that changes how a campaign plays: scripts (rules, commands, reactions),
 * sheets (classes, items, monsters, tables, pages) and sheet templates, with settings its author
 * exposes for the game master to fill in. It is installed into one campaign, can be updated in
 * place, switched off, and removed again without leaving its scripts behind.
 */

export const MOD_FORMAT = 'campaign-forge-mod';
export const MAX_MOD_BYTES = 2_000_000;

export interface ModSetting {
  key: string;
  label: string;
  type: 'number' | 'text' | 'boolean' | 'choice';
  options?: string[];
  default: Json;
  help?: string;
}
/** A button that runs one of the campaign's script commands when pressed. */
export interface ModButton {
  label: string;
  /** The command, as typed after "!" in the log. */
  command: string;
  args: string[];
  /** Asked before the command runs, for buttons that should not be pressed by accident. */
  confirm?: string;
}
/** Where a panel or button appears, and for whom. */
export interface ModPlace {
  /** "table": beside the map. "sheet": on sheets, where the sheet's id is added to the command's arguments. */
  where: 'table' | 'sheet';
  for: 'everyone' | 'gm';
  /** For "sheet": only on sheets of these kinds. Empty for all. */
  kinds: string[];
}
export interface ModPanel extends ModPlace {
  id: string;
  title: string;
  /** Markdown, shown until a script puts something else there. */
  body: string;
  buttons: ModButton[];
}
export interface ModUi { panels: ModPanel[]; buttons: (ModButton & ModPlace)[] }
/** What a script puts in a panel. */
export interface PanelContent { title?: string; body?: string; buttons?: ModButton[] }

/** What the app draws for one person: every enabled mod's panels and buttons that are meant for them. */
export interface UiForMember {
  panels: { mod: string; modName: string; id: string; where: 'table' | 'sheet'; kinds: string[]; title: string; body: string; buttons: { label: string; confirm?: string }[]; sheets: Record<string, { title: string; body: string; buttons: { label: string; confirm?: string }[] }> }[];
  buttons: { mod: string; modName: string; index: number; where: 'table' | 'sheet'; kinds: string[]; label: string; confirm?: string }[];
}

export interface ModFile {
  format: typeof MOD_FORMAT;
  /** Stays the same across versions: it is how an update finds what it replaces. */
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  /** Ids of mods that must be installed first. */
  requires?: string[];
  settings?: ModSetting[];
  scripts?: { name: string; source: string }[];
  sheets?: { name: string; kind?: string; data?: Record<string, Json>; body?: string; visibility?: 'gm' | 'party' }[];
  templates?: { kind: string; name?: string; fields: unknown[] }[];
  panels?: ModPanel[];
  buttons?: (ModButton & ModPlace)[];
}
export interface InstalledMod {
  id: string;
  modId: string;
  name: string;
  version: string;
  description: string;
  author: string;
  enabled: boolean;
  settings: ModSetting[];
  values: Record<string, Json>;
  /** How many panels and buttons it adds to the app. */
  panels: number;
  buttons: number;
  /** What it brought: its scripts by name and whether each compiles, and how many sheets and templates. */
  scripts: { id: string; name: string; error: string | null }[];
  sheets: number;
  templates: number;
  installedAt: number;
  updatedAt: number;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,59}$/;

function button(raw: unknown, name: string): ModButton {
  const b = obj(raw, name);
  const args = b.args === undefined ? [] : b.args;
  if (!Array.isArray(args) || args.length > 10) throw new HttpError(400, `"${name}.args" must be a list of at most 10`);
  return {
    label: str(b.label, `${name}.label`, 40), command: str(b.command, `${name}.command`, 80).replace(/^!/, '').toLowerCase(),
    args: args.map((a) => str(String(a), 'argument', 200, 0)), ...(b.confirm ? { confirm: str(b.confirm, 'confirm', 200) } : {}),
  };
}
function buttons(raw: unknown, name: string): ModButton[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 12) throw new HttpError(400, `"${name}" must be a list of at most 12 buttons`);
  return raw.map((b, i) => button(b, `${name}[${i}]`));
}
function place(raw: Record<string, any>, name: string): ModPlace {
  if (raw.where !== undefined && raw.where !== 'table' && raw.where !== 'sheet') throw new HttpError(400, `"${name}.where" is "table" or "sheet"`);
  if (raw.for !== undefined && raw.for !== 'everyone' && raw.for !== 'gm') throw new HttpError(400, `"${name}.for" is "everyone" or "gm"`);
  const kinds = raw.kinds === undefined ? [] : raw.kinds;
  if (!Array.isArray(kinds) || kinds.length > 20) throw new HttpError(400, `"${name}.kinds" must be a list of at most 20 kinds of sheet`);
  return { where: raw.where ?? 'table', for: raw.for ?? 'everyone', kinds: kinds.map((k) => str(k, 'kind', 40).toLowerCase()) };
}
/** What a script may put in a panel, checked. */
export function panelContent(raw: unknown): PanelContent {
  const c = typeof raw === 'string' ? { body: raw } : obj(raw, 'content');
  return {
    ...(c.title !== undefined ? { title: str(c.title, 'title', 60) } : {}),
    ...(c.body !== undefined ? { body: str(String(c.body), 'body', 20_000, 0) } : {}),
    ...(c.buttons !== undefined ? { buttons: buttons(c.buttons, 'buttons') } : {}),
  };
}

/** Checks a mod file and returns it in a known shape, or says what is wrong with it. */
export function readMod(input: unknown): ModFile {
  const m = obj(input, 'mod');
  if (m.format !== MOD_FORMAT) throw new HttpError(400, `This is not a mod file: its "format" should be "${MOD_FORMAT}"`);
  const id = str(m.id, 'id', 60).toLowerCase();
  if (!SLUG.test(id)) throw new HttpError(400, 'A mod\'s "id" is lowercase letters, digits and hyphens, such as "gritty-rests"');
  const list = (v: unknown, name: string, max: number): any[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > max) throw new HttpError(400, `"${name}" must be a list of at most ${max}`);
    return v;
  };
  const settings = list(m.settings, 'settings', 40).map((raw, i): ModSetting => {
    const s = obj(raw, `settings[${i}]`);
    const type = ['number', 'text', 'boolean', 'choice'].includes(s.type) ? s.type as ModSetting['type'] : null;
    if (!type) throw new HttpError(400, `Setting ${i + 1} needs a "type" of number, text, boolean or choice`);
    const key = str(s.key, `settings[${i}].key`, 40);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) throw new HttpError(400, `The setting key "${key}" must be letters, digits and underscores`);
    const options = type === 'choice' ? list(s.options, `settings[${i}].options`, 30).map((o) => str(o, 'option', 80)) : undefined;
    if (type === 'choice' && !options!.length) throw new HttpError(400, `The setting "${key}" is a choice and needs "options"`);
    const setting: ModSetting = { key, label: str(s.label ?? key, 'label', 80), type, default: null, ...(options ? { options } : {}), ...(s.help ? { help: str(s.help, 'help', 300) } : {}) };
    return { ...setting, default: settingValue(setting, s.default ?? (type === 'number' ? 0 : type === 'boolean' ? false : type === 'choice' ? options![0]! : '')) };
  });
  if (new Set(settings.map((s) => s.key)).size !== settings.length) throw new HttpError(400, 'Two settings share a key');
  const scripts = list(m.scripts, 'scripts', 40).map((raw, i) => {
    const s = obj(raw, `scripts[${i}]`);
    return { name: str(s.name, `scripts[${i}].name`, 60), source: str(s.source, `scripts[${i}].source`, 200_000) };
  });
  if (new Set(scripts.map((s) => s.name.toLowerCase())).size !== scripts.length) throw new HttpError(400, 'Two scripts in this mod share a name');
  const sheets = list(m.sheets, 'sheets', 2000).map((raw, i) => {
    const s = obj(raw, `sheets[${i}]`);
    return { name: str(s.name, `sheets[${i}].name`, 120), kind: s.kind === undefined ? 'note' : str(s.kind, 'kind', 40), data: s.data === undefined ? {} : obj(s.data, 'data') as Record<string, Json>, body: s.body === undefined ? '' : str(s.body, 'body', 100_000, 0), visibility: s.visibility === 'gm' ? 'gm' as const : 'party' as const };
  });
  const templates = list(m.templates, 'templates', 40).map((raw, i) => {
    const t = obj(raw, `templates[${i}]`);
    return { kind: str(t.kind, 'kind', 40).toLowerCase(), name: t.name === undefined ? undefined : str(t.name, 'name', 80), fields: list(t.fields, 'fields', 200) };
  });
  const panels = list(m.panels, 'panels', 12).map((raw, i): ModPanel => {
    const p = obj(raw, `panels[${i}]`);
    const pid = str(p.id, `panels[${i}].id`, 40);
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(pid)) throw new HttpError(400, `The panel id "${pid}" must be letters, digits, hyphens and underscores`);
    return { id: pid, title: str(p.title ?? pid, 'title', 60), body: p.body === undefined ? '' : str(p.body, 'body', 20_000, 0), buttons: buttons(p.buttons, `panels[${i}].buttons`), ...place(p, `panels[${i}]`) };
  });
  if (new Set(panels.map((p) => p.id)).size !== panels.length) throw new HttpError(400, 'Two panels share an id');
  const loose = list(m.buttons, 'buttons', 24).map((raw, i) => ({ ...button(raw, `buttons[${i}]`), ...place(obj(raw, `buttons[${i}]`), `buttons[${i}]`) }));
  return {
    panels, buttons: loose,
    format: MOD_FORMAT, id, name: str(m.name, 'name', 80), version: str(m.version ?? '1.0.0', 'version', 30),
    description: m.description ? str(m.description, 'description', 2000) : '', author: m.author ? str(m.author, 'author', 80) : '',
    requires: list(m.requires, 'requires', 20).map((r) => str(r, 'requires', 60).toLowerCase()),
    settings, scripts, sheets, templates,
  };
}

/** A value fit for a setting, or an error naming the setting. */
function settingValue(s: ModSetting, v: unknown): Json {
  if (s.type === 'number') { if (typeof v !== 'number' || !Number.isFinite(v)) throw new HttpError(400, `"${s.label}" must be a number`); return v; }
  if (s.type === 'boolean') return !!v;
  if (s.type === 'choice') { if (!s.options!.includes(String(v))) throw new HttpError(400, `"${s.label}" must be one of ${s.options!.join(', ')}`); return String(v); }
  return str(v ?? '', s.label, 2000, 0);
}

export class Mods {
  constructor(private engine: Engine, private scripts: ScriptRunner) {
    scripts.modSetting = (modRowId, key) => this.setting(modRowId, key);
    scripts.modPanel = (ctx, modRowId, input) => this.setPanel(ctx, modRowId, input);
  }
  private get db() { return this.engine.db; }
  private gm(ctx: Ctx) {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can manage mods');
  }

  private async describe(row: any): Promise<InstalledMod> {
    const made = JSON.parse(row.made) as { sheets: string[]; templates: string[] };
    const scripts = await this.db.all('SELECT id, name, error FROM scripts WHERE mod_id = ? ORDER BY name', [row.id]) as { id: string; name: string; error: string | null }[];
    const settings = JSON.parse(row.settings) as ModSetting[];
    const stored = JSON.parse(row.setting_values) as Record<string, Json>;
    return {
      id: row.id, modId: row.mod_id, name: row.name, version: row.version, description: row.description, author: row.author, enabled: !!row.enabled,
      settings, values: Object.fromEntries(settings.map((s) => [s.key, stored[s.key] ?? s.default])),
      panels: (JSON.parse(row.ui || '{}') as Partial<ModUi>).panels?.length ?? 0, buttons: (JSON.parse(row.ui || '{}') as Partial<ModUi>).buttons?.length ?? 0,
      scripts, sheets: made.sheets.length, templates: made.templates.length, installedAt: Number(row.installed_at), updatedAt: Number(row.updated_at),
    };
  }
  private async row(ctx: Ctx, id: string) {
    const row = await this.db.get('SELECT * FROM mods WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
    if (!row) throw new HttpError(404, 'Mod not found');
    return row as any;
  }

  async list(ctx: Ctx): Promise<InstalledMod[]> {
    this.gm(ctx);
    const rows = await this.db.all('SELECT * FROM mods WHERE campaign_id = ? ORDER BY name', [ctx.campaignId]);
    return Promise.all(rows.map((r) => this.describe(r)));
  }

  /** What a script of this mod reads with settings.get(key). */
  private async setting(modRowId: string, key: string): Promise<Json> {
    const row = await this.db.get('SELECT settings, setting_values FROM mods WHERE id = ?', [modRowId]) as { settings: string; setting_values: string } | undefined;
    if (!row) return null;
    const stored = JSON.parse(row.setting_values) as Record<string, Json>;
    return stored[key] ?? (JSON.parse(row.settings) as ModSetting[]).find((s) => s.key === key)?.default ?? null;
  }

  /**
   * Installs a mod, or updates the one with the same id. An update replaces the mod's scripts and
   * templates, adds sheets that are new, and leaves alone sheets it brought before (the table may
   * have changed them) and the settings already filled in.
   */
  async install(ctx: Ctx, input: unknown): Promise<InstalledMod & { added: { scripts: number; sheets: number; templates: number }; updated: boolean; skipped: string[] }> {
    this.gm(ctx);
    const mod = readMod(input);
    const installed = await this.db.all('SELECT mod_id FROM mods WHERE campaign_id = ?', [ctx.campaignId]) as { mod_id: string }[];
    const missing = (mod.requires ?? []).filter((r) => !installed.some((i) => i.mod_id === r));
    if (missing.length) throw new HttpError(400, `Install ${missing.join(', ')} first: this mod builds on ${missing.length === 1 ? 'it' : 'them'}`);
    const before = await this.db.get('SELECT * FROM mods WHERE campaign_id = ? AND mod_id = ?', [ctx.campaignId, mod.id]) as any;
    const id: string = before?.id ?? newId();
    const made = before ? JSON.parse(before.made) as { sheets: string[]; templates: string[] } : { sheets: [], templates: [] };
    const now = Date.now();
    const fields = { name: mod.name, version: mod.version, description: mod.description ?? '', author: mod.author ?? '', requires: JSON.stringify(mod.requires ?? []), settings: JSON.stringify(mod.settings ?? []), updated_at: now };
    if (before) {
      await this.db.run('UPDATE mods SET name = ?, version = ?, description = ?, author = ?, requires = ?, settings = ?, updated_at = ? WHERE id = ?', [...Object.values(fields), id]);
    } else {
      await this.db.run('INSERT INTO mods (id, campaign_id, mod_id, name, version, description, author, requires, settings, setting_values, made, enabled, installed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
        [id, ctx.campaignId, mod.id, fields.name, fields.version, fields.description, fields.author, fields.requires, fields.settings, '{}', JSON.stringify(made), now, now]);
    }
    // Scripts: those of the same name are rewritten, new ones added, and ones the new version dropped go.
    const old = await this.db.all('SELECT id, name FROM scripts WHERE mod_id = ?', [id]) as { id: string; name: string }[];
    const label = (name: string) => `${mod.name}: ${name}`.slice(0, 80);
    for (const s of mod.scripts ?? []) {
      const same = old.find((o) => o.name === label(s.name));
      if (same) await this.scripts.update(ctx, same.id, { source: s.source });
      else await this.scripts.create(ctx, { name: label(s.name), source: s.source, enabled: before ? !!before.enabled : true }, id);
    }
    for (const gone of old.filter((o) => !(mod.scripts ?? []).some((s) => label(s.name) === o.name))) await this.scripts.remove(ctx, gone.id);
    // Templates: one per kind in a campaign, so a mod's template takes the place of what was there.
    const templates = await this.engine.listTemplates(ctx);
    for (const t of mod.templates ?? []) {
      const same = templates.find((x) => x.kind === t.kind);
      const saved = await this.engine.saveTemplate(ctx, { kind: t.kind, name: t.name ?? same?.name ?? t.kind, fields: t.fields }, same?.id);
      if (!made.templates.includes(saved.id)) made.templates.push(saved.id);
    }
    // Sheets: never written over. A campaign's own sheet of the same name and kind wins.
    const have = new Set((await this.engine.listEntities(ctx)).map((e) => `${e.kind}\n${e.name.toLowerCase()}`));
    const skipped: string[] = [];
    let sheets = 0;
    for (const s of mod.sheets ?? []) {
      if (have.has(`${s.kind}\n${s.name.toLowerCase()}`)) { skipped.push(s.name); continue; }
      const e = await this.engine.createEntity(ctx, { name: s.name, kind: s.kind, data: s.data, body: s.body, visibility: s.visibility });
      made.sheets.push(e.id);
      sheets++;
    }
    // Panels the new version no longer has take what scripts put in them along.
    const ui: ModUi = { panels: mod.panels ?? [], buttons: mod.buttons ?? [] };
    const state = Object.fromEntries(Object.entries(before ? JSON.parse(before.panel_state || '{}') as Record<string, PanelContent> : {}).filter(([k]) => ui.panels.some((p) => p.id === k.split('@')[0])));
    await this.db.run('UPDATE mods SET made = ?, ui = ?, panel_state = ? WHERE id = ?', [JSON.stringify(made), JSON.stringify(ui), JSON.stringify(state), id]);
    await this.changed(ctx);
    const described = await this.describe(await this.row(ctx, id));
    await this.engine.emit(ctx, before ? 'mod.updated' : 'mod.installed', { mod: { id, modId: mod.id, name: mod.name, version: mod.version } }, { audience: 'gm' });
    return { ...described, added: { scripts: (mod.scripts ?? []).length, sheets, templates: (mod.templates ?? []).length }, updated: !!before, skipped: skipped.slice(0, 50) };
  }

  /** Fills in settings, or switches the mod (that is, its scripts) on or off. */
  async update(ctx: Ctx, id: string, patchIn: unknown): Promise<InstalledMod> {
    this.gm(ctx);
    const patch = obj(patchIn, 'body');
    const row = await this.row(ctx, id);
    if (patch.values !== undefined) {
      const settings = JSON.parse(row.settings) as ModSetting[];
      const values = JSON.parse(row.setting_values) as Record<string, Json>;
      for (const [k, v] of Object.entries(obj(patch.values, 'values'))) {
        const s = settings.find((x) => x.key === k);
        if (!s) throw new HttpError(400, `This mod has no setting "${k}"`);
        values[k] = settingValue(s, v);
      }
      await this.db.run('UPDATE mods SET setting_values = ?, updated_at = ? WHERE id = ?', [JSON.stringify(values), Date.now(), id]);
    }
    if (patch.enabled !== undefined) {
      await this.db.run('UPDATE mods SET enabled = ?, updated_at = ? WHERE id = ?', [patch.enabled ? 1 : 0, Date.now(), id]);
      for (const s of await this.db.all('SELECT id FROM scripts WHERE mod_id = ?', [id]) as { id: string }[]) await this.scripts.update(ctx, s.id, { enabled: !!patch.enabled });
      await this.changed(ctx);
    }
    return this.describe(await this.row(ctx, id));
  }

  /** Takes a mod out: its scripts always, and its sheets too when asked. Templates stay, since sheets rely on them. */
  async remove(ctx: Ctx, id: string, withSheets: boolean): Promise<{ removed: { scripts: number; sheets: number } }> {
    this.gm(ctx);
    const row = await this.row(ctx, id);
    const needing = (await this.db.all('SELECT name, requires FROM mods WHERE campaign_id = ? AND id <> ?', [ctx.campaignId, id]) as { name: string; requires: string }[]).filter((m) => (JSON.parse(m.requires || '[]') as string[]).includes(row.mod_id));
    if (needing.length) throw new HttpError(400, `${needing.map((m) => m.name).join(', ')} builds on this mod. Remove that first.`);
    const scripts = await this.db.all('SELECT id FROM scripts WHERE mod_id = ?', [id]) as { id: string }[];
    for (const s of scripts) await this.scripts.remove(ctx, s.id);
    let sheets = 0;
    if (withSheets) {
      for (const sheetId of (JSON.parse(row.made) as { sheets: string[] }).sheets) {
        try { await this.engine.deleteEntity(ctx, sheetId); sheets++; } catch { /* already gone */ }
      }
    }
    await this.db.run('DELETE FROM mods WHERE id = ?', [id]);
    await this.changed(ctx);
    await this.engine.emit(ctx, 'mod.removed', { mod: { id, modId: row.mod_id, name: row.name } }, { audience: 'gm' });
    return { removed: { scripts: scripts.length, sheets } };
  }

  // ---- panels and buttons ---------------------------------------------------------------

  /** Tells everyone's app that what mods show has changed. It says nothing else, so it is safe for all to hear. */
  private async changed(ctx: Ctx) {
    await this.engine.emit(ctx, 'mod.ui', {});
  }

  /** The panels and buttons of enabled mods, as one member should see them. */
  async ui(ctx: Ctx): Promise<UiForMember> {
    const rows = await this.db.all('SELECT id, name, ui, panel_state FROM mods WHERE campaign_id = ? AND enabled = 1 ORDER BY name', [ctx.campaignId]) as { id: string; name: string; ui: string; panel_state: string }[];
    const out: UiForMember = { panels: [], buttons: [] };
    const mine = (p: ModPlace) => p.for === 'everyone' || ctx.role === 'gm';
    const face = (b: ModButton) => ({ label: b.label, ...(b.confirm ? { confirm: b.confirm } : {}) });
    // A panel filled in for one sheet is only for those who can see that sheet.
    const seen = ctx.role === 'gm' ? null : new Set((await this.engine.listEntities(ctx)).map((e) => e.id));
    for (const row of rows) {
      const ui = JSON.parse(row.ui || '{}') as Partial<ModUi>;
      const state = JSON.parse(row.panel_state || '{}') as Record<string, PanelContent>;
      for (const p of (ui.panels ?? []).filter(mine)) {
        const now = (c: PanelContent | undefined) => ({ title: c?.title ?? p.title, body: c?.body ?? p.body, buttons: (c?.buttons ?? p.buttons).map(face) });
        const sheets = Object.fromEntries(Object.entries(state).filter(([k]) => k.startsWith(`${p.id}@`) && (!seen || seen.has(k.slice(p.id.length + 1)))).map(([k, c]) => [k.slice(p.id.length + 1), now(c)]));
        out.panels.push({ mod: row.id, modName: row.name, id: p.id, where: p.where, kinds: p.kinds, ...now(state[p.id]), sheets });
      }
      (ui.buttons ?? []).forEach((b, index) => { if (mine(b)) out.buttons.push({ mod: row.id, modName: row.name, index, where: b.where, kinds: b.kinds, ...face(b) }); });
    }
    return out;
  }

  /** A script of the mod writes to one of its panels: for everyone, or as it should read on one sheet. */
  private async setPanel(ctx: Ctx, modRowId: string, input: { id?: unknown; content?: unknown; sheet?: unknown }): Promise<void> {
    const row = await this.db.get('SELECT ui, panel_state FROM mods WHERE id = ?', [modRowId]) as { ui: string; panel_state: string } | undefined;
    const panelId = String(input.id ?? '');
    if (!row || !(JSON.parse(row.ui || '{}') as Partial<ModUi>).panels?.some((p) => p.id === panelId)) throw new Error(`This mod has no panel "${panelId}". Panels are declared in the mod file.`);
    const state = JSON.parse(row.panel_state || '{}') as Record<string, PanelContent>;
    const key = input.sheet ? `${panelId}@${(await this.engine.entityByRef(ctx, String(input.sheet))).id}` : panelId;
    if (input.content === null || input.content === undefined) delete state[key];
    else state[key] = { ...state[key], ...panelContent(input.content) };
    if (Object.keys(state).length > 500) throw new Error('A mod can keep panel text for at most 500 sheets');
    await this.db.run('UPDATE mods SET panel_state = ? WHERE id = ?', [JSON.stringify(state), modRowId]);
    await this.changed(ctx);
  }

  /** Someone pressed a button a mod put in the app: run its command as that person. */
  async press(ctx: Ctx, id: string, inputIn: unknown): Promise<{ ok: true }> {
    if (ctx.role === 'spectator') throw new HttpError(403, 'Spectators can only watch');
    const input = obj(inputIn, 'body');
    const row = await this.db.get('SELECT ui, panel_state, enabled FROM mods WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]) as { ui: string; panel_state: string; enabled: number } | undefined;
    if (!row || !row.enabled) throw new HttpError(404, 'That mod is not installed, or is switched off');
    const ui = JSON.parse(row.ui || '{}') as Partial<ModUi>;
    const sheet = input.sheetId ? await this.engine.entity(ctx, String(input.sheetId)) : null;
    const index = Number(input.index);
    let found: ModButton | undefined, where: ModPlace | undefined;
    if (input.panel !== undefined) {
      where = ui.panels?.find((p) => p.id === input.panel);
      const state = JSON.parse(row.panel_state || '{}') as Record<string, PanelContent>;
      const panel = where as ModPanel | undefined;
      found = panel && ((sheet && state[`${panel.id}@${sheet.id}`]?.buttons) ?? state[panel.id]?.buttons ?? panel.buttons)[index];
    } else {
      found = where = ui.buttons?.[index];
    }
    if (!found || !where || (where.for === 'gm' && ctx.role !== 'gm')) throw new HttpError(404, 'That button is no longer there');
    if (where.where === 'sheet' && !sheet) throw new HttpError(400, 'This button belongs on a sheet: say which with "sheetId"');
    const args = [...found.args, ...(sheet && where.where === 'sheet' ? [sheet.id] : [])];
    if (!await this.engine.commandHook?.(ctx, found.command, args)) throw new HttpError(400, `No script provides the command "!${found.command}". Is the mod's script running?`);
    return { ok: true };
  }

  /** Packs parts of this campaign as a mod file, to share or to install elsewhere. */
  async build(ctx: Ctx, inputIn: unknown): Promise<ModFile> {
    this.gm(ctx);
    const input = obj(inputIn, 'body');
    const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    const scripts = (await this.scripts.list(ctx)).filter((s) => ids(input.scripts).includes(s.id));
    const kinds = ids(input.kinds).map((k) => k.toLowerCase());
    const sheets = (await this.engine.listEntities(ctx)).filter((e) => ids(input.sheets).includes(e.id) || kinds.includes(e.kind));
    const templates = (await this.engine.listTemplates(ctx)).filter((t) => ids(input.templates).includes(t.id));
    return readMod({
      format: MOD_FORMAT, id: input.id, name: input.name, version: input.version ?? '1.0.0', description: input.description, author: input.author,
      settings: input.settings,
      scripts: scripts.map((s) => ({ name: s.name.replace(/^[^:]{1,80}: /, ''), source: s.source })),
      sheets: sheets.map((e) => ({ name: e.name, kind: e.kind, data: e.data, body: e.body, visibility: e.visibility })),
      templates: templates.map((t) => ({ kind: t.kind, name: t.name, fields: t.fields })),
    });
  }
}
