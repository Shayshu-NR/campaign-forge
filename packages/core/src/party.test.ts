import { describe, expect, it } from 'vitest';
import { party, vitals } from './party.js';
import type { Entity, Member } from './types.js';

const member = (username: string, role: Member['role']): Member => ({ userId: `u-${username}`, username, role });
const sheet = (name: string, extra: Partial<Entity> = {}): Entity => ({
  id: `e-${name}`, campaignId: 'c', kind: 'character', name, ownerId: null, visibility: 'party', data: {}, body: '', updatedAt: 0, ...extra,
});

describe('party', () => {
  const members = [member('morgan', 'gm'), member('riley', 'player'), member('sam', 'player'), member('kit', 'player'), member('lee', 'spectator')];

  it('seats each player with the characters they own', () => {
    const p = party({
      members,
      entities: [
        sheet('Nyx', { ownerId: 'u-riley' }), sheet('Ash', { ownerId: 'u-riley' }), sheet('Dagger', { ownerId: 'u-riley', kind: 'item' }),
        sheet('Brom', { ownerId: 'u-sam', kind: 'hero' }), sheet('Brom’s diary', { ownerId: 'u-sam', kind: 'note' }),
        sheet('Goblin', { kind: 'monster' }),
      ],
    });
    expect(p.seats.map((s) => [s.member.username, s.sheets.map((e) => e.name)])).toEqual([['riley', ['Ash', 'Nyx']], ['sam', ['Brom']], ['kit', []]]);
    expect(p.gms.map((m) => m.username)).toEqual(['morgan']);
    expect(p.spectators.map((m) => m.username)).toEqual(['lee']);
    expect(p.companions).toEqual([]);
  });

  it('lists shared characters nobody plays as companions, and keeps hidden ones out', () => {
    const p = party({
      members,
      entities: [sheet('Sildar'), sheet('Mule', { ownerId: 'u-morgan' }), sheet('Traitor', { visibility: 'gm' }), sheet('Nyx', { ownerId: 'u-riley' }), sheet('Cave', { kind: 'location' })],
    });
    expect(p.companions.map((e) => e.name)).toEqual(['Mule', 'Sildar']);
  });

  it('reads vitals only from number fields', () => {
    expect(vitals(sheet('Nyx', { data: { hp: 14, hp_max: 20, ac: 15, level: 3 } }))).toEqual({ hp: 14, hpMax: 20, ac: 15, level: 3 });
    expect(vitals(sheet('Odd', { data: { hp: 'lots', hp_max: 0, ac: 12 } }))).toEqual({ hp: undefined, ac: 12, level: undefined });
    expect(vitals(sheet('Bare'))).toEqual({});
  });
});
