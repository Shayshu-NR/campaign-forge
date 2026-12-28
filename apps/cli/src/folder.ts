import { SYNC_FORMAT, type SyncDoc } from '@campaign-forge/core';

/**
 * A campaign as a folder of files, and back. Pure functions over path -> text, so the layout can
 * be tested without a disk.
 *
 *   campaign.json                    name, system, calendar, game time, the map on the table
 *   entities/<kind>/<name>.json      a sheet: fields, secrets, owner, visibility
 *   entities/<kind>/<name>.md        its notes
 *   maps/<name>.json                 a map with its walls, tiles, areas, fog, drawings and tokens
 *   scripts/<name>.ts                a game master script
 *   scripts/<name>.json              its name and whether it is on
 *   templates/<kind>.json            the fields of every sheet of that kind
 *   sessions/<name>.json             a session: title, time, preparation notes
 *   sessions/<name>.md               its recap
 */
export type Files = Map<string, string>;

/** Folders this tool owns. Files in them that no longer match anything are removed on pull. */
export const MANAGED_DIRS = ['entities', 'maps', 'scripts', 'templates', 'sessions'];
/** Files in managed folders that belong to the person, not the campaign. */
export const KEPT_FILES = new Set(['scripts/tsconfig.json']);

export const slug = (name: string) =>
  name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'untitled';

/** JSON with short lists kept on one line, so a wall layer is one line of a diff rather than thousands. */
export function pretty(value: unknown, indent = ''): string {
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    if (value.every((v) => v === null || typeof v !== 'object')) return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
    return `[\n${value.map((v) => `${indent}  ${pretty(v, `${indent}  `)}`).join(',\n')}\n${indent}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (!entries.length) return '{}';
    return `{\n${entries.map(([k, v]) => `${indent}  ${JSON.stringify(k)}: ${pretty(v, `${indent}  `)}`).join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Gives every item a file name from its name, the same way every time. */
function named<T extends { id: string }>(items: T[], nameOf: (item: T) => string): [string, T][] {
  const taken = new Map<string, number>();
  return [...items]
    .sort((a, b) => slug(nameOf(a)).localeCompare(slug(nameOf(b))) || a.id.localeCompare(b.id))
    .map((item) => {
      const base = slug(nameOf(item));
      const n = (taken.get(base) ?? 0) + 1;
      taken.set(base, n);
      return [n === 1 ? base : `${base}-${n}`, item];
    });
}

const text = (s: string) => (s.endsWith('\n') ? s : `${s}\n`);

export function toFiles(doc: SyncDoc): Files {
  const files: Files = new Map();
  const put = (path: string, value: unknown) => files.set(path, `${pretty(value)}\n`);
  const username = (id: string | null) => (id === null ? null : doc.members.find((m) => m.id === id)?.username ?? id);

  put('campaign.json', doc.campaign);
  for (const t of doc.templates) put(`templates/${slug(t.kind)}.json`, { id: t.id, kind: t.kind, name: t.name, fields: t.fields });
  const kinds = new Set(doc.entities.map((e) => e.kind));
  for (const kind of kinds) {
    for (const [file, e] of named(doc.entities.filter((x) => x.kind === kind), (x) => x.name)) {
      const path = `entities/${slug(kind)}/${file}`;
      put(`${path}.json`, { id: e.id, name: e.name, kind: e.kind, visibility: e.visibility, owner: username(e.ownerId), data: e.data, gmData: e.gmData });
      if (e.body.trim()) files.set(`${path}.md`, text(e.body));
    }
  }
  for (const [file, m] of named(doc.maps, (x) => x.name)) {
    const tokens = doc.tokens.filter((t) => t.mapId === m.id).map(({ mapId: _map, ...t }) => t);
    put(`maps/${file}.json`, { ...m, tokens });
  }
  for (const [file, s] of named(doc.scripts, (x) => x.name)) {
    files.set(`scripts/${file}.ts`, text(s.source));
    put(`scripts/${file}.json`, { id: s.id, name: s.name, enabled: s.enabled });
  }
  for (const [file, s] of named(doc.sessions, (x) => x.title)) {
    put(`sessions/${file}.json`, { id: s.id, title: s.title, scheduledAt: s.scheduledAt === null ? null : new Date(s.scheduledAt).toISOString(), status: s.status, gmNotes: s.gmNotes });
    if (s.recap.trim()) files.set(`sessions/${file}.md`, text(s.recap));
  }
  return files;
}

export class FolderError extends Error {
  constructor(public problems: string[]) {
    super(problems.join('\n'));
  }
}

/**
 * Reads a folder back into a document. `base` is the document last pulled: it supplies the
 * campaign's id and member names. A file without an id describes something new.
 */
export function fromFiles(files: Files, base: SyncDoc): SyncDoc {
  const problems: string[] = [];
  const json = (path: string): Record<string, any> | null => {
    try {
      const value = JSON.parse(files.get(path)!);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected an object');
      return value;
    } catch (err) {
      problems.push(`${path}: ${(err as Error).message}`);
      return null;
    }
  };
  const within = (dir: string, ext: string) => [...files.keys()].filter((p) => p.startsWith(`${dir}/`) && p.endsWith(ext) && !KEPT_FILES.has(p) && !p.endsWith('.d.ts')).sort();
  const stem = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
  const sibling = (path: string, ext: string) => (files.get(path.replace(/\.json$/, ext)) ?? '').replace(/\n$/, '');
  const idFor = (path: string, given: unknown) => (typeof given === 'string' && given ? given : `new:${path}`);
  const seen = new Map<string, string>();
  const unique = (id: string, path: string) => {
    if (seen.has(id)) problems.push(`${path}: has the same id as ${seen.get(id)}. Remove the "id" line from the copy so it becomes a new item.`);
    seen.set(id, path);
    return id;
  };
  const userId = (name: unknown, path: string): string | null => {
    if (name === null || name === undefined || name === '') return null;
    const member = base.members.find((m) => m.username === name || m.id === name);
    if (!member) problems.push(`${path}: the owner "${name}" is not a member of the campaign (members: ${base.members.map((m) => m.username).join(', ')})`);
    return member?.id ?? null;
  };

  const doc: SyncDoc = { format: SYNC_FORMAT, campaignId: base.campaignId, seq: base.seq, members: base.members, campaign: base.campaign, templates: [], entities: [], maps: [], tokens: [], scripts: [], sessions: [] };
  if (files.has('campaign.json')) {
    const c = json('campaign.json');
    if (c) doc.campaign = { ...base.campaign, ...c } as SyncDoc['campaign'];
  }
  for (const path of within('templates', '.json')) {
    const t = json(path);
    if (t) doc.templates.push({ id: unique(idFor(path, t.id), path), kind: t.kind ?? stem(path), name: t.name ?? t.kind ?? stem(path), fields: t.fields ?? [] });
  }
  for (const path of within('entities', '.json')) {
    const e = json(path);
    if (!e) continue;
    const dir = path.split('/').length > 2 ? path.split('/')[1]! : 'character';
    doc.entities.push({
      id: unique(idFor(path, e.id), path), kind: e.kind ?? dir, name: e.name ?? stem(path), ownerId: userId(e.owner, path),
      visibility: e.visibility ?? 'gm', data: e.data ?? {}, gmData: e.gmData ?? {}, body: sibling(path, '.md'),
    });
  }
  for (const path of within('maps', '.json')) {
    const m = json(path);
    if (!m) continue;
    const { tokens = [], ...map } = m;
    const id = unique(idFor(path, map.id), path);
    doc.maps.push({
      name: stem(path), parentId: null, cols: 24, rows: 16, gridType: 'square', cellUnits: 5, unitName: 'ft', backgroundUrl: null,
      fogEnabled: false, vision: false, dark: false, gridShown: true, view: 'flat', walls: [], revealed: [], drawings: [], tiles: {}, areas: [], ...map, id,
    } as SyncDoc['maps'][number]);
    if (!Array.isArray(tokens)) problems.push(`${path}: "tokens" must be a list`);
    else tokens.forEach((t: any, i: number) => doc.tokens.push({
      entityId: null, label: 'Token', x: 0, y: 0, size: 1, color: '#3d5a80', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0,
      ...t, id: unique(idFor(`${path}#${i}`, t?.id), `${path} (token ${i + 1})`), mapId: id,
    }));
  }
  for (const path of within('scripts', '.ts')) {
    const metaPath = path.replace(/\.ts$/, '.json');
    const meta = files.has(metaPath) ? json(metaPath) ?? {} : {};
    doc.scripts.push({ id: unique(idFor(path, meta.id), path), name: meta.name ?? stem(path), source: files.get(path)!.replace(/\n$/, ''), enabled: meta.enabled ?? true });
  }
  for (const path of within('sessions', '.json')) {
    const s = json(path);
    if (!s) continue;
    const at = s.scheduledAt === null || s.scheduledAt === undefined || s.scheduledAt === '' ? null : typeof s.scheduledAt === 'number' ? s.scheduledAt : Date.parse(s.scheduledAt);
    if (at !== null && Number.isNaN(at)) problems.push(`${path}: "scheduledAt" must be a date and time such as 2030-01-05T19:00:00Z`);
    const id = unique(idFor(path, s.id), path);
    doc.sessions.push({ id, title: s.title ?? stem(path), scheduledAt: at, recap: sibling(path, '.md'), gmNotes: s.gmNotes ?? '', status: base.sessions.find((x) => x.id === id)?.status ?? 'planned' });
  }
  if (problems.length) throw new FolderError(problems);
  return doc;
}
