import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table } = useServer();
const events = async (who: { call: Function }, base: string, type: string) => ((await who.call('GET', `${base}/events?limit=500`)).body as any[]).filter((e) => e.type === type);
const hp = async (who: { call: Function }, base: string, id: string) => (await who.call('GET', `${base}/entities/${id}`)).body.data;

describe('damage and healing', () => {
  it('come off the hit points, temporary ones first, and are told to the table', async () => {
    const { gm, player, base } = await table();
    const nyx = (await gm.call('POST', `${base}/entities`, { name: 'Nyx', visibility: 'party', ownerId: player.id, data: { hp: 20, hp_max: 24, temp_hp: 5 } })).body;
    const ogre = (await gm.call('POST', `${base}/entities`, { name: 'Ogre', kind: 'monster', data: { hp: 30 } })).body;

    const hit = await gm.call('POST', `${base}/damage`, { target: nyx.id, amount: 8, type: 'Fire' });
    expect(hit.status).toBe(200);
    expect(hit.body).toMatchObject({ amount: 8, type: 'fire', absorbed: 5, hpBefore: 20, hpAfter: 17, down: false, text: 'Nyx takes 8 fire damage (5 soaked by temporary hit points)' });
    expect(await hp(gm, base, nyx.id)).toMatchObject({ hp: 17, temp_hp: 0 });
    expect((await gm.call('POST', `${base}/damage`, { target: nyx.id, amount: 50, heal: true })).body).toMatchObject({ hpAfter: 24, text: 'Nyx regains 50 hit points' });
    expect((await gm.call('POST', `${base}/damage`, { target: nyx.id, amount: 99 })).body).toMatchObject({ hpAfter: 0, down: true });
    // It is in the log for everyone, and one step of undo puts the hit points back.
    expect((await player.call('GET', base)).body.log.at(-1)).toMatchObject({ type: 'damage.dealt', payload: { hpAfter: 0 } });
    await gm.call('POST', `${base}/undo`);
    expect((await hp(gm, base, nyx.id)).hp).toBe(24);

    // Players may change their own hit points this way, and nobody else's.
    expect((await player.call('POST', `${base}/damage`, { target: nyx.id, amount: 4 })).body.hpAfter).toBe(20);
    expect((await player.call('POST', `${base}/damage`, { target: ogre.id, amount: 4 })).status).toBe(404);
    const friend = (await gm.call('POST', `${base}/entities`, { name: 'Brakk', visibility: 'party', data: { hp: 9 } })).body;
    expect((await player.call('POST', `${base}/damage`, { target: friend.id, amount: 4 })).status).toBe(403);
    expect((await gm.call('POST', `${base}/damage`, { target: nyx.id, amount: -1 })).status).toBe(400);
    // A sheet without hit points is told about, and left alone.
    const door = (await gm.call('POST', `${base}/entities`, { name: 'Door', visibility: 'party' })).body;
    expect((await gm.call('POST', `${base}/damage`, { target: door.id, amount: 4 })).body).toMatchObject({ tracked: false, amount: 4 });
  });

  it('use the fields the campaign names', async () => {
    const { gm, base } = await table();
    expect((await gm.call('GET', base)).body.campaign.combatRules).toEqual({ hp: 'hp', hpMax: 'hp_max', tempHp: 'temp_hp' });
    expect((await gm.call('PATCH', base, { combatRules: { hp: 'wounds left' } })).body.error).toMatch(/field name/);
    expect((await gm.call('PATCH', base, { combatRules: { hp: 'stamina', hpMax: 'stamina_max', tempHp: '' } })).body.combatRules).toEqual({ hp: 'stamina', hpMax: 'stamina_max', tempHp: '' });
    const pc = (await gm.call('POST', `${base}/entities`, { name: 'Kel', data: { hp: 99, stamina: 10, stamina_max: 12 } })).body;
    await gm.call('POST', `${base}/damage`, { target: pc.id, amount: 3 });
    expect(await hp(gm, base, pc.id)).toMatchObject({ hp: 99, stamina: 7 });
    const copy = (await gm.call('POST', '/api/campaigns/import', (await gm.call('GET', `${base}/export`)).body)).body;
    expect((await gm.call('GET', `/api/campaigns/${copy.id}`)).body.campaign.combatRules.hp).toBe('stamina');
  });

  it('hide a hidden monster\'s hit points, and the monster itself unless it is openly in the fight', async () => {
    const { gm, player, base } = await table();
    const ogre = (await gm.call('POST', `${base}/entities`, { name: 'Ogre chieftain', kind: 'monster', data: { hp: 30 } })).body;
    await gm.call('POST', `${base}/damage`, { target: ogre.id, amount: 4 });
    expect(await events(player, base, 'damage.dealt')).toHaveLength(0);
    const fight = (await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'A big ogre', entityId: ogre.id, initiative: 10 }] })).body;
    const told = (await gm.call('POST', `${base}/damage`, { combatantId: fight.combatants[0].id, amount: 6, type: 'cold' })).body;
    expect(told).toMatchObject({ hpAfter: 20, text: 'Ogre chieftain takes 6 cold damage' });
    const seen = (await events(player, base, 'damage.dealt')).at(-1).payload;
    expect(seen).toEqual({ target: { id: '', name: 'A big ogre', kind: '', ownerId: null }, source: null, amount: 6, original: 6, type: 'cold', heal: false, ability: null, notes: [], absorbed: 0, text: 'A big ogre takes 6 cold damage', down: false });
  });
});

describe('scripts that change damage', () => {
  const setup = async () => {
    const t = await table();
    const { gm, player, base, map } = t;
    const ward = (await gm.call('POST', `${base}/entities`, { name: 'Ember ward', kind: 'item', visibility: 'party', data: { charges: 2 } })).body;
    const nyx = (await gm.call('POST', `${base}/entities`, { name: 'Nyx', visibility: 'party', ownerId: player.id, data: { hp: 40, items: [{ id: ward.id, equipped: true }] } })).body;
    const ogre = (await gm.call('POST', `${base}/entities`, { name: 'Ogre', kind: 'monster', visibility: 'party', data: { hp: 40, abilities: [{ name: 'Club', target: 'cell', roll: '10', effect: 'damage', damageType: 'bludgeoning' }] } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', x: 3, y: 3, entityId: nyx.id });
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Ogre', x: 4, y: 3, entityId: ogre.id });
    const script = async (name: string, source: string) => {
      const made = await gm.call('POST', `${base}/scripts`, { name, source });
      expect([made.status, made.body.error ?? null]).toEqual([200, null]);
      return made.body;
    };
    const strike = async (amount: number, extra: object = {}) => (await gm.call('POST', `${base}/damage`, { target: nyx.id, amount, ...extra })).body;
    return { ...t, ward, nyx, ogre, script, strike };
  };

  it('run for whoever has the item equipped, and say what they did', async () => {
    const { gm, base, nyx, ward, ogre, script, strike } = await setup();
    const made = await script('Ember ward', "damage((hit) => hit.reduce(3), { item: 'Ember ward', type: 'fire' });");
    expect(made.subscriptions).toEqual(['damage.incoming']);

    expect(await strike(8, { type: 'fire' })).toMatchObject({
      amount: 5, original: 8, hpAfter: 35, notes: [{ by: 'Ember ward', text: 'Ember ward', from: 8, to: 5 }],
      text: 'Nyx takes 5 fire damage (8 rolled, 3 less from Ember ward)',
    });
    // Not fire, not for someone without it, not once it is taken off, and never for healing.
    expect((await strike(8, { type: 'cold' })).amount).toBe(8);
    expect((await gm.call('POST', `${base}/damage`, { target: ogre.id, amount: 8, type: 'fire' })).body.amount).toBe(8);
    await gm.call('PATCH', `${base}/entities/${nyx.id}`, { data: { items: [{ id: ward.id, equipped: false }] } });
    expect((await strike(8, { type: 'fire' })).amount).toBe(8);
    await gm.call('PATCH', `${base}/entities/${nyx.id}`, { data: { items: [{ id: ward.id, equipped: true }] } });
    expect((await strike(2, { type: 'fire' })).amount).toBe(0);
    expect((await strike(5, { heal: true })).amount).toBe(5);
  });

  it('stack in order, can cancel a hit, and can use up the item', async () => {
    const { gm, base, ward, script, strike } = await setup();
    await script('A: resistance', "damage((hit) => hit.multiply(0.5, 'fire resistance'), { entity: 'Nyx', type: 'fire' });");
    await script('B: ward', `
      damage((hit) => {
        const item = entities.find('Ember ward');
        const charges = Number(item.data.charges);
        if (charges <= 0 || hit.amount === 0) return;
        entities.update(item.id, { data: { charges: charges - 1 } });
        hit.cancel('Ember ward, ' + (charges - 1) + ' left');
      }, { item: 'Ember ward' });
      // A weapon works from the other side: it changes what its bearer deals.
      damage((hit) => { hit.amount += 2; }, { when: 'dealt', entity: 'Ogre' });
    `);
    const first = await strike(9, { type: 'fire' });
    expect(first).toMatchObject({ amount: 0, original: 9, hpAfter: 40, text: 'Nyx takes no fire damage (9 rolled, 4.5 less from fire resistance, 4.5 less from Ember ward, 1 left)' });
    await strike(9);
    expect((await gm.call('GET', `${base}/entities/${ward.id}`)).body.data.charges).toBe(0);
    // Out of charges: the hit lands, halved if it is fire and rounded down.
    expect((await strike(9, { type: 'fire' })).amount).toBe(4);
    expect((await strike(9)).amount).toBe(9);
  });

  it('apply to abilities and to damage dealt by other scripts, without the two waiting on each other', async () => {
    const { gm, player, base, nyx, ogre, script } = await setup();
    await script('Ward', "damage((hit) => hit.reduce(4), { item: 'Ember ward' }); damage((hit) => hit.add(2, 'a heavy club'), { when: 'dealt', entity: 'Ogre' });");
    await script('Traps', `
      command('trap', () => {
        const done = combat.damage('Nyx', 6, { type: 'piercing', source: 'Ogre' });
        chat.send('Trap dealt ' + done.amount + ', leaving ' + done.hpAfter + ' of ' + (combat.rules().hp));
        combat.heal('Nyx', 1);
      });
      on('damage.dealt', (e) => state.set('seen', (state.get('seen') || 0) + 1));
      command('seen', () => chat.send('Saw ' + state.get('seen')));
    `);
    // The ogre clubs the cell Nyx stands on: 10, plus 2 for the club, less 4 for the ward.
    const used = await gm.call('POST', `${base}/entities/${ogre.id}/use`, { ability: 'Club', target: { x: 3, y: 3 } });
    expect(used.body.hits).toHaveLength(1);
    expect(used.body.hits[0]).toMatchObject({ amount: 8, original: 10, type: 'bludgeoning', ability: 'Club', source: { name: 'Ogre' }, hpAfter: 32 });
    // An empty cell hurts nobody, and the ogre does not club itself.
    expect((await gm.call('POST', `${base}/entities/${ogre.id}/use`, { ability: 'Club', target: { x: 8, y: 8 } })).body.hits).toEqual([]);
    expect((await gm.call('POST', `${base}/entities/${ogre.id}/use`, { ability: 'Club', target: { x: 4, y: 3 } })).body.hits).toEqual([]);

    // A script deals damage while it runs; the handlers answer inside that call.
    await gm.call('POST', `${base}/chat`, { text: '!trap' });
    const said = (await events(gm, base, 'chat.message')).map((e) => e.payload.text);
    expect(said.at(-1)).toBe('Trap dealt 4, leaving 28 of hp');
    expect((await hp(gm, base, nyx.id)).hp).toBe(29);
    await gm.call('POST', `${base}/chat`, { text: '!seen' });
    expect((await events(gm, base, 'chat.message')).at(-1).payload.text).toBe('Saw 3');
    // A player's ability can hurt a sheet that is not theirs.
    await gm.call('PATCH', `${base}/entities/${nyx.id}`, { data: { abilities: [{ name: 'Jab', target: 'cell', roll: '3', effect: 'damage' }, { name: 'Mend', roll: '2', effect: 'heal' }] } });
    expect((await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Jab', target: { x: 4, y: 3 } })).body.hits[0]).toMatchObject({ target: { name: 'Ogre' }, hpAfter: 37 });
    expect((await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Mend' })).body.hits[0]).toMatchObject({ heal: true, hpAfter: 31 });
  });

  it('cannot deal damage themselves, and a broken one leaves the hit alone', async () => {
    const { gm, base, script, strike } = await setup();
    const bad = await script('Thorns', "damage((hit) => { combat.damage('Ogre', 2); hit.cancel(); }, { item: 'Ember ward' });");
    expect((await strike(5)).amount).toBe(5);
    const logs = (await gm.call('GET', `${base}/scripts/${bad.id}/logs`)).body as any[];
    expect(logs.at(-1).message).toMatch(/cannot deal damage or healing itself/);
    // Reacting afterwards is the way to hit back.
    await gm.call('PATCH', `${base}/scripts/${bad.id}`, { source: "on('damage.dealt', (e) => { if (e.payload.target.name === 'Nyx' && !e.payload.heal) combat.damage('Ogre', 2, { type: 'piercing', source: 'Nyx' }); });" });
    await strike(5);
    expect((await hp(gm, base, (await gm.call('GET', `${base}/entities`)).body.find((e: any) => e.name === 'Ogre').id)).hp).toBe(38);
  });

  it('keep working after an export and import, which gives every sheet a new id', async () => {
    const { gm, base, script } = await setup();
    await script('Ward', "damage((hit) => hit.reduce(4), { item: 'Ember ward' });");
    const copy = (await gm.call('POST', '/api/campaigns/import', (await gm.call('GET', `${base}/export`)).body)).body;
    const there = `/api/campaigns/${copy.id}`;
    const sheets = (await gm.call('GET', `${there}/entities`)).body as any[];
    const nyx = sheets.find((e) => e.name === 'Nyx');
    expect(nyx.data.items).toEqual([{ id: sheets.find((e) => e.name === 'Ember ward').id, equipped: true }]);
    expect((await gm.call('POST', `${there}/damage`, { target: nyx.id, amount: 10 })).body.amount).toBe(6);
  });
});
