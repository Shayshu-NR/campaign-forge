import type { Progression } from './progress.js';
import type { Motion } from './motion.js';
import type { CombatRules } from './damage.js';
import type { Area } from './terrain.js';
import type { Calendar } from './calendar.js';
import type { Drawing, Role } from './types.js';
import type { TemplateField } from './template.js';

/**
 * A campaign as plain data with stable ids: what the command line tool pulls into a folder and
 * pushes back. A push sends changes, each with the version it started from, so the server can
 * tell an edit made in the folder from one made at the table since the pull.
 */
export const SYNC_FORMAT = 'campaign-forge-sync/v1';

export interface SyncDoc {
  format: typeof SYNC_FORMAT;
  campaignId: string;
  /** The last event when this was read. */
  seq: number;
  /** For turning owner ids into names. Read-only. */
  members: { id: string; username: string; role: Role }[];
  campaign: { name: string; description: string; system: string; calendar: Calendar; time: number; activeMapId: string | null; combatRules?: CombatRules; progression?: Progression };
  templates: { id: string; kind: string; name: string; fields: TemplateField[] }[];
  entities: { id: string; kind: string; name: string; ownerId: string | null; visibility: 'gm' | 'party'; data: Record<string, unknown>; gmData: Record<string, unknown>; body: string }[];
  maps: {
    id: string; name: string; parentId: string | null; cols: number; rows: number; gridType: string; cellUnits: number; unitName: string;
    backgroundUrl: string | null; fogEnabled: boolean; vision: boolean; dark: boolean; gridShown?: boolean; view?: 'flat' | 'iso'; walls: string[]; edges?: string[]; revealed: string[]; drawings: Drawing[];
    /** "x,y" to a tile id. The tile set itself is managed in the app. */
    tiles: Record<string, string>; areas: Area[];
  }[];
  tokens: {
    id: string; mapId: string; entityId: string | null; label: string; x: number; y: number; size: number; color: string; hidden: boolean;
    imageUrl: string | null; sight: number; light: number; darkvision: number; motion?: Motion;
  }[];
  /** Game master scripts only. Players' scripts stay with their authors. */
  scripts: { id: string; name: string; source: string; enabled: boolean }[];
  sessions: { id: string; title: string; scheduledAt: number | null; recap: string; gmNotes: string; status: 'planned' | 'running' | 'done' }[];
}

export const SYNC_LISTS = ['templates', 'entities', 'maps', 'tokens', 'scripts', 'sessions'] as const;
export type SyncList = (typeof SYNC_LISTS)[number];
export type SyncType = 'campaign' | SyncList;

export interface SyncChange {
  type: SyncType;
  /** The item's id. A new item may carry any id not yet in use; other new items may refer to it. */
  id: string;
  /** The item as last pulled, or null for a new item. */
  base: Record<string, any> | null;
  /** The item as it should be, or null to delete it. */
  next: Record<string, any> | null;
}

export interface SyncProblem { type: SyncType; id: string; name: string; message: string }
export interface SyncResult {
  applied: boolean;
  /** Changes that clash with something done on the server since the pull. Nothing is applied while there are any, unless forced. */
  conflicts: SyncProblem[];
  /** Changes the server refused, for example a formula that does not parse. The rest were applied. */
  errors: SyncProblem[];
  created: number;
  updated: number;
  deleted: number;
  /** Ids the server gave to new items, by the id they were pushed with. */
  ids: Record<string, string>;
}

const stable = (v: unknown): string =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}`
    : Array.isArray(v) ? `[${v.map(stable).join(',')}]` : JSON.stringify(v ?? null);

/** Deep equality that ignores key order and treats a missing value as null. */
export const sameValue = (a: unknown, b: unknown) => stable(a) === stable(b);

/** Sheets' data is compared key by key, so a hit point change at the table does not clash with an edit to another field. */
const NESTED = new Set(['data', 'gmData']);

/** The fields that differ, as paths such as "name" or "data.hp". */
export function changedFields(a: Record<string, any>, b: Record<string, any>): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'id') continue;
    if (NESTED.has(k)) {
      const x = a[k] ?? {}, y = b[k] ?? {};
      for (const kk of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameValue(x[kk], y[kk])) out.push(`${k}.${kk}`);
    } else if (!sameValue(a[k], b[k])) out.push(k);
  }
  return out;
}

export const fieldOf = (item: Record<string, any>, path: string): unknown => {
  const [k, kk] = path.split('.') as [string, string | undefined];
  return kk === undefined ? item[k] : (item[k] ?? {})[kk];
};

/** What it takes to turn `base` into `next`. */
export function diffDocs(base: SyncDoc, next: SyncDoc): SyncChange[] {
  const changes: SyncChange[] = [];
  if (changedFields(base.campaign, next.campaign).length) changes.push({ type: 'campaign', id: 'campaign', base: base.campaign, next: next.campaign });
  for (const type of SYNC_LISTS) {
    const before = new Map((base[type] as { id: string }[]).map((i) => [i.id, i]));
    const after = new Map((next[type] as { id: string }[]).map((i) => [i.id, i]));
    for (const [id, item] of after) {
      const old = before.get(id);
      if (!old) changes.push({ type, id, base: null, next: item });
      else if (changedFields(old, item).length) changes.push({ type, id, base: old, next: item });
    }
    for (const [id, item] of before) if (!after.has(id)) changes.push({ type, id, base: item, next: null });
  }
  return changes;
}
