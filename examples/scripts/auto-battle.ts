export {};

// Plays a fight on its own. On each turn the creature whose turn it is attacks a random living
// enemy: 1d20 + bonus against the target's `ac`, then damage off the target's `hp`.
//
// This is the script the encounter simulator adds to every simulated fight. Install it in a
// campaign to watch a fight play out as you press "Next turn", or copy it and teach it your
// own tactics, then simulate with the built-in one turned off.
//
// Sheets need `hp` and `ac`. Attacks come from `attacks` (a list of { name, bonus, damage }, as
// compendium monsters have) or else from `attack_bonus` and `damage`. A sheet's `side` field
// names its side; without one, sheets owned by players and "character" sheets are the party.

interface Attack { name: string; bonus: number; damage: string }

const num = (value: Json | undefined, fallback: number) => (typeof value === 'number' ? value : fallback);
const sideOf = (e: Entity) => (typeof e.data.side === 'string' ? e.data.side : e.ownerId || e.kind === 'character' ? 'party' : 'monsters');
const pick = <T>(list: T[]): T => list[roll(`1d${list.length}`, { silent: true }).total - 1]!;

function attacksOf(e: Entity): Attack[] {
  const listed = e.data.attacks;
  if (Array.isArray(listed) && listed.length) return listed as unknown as Attack[];
  return [{
    name: 'Attack',
    bonus: num(e.data.attack_bonus, num(e.data.str_mod, 0) + num(e.data.prof, 2)),
    damage: typeof e.data.damage === 'string' ? e.data.damage : '1d8',
  }];
}

on('turn.started', (event) => {
  const me = event.payload.combatant;
  if (!me || !me.entityId) return;
  const inFight = new Set(event.payload.combat.combatants.map((c) => c.entityId));
  const everyone = entities.list().filter((e) => inFight.has(e.id));
  const self = everyone.find((e) => e.id === me.entityId);
  if (!self || num(self.data.hp, 0) <= 0) return;
  const foes = everyone.filter((e) => sideOf(e) !== sideOf(self) && num(e.data.hp, 0) > 0);
  if (!foes.length) return;

  const target = pick(foes);
  const attack = pick(attacksOf(self));
  const die = roll('1d20', { silent: true }).total;
  const critical = die === 20;
  if (die === 1 || (!critical && die + attack.bonus < num(target.data.ac, 10))) {
    chat.send(`${self.name} misses ${target.name} with ${attack.name}.`);
    return;
  }
  let damage = roll(attack.damage, { silent: true }).total;
  if (critical) damage += roll(attack.damage, { silent: true }).total;
  const hp = Math.max(0, num(target.data.hp, 0) - Math.max(0, damage));
  entities.update(target.id, { data: { hp } });
  chat.send(`${self.name} hits ${target.name} with ${attack.name} for ${damage}.${hp === 0 ? ` ${target.name} is down.` : ''}`);
});
