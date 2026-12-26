import type { Template } from './template.js';
import type { Combat, Entity, GameEvent, GridMap, Snapshot, Token } from './types.js';

const LOG_TYPES = new Set(['chat.message', 'dice.rolled']);
const LOG_LIMIT = 200;

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
}
const without = <T extends { id: string }>(list: T[], id: string) => list.filter((x) => x.id !== id);

/**
 * Folds one event into a snapshot. The server sends every client an already-redacted payload,
 * so this reducer is identical for GMs and players. A payload of `{ id, removed: true }` means
 * "this thing is no longer visible to you".
 */
export function applyEvent(state: Snapshot, event: GameEvent): Snapshot {
  if (event.seq <= state.lastSeq) return state;
  const p = event.payload ?? {};
  let next: Snapshot = { ...state, lastSeq: event.seq };
  const [domain] = event.type.split('.');

  if (LOG_TYPES.has(event.type)) next.log = [...next.log, event].slice(-LOG_LIMIT);

  if (domain === 'entity') {
    if (p.removed || event.type === 'entity.deleted') next.entities = without(next.entities, p.id);
    else if (p.entity) next.entities = upsert(next.entities, p.entity as Entity);
  } else if (domain === 'template') {
    if (event.type === 'template.deleted') next.templates = without(next.templates, p.id);
    else if (p.template) next.templates = upsert(next.templates, p.template as Template);
  } else if (domain === 'map') {
    if (p.removed || event.type === 'map.deleted') {
      next.maps = without(next.maps, p.id);
      next.tokens = next.tokens.filter((t) => t.mapId !== p.id);
    } else if (p.map) {
      const map = p.map as GridMap;
      next.maps = upsert(next.maps, map);
      // Fog changes come with the full list of tokens now visible on that map.
      if (p.tokens) next.tokens = [...next.tokens.filter((t) => t.mapId !== map.id), ...(p.tokens as Token[])];
    }
  } else if (domain === 'token') {
    if (p.removed || event.type === 'token.deleted') next.tokens = without(next.tokens, p.id);
    else if (p.token) next.tokens = upsert(next.tokens, p.token as Token);
  } else if (domain === 'combat' || domain === 'turn' || domain === 'round') {
    if (p.combat) next.combat = p.combat as Combat;
  } else if (domain === 'campaign') {
    if (p.campaign) next.campaign = { ...next.campaign, ...p.campaign };
  } else if (domain === 'member') {
    if (p.members) next.members = p.members;
  }
  return next;
}
