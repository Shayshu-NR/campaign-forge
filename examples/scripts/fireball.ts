/// <reference path="../../sdk/campaign-forge.d.ts" />
// A fireball for one character.
//
// Before using it:
//   1. In Settings, add the "Fireball" and "Shockwave" animations (both are presets).
//   2. On the character's sheet, add an ability called "Fireball", aimed at a place on the map.
//      Leave its animation empty: this script draws it.
//   3. Set `caster` below to the sheet's name.
//
// When the character's player clicks Fireball on the sheet and then a place on the map, the
// fireball flies from their token to that place, and everything within the blast makes a save.
const caster = 'Nyx';
const radius = 4; // cells
const saveDc = 15;

ability('Fireball', (event) => {
  const { tokenId, target, mapId, entity } = event.payload;
  if (!target || !mapId) return;

  // The fireball leaves the character and lands on the target; the shockwave waits for it.
  animations.play('Fireball', { from: tokenId ?? target, to: target });
  animations.play('Shockwave', { from: target, delay: animations.length('Fireball') - 0.6 });

  const damage = roll('8d6', { label: `${entity.name}: fireball damage` }).total;
  const caught = tokens.list(mapId).filter((t) => t.id !== tokenId && maps.distance(mapId, [t.x, t.y], [target.x, target.y]).cells <= radius);
  for (const token of caught) {
    const saved = roll('1d20', { label: `${token.label}: save against fireball` }).total >= saveDc;
    chat.send(`${token.label} ${saved ? 'dives clear and takes' : 'is caught and takes'} ${saved ? Math.floor(damage / 2) : damage} fire damage.`);
  }
  if (!caught.length) chat.send('The fireball bursts, and nobody is in it.');
}, { entity: caster });
