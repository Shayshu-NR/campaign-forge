import { DEFAULT_PROGRESSION } from './progress.js';
import { SILENCE } from './audio.js';
import { DEFAULT_CALENDAR } from './calendar.js';
import { describe, expect, it } from 'vitest';
import { applyEvent } from './state.js';
import { EMPTY_COMBAT, tokenVisibleToPlayers, type GameEvent, type GridMap, type Snapshot, type Token } from './types.js';

const base: Snapshot = {
  campaign: { id: 'c', name: 'Test', description: '', system: '', activeMapId: null, calendar: DEFAULT_CALENDAR, progression: DEFAULT_PROGRESSION, combatRules: { hp: 'hp', hpMax: 'hp_max', tempHp: 'temp_hp', armor: 'ac', initiative: 'initiative' }, time: 0, audio: SILENCE },
  role: 'player',
  me: { id: 'u', username: 'u' },
  members: [],
  entities: [], templates: [], sessions: [], tracks: [], animations: [], tiles: [],
  maps: [],
  tokens: [],
  combat: EMPTY_COMBAT,
  log: [],
  lastSeq: 0,
};
const ev = (seq: number, type: string, payload: unknown): GameEvent => ({
  seq, campaignId: 'c', type, payload, actor: { type: 'system', id: 's', name: 's' }, ts: 0,
});
const token = (over: Partial<Token> = {}): Token => ({
  id: 't1', campaignId: 'c', mapId: 'm1', entityId: null, label: 'Goblin', x: 1, y: 1, size: 1, color: '#000', hidden: false,
  imageUrl: null, sight: 0, light: 0, darkvision: 0, motion: { style: 'slide', speed: 6, sprites: {} }, ...over,
});
const map = (over: Partial<GridMap> = {}): GridMap => ({
  id: 'm1', campaignId: 'c', parentId: null, name: 'Cave', cols: 10, rows: 10, backgroundUrl: null, ambienceTrackId: null,
  fogEnabled: false, revealed: [], walls: [], gridType: 'square', cellUnits: 5, unitName: 'ft', vision: false, dark: false, gridShown: true, view: 'flat',
  visible: [], drawings: [], tiles: {}, areas: [], ...over,
});

describe('applyEvent', () => {
  it('keeps a sheet whole when an event only names it', () => {
    const sheet = { id: 'e1', kind: 'character', name: 'Vex', data: { level: 2 }, body: '', visibility: 'party', ownerId: null };
    let s = applyEvent(base, ev(1, 'entity.created', { entity: sheet }));
    s = applyEvent(s, ev(2, 'entity.leveled', { entity: { id: 'e1', name: 'Vex', kind: 'character', ownerId: null }, level: 2 }));
    expect(s.entities).toEqual([sheet]);
  });

  it('upserts and removes tokens', () => {
    let s = applyEvent(base, ev(1, 'token.created', { token: token() }));
    s = applyEvent(s, ev(2, 'token.moved', { token: token({ x: 4 }) }));
    expect(s.tokens).toEqual([token({ x: 4 })]);
    s = applyEvent(s, ev(3, 'token.updated', { id: 't1', removed: true }));
    expect(s.tokens).toEqual([]);
  });

  it('ignores events it has already seen', () => {
    const s = applyEvent(base, ev(1, 'token.created', { token: token() }));
    expect(applyEvent(s, ev(1, 'token.deleted', { id: 't1' }))).toBe(s);
  });

  it('replaces a map\'s tokens when fog changes', () => {
    let s = applyEvent(base, ev(1, 'map.created', { map: map() }));
    s = applyEvent(s, ev(2, 'token.created', { token: token() }));
    s = applyEvent(s, ev(3, 'map.updated', { map: map({ fogEnabled: true }), tokens: [] }));
    expect(s.tokens).toEqual([]);
    expect(s.maps[0]!.fogEnabled).toBe(true);
  });

  it('keeps a rolling log of chat and rolls', () => {
    const s = applyEvent(base, ev(1, 'chat.message', { text: 'hi' }));
    expect(s.log).toHaveLength(1);
  });
});

describe('tokenVisibleToPlayers', () => {
  it('hides hidden tokens and tokens standing in fog', () => {
    expect(tokenVisibleToPlayers(token(), map())).toBe(true);
    expect(tokenVisibleToPlayers(token({ hidden: true }), map())).toBe(false);
    expect(tokenVisibleToPlayers(token(), map({ fogEnabled: true }))).toBe(false);
    expect(tokenVisibleToPlayers(token(), map({ fogEnabled: true, revealed: ['1,1'] }))).toBe(true);
    expect(tokenVisibleToPlayers(token(), map({ vision: true, revealed: ['1,1'] }))).toBe(false);
    expect(tokenVisibleToPlayers(token(), map({ vision: true, visible: ['1,1'] }))).toBe(true);
  });
});
