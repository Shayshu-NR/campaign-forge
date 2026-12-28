/// <reference path="../../sdk/campaign-forge.d.ts" />
// Items that change damage. Each handler runs for whoever has the item in use.
//
// Before using it:
//   1. Make a sheet of kind "item" for each item below, with the same name.
//      Give "Ember ward" a number field called "charges".
//   2. On a character's sheet, add them under Items and tick "In use".
//   3. Deal damage from the Initiative panel, or from an ability whose roll is set to damage.

// A ward that swallows a fire hit whole, a few times a day.
damage((hit) => {
  const ward = entities.find('Ember ward');
  const charges = Number(ward?.data.charges ?? 0);
  if (!ward || charges <= 0 || hit.amount === 0) return;
  entities.update(ward.id, { data: { charges: charges - 1 } });
  hit.cancel(`Ember ward, ${charges - 1} left`);
}, { item: 'Ember ward', type: 'fire' });

// Armour that takes 3 off every blow from a weapon, and never more than the blow itself.
damage((hit) => {
  if (['slashing', 'piercing', 'bludgeoning'].includes(hit.type)) hit.reduce(3);
}, { item: 'Dwarven plate' });

// Resistance: half damage of one type, for one sheet rather than an item.
damage((hit) => hit.multiply(0.5, 'cold resistance'), { entity: 'Nyx', type: 'cold' });

// A weapon works from the other side: it changes what its bearer deals.
damage((hit) => {
  const bonus = roll('1d6', { label: 'Flametongue' }).total;
  hit.add(bonus, 'Flametongue');
}, { item: 'Flametongue', when: 'dealt' });

// Handlers cannot deal damage themselves. To hit back, react once the hit has landed.
on('damage.dealt', (event) => {
  const { target, source, heal, amount } = event.payload;
  if (heal || !source || amount === 0) return;
  const sheet = entities.find(target.name);
  const thorns = sheet && Array.isArray(sheet.data.items) && entities.find('Cloak of thorns');
  if (thorns && (sheet!.data.items as { id: string; equipped?: boolean }[]).some((i) => i.id === thorns.id && i.equipped !== false))
    combat.damage(source.name, 2, { type: 'piercing', source: target.name });
});

// Rest restores a ward: "!recharge".
command('recharge', () => {
  const ward = entities.find('Ember ward');
  if (ward) entities.update(ward.id, { data: { charges: 3 } });
  chat.send('The ember ward glows again.');
});
export {};
