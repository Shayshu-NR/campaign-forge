import type { Animation } from './animation.js';
import type { Tile } from './terrain.js';
import type { Track } from './audio.js';
import type { Template } from './template.js';
import type { Combat, Entity, GameEvent, GridMap, Snapshot, Token } from './types.js';

const LOG_TYPES = new Set(['chat.message', 'dice.rolled', 'damage.dealt']);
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
    // A deleted sheet leaves its tokens on the map, no longer linked.
    if (event.type === 'entity.deleted') next.tokens = next.tokens.map((t) => (t.entityId === p.id ? { ...t, entityId: null } : t));
    // Events about a sheet (it levelled, it rested) name it without carrying it: only a whole sheet replaces the copy held.
    else if (p.entity && typeof p.entity.data === 'object') next.entities = upsert(next.entities, p.entity as Entity);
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
  } else if (domain === 'session') {
    if (event.type === 'session.deleted') next.sessions = without(next.sessions, p.id);
    // A reminder or a posted recap is news about a session, and carries only what everyone may read of it.
    else if (p.session && event.type !== 'session.reminder' && event.type !== 'session.recap') next.sessions = upsert(next.sessions, p.session);
  } else if (domain === 'audio') {
    if (p.audio) next.campaign = { ...next.campaign, audio: p.audio };
    // A sound effect (audio.effect) is a moment, not a state: nothing to remember.
    if (event.type === 'audio.changed' && p.track) next.tracks = upsert(next.tracks, p.track as Track);
  } else if (domain === 'track') {
    if (p.removed || event.type === 'track.deleted') next.tracks = without(next.tracks, p.id);
    else if (p.track) next.tracks = upsert(next.tracks, p.track as Track);
  } else if (domain === 'tile') {
    if (event.type === 'tile.deleted') next.tiles = without(next.tiles, p.id);
    else if (p.tile) next.tiles = upsert(next.tiles, p.tile as Tile);
  } else if (domain === 'animation') {
    // animation.played is a moment, drawn as it arrives; only the library is state.
    if (event.type === 'animation.deleted') next.animations = without(next.animations, p.id);
    else if (event.type === 'animation.saved' && p.animation) next.animations = upsert(next.animations, p.animation as Animation);
  } else if (domain === 'time') {
    if (typeof p.time === 'number') next.campaign = { ...next.campaign, time: p.time };
  } else if (domain === 'history') {
    // An undo or redo, as game masters receive it: each restored thing as it is now, or null if it is gone.
    for (const c of (p.changes ?? []) as { kind: string; id: string; value: any }[]) {
      if (c.kind === 'entities') next.entities = c.value ? upsert(next.entities, c.value) : without(next.entities, c.id);
      else if (c.kind === 'maps') next.maps = c.value ? upsert(next.maps, c.value) : without(next.maps, c.id);
      else if (c.kind === 'tokens') next.tokens = c.value ? upsert(next.tokens, c.value) : without(next.tokens, c.id);
      else if (c.kind === 'templates') next.templates = c.value ? upsert(next.templates, c.value) : without(next.templates, c.id);
      else if (c.kind === 'campaign' && c.value) {
        next.campaign = { ...next.campaign, ...c.value.campaign };
        next.combat = c.value.combat;
      }
    }
    // Tokens of a map that is gone are gone too.
    next.tokens = next.tokens.filter((t) => next.maps.some((m) => m.id === t.mapId));
  } else if (domain === 'member') {
    if (p.members) next.members = p.members;
  }
  return next;
}
