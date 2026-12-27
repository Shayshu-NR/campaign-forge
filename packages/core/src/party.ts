import type { Entity, Member, Snapshot } from './types.js';

/** A player and the sheets they play. */
export interface Seat { member: Member; sheets: Entity[] }
export interface Party {
  /** Players, in the order they joined, each with their characters. */
  seats: Seat[];
  /** Characters travelling with the party that no player owns: hirelings, pets, a rescued prince. */
  companions: Entity[];
  gms: Member[];
  spectators: Member[];
}

/** Kinds of sheet a player might own without it being someone they play. */
const NOT_A_CHARACTER = new Set(['item', 'location', 'quest', 'note']);

/**
 * Who is in the party, worked out from what the viewer can see. A player's characters are the
 * "character" sheets they own; in a game that calls them something else, any sheet they own
 * that is not an item, place, quest or note.
 */
export function party(snap: Pick<Snapshot, 'members' | 'entities'>): Party {
  const byRole = (role: Member['role']) => snap.members.filter((m) => m.role === role);
  const players = byRole('player');
  const playerIds = new Set(players.map((m) => m.userId));
  const byName = (a: Entity, b: Entity) => a.name.localeCompare(b.name);
  const seats = players.map((member) => {
    const owned = snap.entities.filter((e) => e.ownerId === member.userId);
    const characters = owned.filter((e) => e.kind === 'character');
    return { member, sheets: (characters.length ? characters : owned.filter((e) => !NOT_A_CHARACTER.has(e.kind))).sort(byName) };
  });
  const companions = snap.entities
    .filter((e) => e.kind === 'character' && e.visibility === 'party' && !(e.ownerId && playerIds.has(e.ownerId)))
    .sort(byName);
  return { seats, companions, gms: byRole('gm'), spectators: byRole('spectator') };
}

/** The numbers worth seeing at a glance. Read from the fields `hp`, `hp_max`, `ac` and `level`, when a sheet has them. */
export interface Vitals { hp?: number; hpMax?: number; ac?: number; level?: number }
export function vitals(entity: Entity): Vitals {
  const num = (key: string) => (typeof entity.data[key] === 'number' ? (entity.data[key] as number) : undefined);
  const v: Vitals = { hp: num('hp'), hpMax: num('hp_max'), ac: num('ac'), level: num('level') };
  if (v.hpMax !== undefined && v.hpMax <= 0) delete v.hpMax;
  return v;
}
