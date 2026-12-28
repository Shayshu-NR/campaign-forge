import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table, server } = useServer();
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
    expect((await gm.call('GET', base)).body.campaign.combatRules).toEqual({ hp: 'hp', hpMax: 'hp_max', tempHp: 'temp_hp', armor: 'ac', initiative: 'initiative' });
    expect((await gm.call('PATCH', base, { combatRules: { hp: 'wounds left' } })).body.error).toMatch(/field name/);
    expect((await gm.call('PATCH', base, { combatRules: { hp: 'stamina', hpMax: 'stamina_max', tempHp: '' } })).body.combatRules).toMatchObject({ hp: 'stamina', hpMax: 'stamina_max', tempHp: '', armor: 'ac' });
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

describe('attacks and saves', () => {
  const fight = async () => {
    const t = await table();
    const { gm, base, map } = t;
    const knight = (await gm.call('POST', `${base}/entities`, { name: 'Knight', visibility: 'party', data: { hp: 500, ac: 15, dex_mod: 2, initiative: 30 } })).body;
    const wall = (await gm.call('POST', `${base}/entities`, { name: 'Wall', visibility: 'party', data: { hp: 500, ac: 99, dex_mod: 100 } })).body;
    const ogre = (await gm.call('POST', `${base}/entities`, { name: 'Ogre', visibility: 'party', data: { hp: 50, initiative: -30, abilities: [
      { name: 'Club', target: 'cell', roll: '2d8+4', effect: 'damage', damageType: 'bludgeoning', attack: '+6' },
      { name: 'Sure thing', target: 'cell', roll: '3', effect: 'damage', attack: '100' },
      { name: 'Breath', target: 'cell', roll: '20', effect: 'damage', damageType: 'fire', save: 'dex_mod', saveDc: 50 },
      { name: 'Gas', target: 'cell', roll: '21', effect: 'damage', save: 'dex_mod', saveDc: 12, saveHalf: true },
      { name: 'Net', target: 'cell', roll: '21', effect: 'damage', save: 'dex_mod', saveDc: 12, saveHalf: false },
    ] } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Knight', x: 2, y: 2, entityId: knight.id });
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Wall', x: 6, y: 6, entityId: wall.id });
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Ogre', x: 3, y: 2, entityId: ogre.id });
    const use = async (ability: string, x: number, y: number) => (await gm.call('POST', `${base}/entities/${ogre.id}/use`, { ability, target: { x, y } })).body;
    return { ...t, knight, wall, ogre, use };
  };

  it('roll a d20 against armour before any damage is rolled', async () => {
    const { gm, base, use } = await fight();
    // Armour of 99 is only ever reached by a natural 20, which always hits.
    let misses = 0;
    for (let i = 0; i < 12; i++) {
      const used = await use('Club', 6, 6);
      if (used.hits.length === 0) { misses++; expect(used.roll).toBe(null); }
      else expect(used.hits[0].notes[0].text).toBe('a critical hit');
    }
    expect(misses).toBeGreaterThan(0);
    const log = (await events(gm, base, 'chat.message')).map((e) => e.payload.text);
    expect(log).toContain('Club misses Wall.');
    expect((await events(gm, base, 'dice.rolled')).some((e) => e.payload.label === 'Ogre: Club, to hit Wall' && /^1d20/.test(e.payload.expr))).toBe(true);
    // +100 always reaches 15, short of a natural 1.
    const hits = [];
    for (let i = 0; i < 6; i++) hits.push(...(await use('Sure thing', 2, 2)).hits);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h: any) => h.amount === 3 || h.notes[0]?.text === 'a critical hit')).toBe(true);
  });

  it('let the target save for half or for nothing', async () => {
    const { use } = await fight();
    // Nobody reaches 50: full damage, and the log says the save failed.
    const breath = (await use('Breath', 2, 2)).hits[0];
    expect(breath.amount).toBe(20);
    expect(breath.text).toMatch(/^Knight takes 20 fire damage \(a failed save of \d+ against 50\)$/);
    // The wall adds 100, so it always saves.
    expect((await use('Gas', 6, 6)).hits[0]).toMatchObject({ amount: 10, original: 21 });
    const net = (await use('Net', 6, 6)).hits[0];
    expect(net.amount).toBe(0);
    expect(net.text).toMatch(/^Wall takes no damage \(21 rolled, 21 less from a save of \d+ against 12\)$/);
  });

  it('roll initiative from the sheets when asked', async () => {
    const { gm, base, knight, ogre } = await fight();
    const started = (await gm.call('POST', `${base}/combat/start`, { roll: true, combatants: [
      { name: 'Ogre', entityId: ogre.id, initiative: 0 }, { name: 'Knight', entityId: knight.id, initiative: 0 }, { name: 'A trap', initiative: 15 },
    ] })).body;
    expect(started.combatants.map((c: any) => c.name)).toEqual(['Knight', 'A trap', 'Ogre']);
    expect(started.combatants[0].initiative).toBeGreaterThanOrEqual(31);
    expect(started.combatants[1].initiative).toBe(15);
  });
});

describe('an export with its pictures', () => {
  it('carries them to the new campaign, and points everything at the new copies', async () => {
    const { gm, base, map } = await table();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const up = await server.app.inject({ method: 'POST', url: `${base}/assets`, payload: png, headers: { authorization: `Bearer ${gm.token}`, 'content-type': 'image/png' } });
    expect(up.statusCode).toBe(200);
    const url = up.json().url as string;
    await gm.call('PATCH', `${base}/maps/${map.id}`, { backgroundUrl: url });
    await gm.call('POST', `${base}/entities`, { name: 'Letter', body: `A letter.\n\n![The letter](${url})` });
    const plain = (await gm.call('GET', `${base}/export`)).body;
    expect(plain.files).toBeUndefined();
    const file = (await gm.call('GET', `${base}/export?files=1`)).body;
    expect(file.files).toHaveLength(1);
    const copy = (await gm.call('POST', '/api/campaigns/import', file)).body;
    const there = (await gm.call('GET', `/api/campaigns/${copy.id}`)).body;
    const moved = there.maps[0].backgroundUrl as string;
    expect(moved).toMatch(/^\/api\/assets\/[0-9a-f]{32}$/);
    expect(moved).not.toBe(url);
    expect(there.entities.find((e: any) => e.name === 'Letter').body).toContain(`![The letter](${moved})`);
    expect((await server.app.inject({ url: moved })).statusCode).toBe(200);
  });
});

describe('encounters', () => {
  it('give every monster its own sheet, token and place in the fight, and clear them away again', async () => {
    const { gm, player, base, map } = await table();
    const model = (await gm.call('POST', `${base}/entities`, { kind: 'monster', name: 'Skeleton', data: { hp: 13, hp_max: 13, initiative: 2, size: 'Large' } })).body;
    const hero = (await gm.call('POST', `${base}/entities`, { kind: 'character', name: 'Hero', visibility: 'party', data: { hp: 10, initiative: 1 } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Hero', x: 1, y: 1, entityId: hero.id });
    const started = await gm.call('POST', `${base}/encounter`, { monsters: [{ name: 'skeleton', count: 3 }, { name: 'Nobody' }], at: { x: 4, y: 4 } });
    expect(started.status).toBe(200);
    expect(started.body.missing).toEqual(['Nobody']);
    expect(started.body.created.map((c: any) => c.name)).toEqual(['Skeleton #1', 'Skeleton #2', 'Skeleton #3']);
    let snap = (await gm.call('GET', base)).body;
    const tokens = snap.tokens.filter((t: any) => t.label.startsWith('Skeleton #'));
    expect(tokens.every((t: any) => t.size === 2)).toBe(true);
    // No two of them share a cell.
    const cells = tokens.flatMap((t: any) => [0, 1].flatMap((dx) => [0, 1].map((dy) => `${t.x + dx},${t.y + dy}`)));
    expect(new Set(cells).size).toBe(cells.length);
    expect(snap.combat.active).toBe(true);
    expect(snap.combat.combatants.map((c: any) => c.name).sort()).toEqual(['Hero', 'Skeleton #1', 'Skeleton #2', 'Skeleton #3']);
    // Hurting one leaves the others, and the sheet they were copied from, as they were.
    await gm.call('POST', `${base}/damage`, { target: started.body.created[0].entityId, amount: 5 });
    snap = (await gm.call('GET', base)).body;
    const hp = (name: string) => snap.entities.find((e: any) => e.name === name).data.hp;
    expect([hp('Skeleton #1'), hp('Skeleton #2'), hp('Skeleton')]).toEqual([8, 13, 13]);
    // A second wave joins the fight that is running and carries on the numbering.
    const more = await gm.call('POST', `${base}/encounter`, { monsters: [{ name: 'Skeleton' }] });
    expect(more.body.created[0].name).toBe('Skeleton #4');
    expect(more.body.combat.combatants).toHaveLength(5);
    expect((await player.call('POST', `${base}/encounter`, { monsters: [{ name: 'Skeleton' }] })).status).toBe(403);
    expect((await gm.call('DELETE', `${base}/encounter`)).body).toEqual({ removed: 4 });
    snap = (await gm.call('GET', base)).body;
    expect(snap.entities.map((e: any) => e.name).sort()).toEqual(['Hero', 'Skeleton']);
    expect(snap.tokens.map((t: any) => t.label)).toEqual(['Hero']);
    expect(snap.combat.active).toBe(false);
    expect(model.id).toBeTruthy();
  });

  it('can be started from a script', async () => {
    const { gm, base } = await table();
    await gm.call('POST', `${base}/entities`, { kind: 'monster', name: 'Rat', data: { hp: 1 } });
    await gm.call('POST', `${base}/scripts`, { name: 'ambush', source: `command('ambush', () => { const made = encounter.start([{ name: 'Rat', count: 2 }]); chat.send(made.created.length + ' rats'); });\ncommand('calm', () => chat.send(encounter.clear().removed + ' gone'));` });
    await gm.call('POST', `${base}/chat`, { text: '!ambush' });
    await gm.call('POST', `${base}/chat`, { text: '!calm' });
    const log = (await gm.call('GET', base)).body.log.map((e: any) => e.payload.text);
    expect(log).toContain('2 rats');
    expect(log).toContain('2 gone');
  });
});

describe('a map seen from an angle', () => {
  it('comes with an example that imports with its pictures', async () => {
    const { gm } = await table();
    const file = JSON.parse(readFileSync(new URL('../../../examples/campaigns/isometric-crypt.campaign.json', import.meta.url), 'utf8'));
    const made = await gm.call('POST', '/api/campaigns/import', file);
    expect(made.status).toBe(200);
    const snap = (await gm.call('GET', `/api/campaigns/${made.body.id}`)).body;
    expect(snap.maps[0]).toMatchObject({ view: 'iso', gridType: 'square' });
    expect(snap.maps[0].backgroundUrl).toMatch(/^\/api\/assets\/[0-9a-f]{32}$/);
    const aldric = snap.tokens.find((t: any) => t.label === 'Aldric');
    expect(Object.keys(aldric.motion.sprites).sort()).toEqual(['down', 'idle', 'left', 'right', 'up']);
    // The pictures were uploaded again, so their addresses are not the ones in the file.
    expect(file.files.some((f: any) => aldric.motion.sprites.down.url.endsWith(f.id))).toBe(false);
    const fight = await gm.call('POST', `/api/campaigns/${made.body.id}/encounter`, { monsters: [{ name: 'Skeleton', count: 3 }], at: { x: 8, y: 7 } });
    expect(fight.body.created).toHaveLength(3);
  });

  it('keeps its view and whether its grid is drawn', async () => {
    const { gm, base, map } = await table();
    expect(map).toMatchObject({ view: 'flat', gridShown: true });
    const changed = (await gm.call('PATCH', `${base}/maps/${map.id}`, { view: 'iso', gridShown: false })).body;
    expect(changed).toMatchObject({ view: 'iso', gridShown: false });
    const file = (await gm.call('GET', `${base}/export`)).body;
    expect(file.maps[0]).toMatchObject({ view: 'iso', gridShown: false });
    const copy = (await gm.call('POST', '/api/campaigns/import', file)).body;
    const maps = (await gm.call('GET', `/api/campaigns/${copy.id}`)).body.maps;
    expect(maps[0]).toMatchObject({ view: 'iso', gridShown: false });
  });
});

describe('abilities with limits', () => {
  it('strike several times, run out, and count as magical for scripts', async () => {
    const { gm, base, map } = await table();
    const dummy = (await gm.call('POST', `${base}/entities`, { name: 'Dummy', visibility: 'party', data: { hp: 1000, ac: 1 } })).body;
    const ogre = (await gm.call('POST', `${base}/entities`, { name: 'Ogre', visibility: 'party', data: { hp: 50, abilities: [
      { name: 'Claws', target: 'cell', roll: '10', effect: 'damage', damageType: 'slashing', times: 3 },
      { name: 'Spell', target: 'cell', roll: '10', effect: 'damage', damageType: 'slashing', magical: true, uses: 1 },
      { name: 'Breath', target: 'cell', roll: '10', effect: 'damage', damageType: 'fire', recharge: 5 },
    ] } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Dummy', x: 2, y: 2, entityId: dummy.id });
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Ogre', x: 3, y: 2, entityId: ogre.id });
    await gm.call('POST', `${base}/scripts`, { name: 'hide', source: `damage((hit) => { if (hit.type === 'slashing' && !hit.magical) hit.multiply(0.5, 'a thick hide'); });` });
    const use = (ability: string) => gm.call('POST', `${base}/entities/${ogre.id}/use`, { ability, target: { x: 2, y: 2 } });
    const hp = async () => (await gm.call('GET', `${base}/entities/${dummy.id}`)).body.data.hp;
    // Three strikes, each halved by the hide.
    const claws = (await use('Claws')).body;
    expect(claws.hits).toHaveLength(3);
    expect(claws.hits.map((h: any) => h.amount)).toEqual([5, 5, 5]);
    const before = await hp();
    expect((await use('Spell')).body.hits[0].amount).toBe(10);
    expect(await hp()).toBe(before - 10);
    const again = await use('Spell');
    expect(again.status).toBe(400);
    expect(again.body.error).toMatch(/no uses of Spell left/);
    expect((await use('Breath')).status).toBe(200);
    expect((await use('Breath')).body.error).toMatch(/not recharged/);
    // A rest is the sheet's count of uses being cleared.
    await gm.call('PATCH', `${base}/entities/${ogre.id}`, { data: { uses_spent: {} } });
    expect((await use('Spell')).status).toBe(200);
    // Its turn coming round rolls for the breath. Twenty turns make a miss on all of them a one in three thousand chance.
    await use('Breath');
    await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'Ogre', initiative: 5, entityId: ogre.id }] });
    for (let i = 0; i < 20; i++) await gm.call('POST', `${base}/combat/next`);
    expect((await gm.call('GET', `${base}/entities/${ogre.id}`)).body.data.uses_spent.Breath).toBe(0);
  });
});

describe('tables to roll on', () => {
  it('roll the die in the heading and log the row', async () => {
    const { gm, player, base } = await table();
    const body = 'On the road:\n\n| d4 | What happens |\n|---|---|\n| 1 | Rain |\n| 2-3 | **Wolves** |\n| 4 | Nothing |\n\n| Name | Price |\n|---|---|\n| Rope | 1 |\n';
    const page = (await gm.call('POST', `${base}/entities`, { kind: 'note', name: 'Road', visibility: 'gm', body })).body;
    const rolled = (await gm.call('POST', `${base}/entities/${page.id}/tables/0/roll`)).body;
    expect(['Rain', 'Wolves', 'Nothing']).toContain(rolled.text);
    expect((await gm.call('POST', `${base}/entities/${page.id}/tables/1/roll`)).status).toBe(404);
    // A hidden page rolls in secret.
    expect((await gm.call('GET', base)).body.log.at(-1).payload.text).toBe(`Road, ${rolled.total}: ${rolled.text}`);
    expect((await player.call('GET', base)).body.log.some((e: any) => String(e.payload.text ?? '').startsWith('Road,'))).toBe(false);
    expect((await player.call('POST', `${base}/entities/${page.id}/tables/0/roll`)).status).toBe(404);
    await gm.call('POST', `${base}/scripts`, { name: 'road', source: `command('road', () => chat.send('Result: ' + tables.roll('Road').text));` });
    await gm.call('POST', `${base}/chat`, { text: '!road' });
    expect((await gm.call('GET', base)).body.log.at(-1).payload.text).toMatch(/^Result: (Rain|Wolves|Nothing)$/);
  });

  it('lets an area carry a link to a page', async () => {
    const { gm, base, map } = await table();
    const made = await gm.call('POST', `${base}/maps/${map.id}/areas`, { name: 'Inn', cells: [[1, 1]], shown: true, actions: [{ on: 'click', do: 'page', value: 'Silver Rose Inn' }] });
    expect(made.status).toBe(200);
  });
});
