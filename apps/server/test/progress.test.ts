import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table } = useServer();
const sheet = async (who: { call: Function }, base: string, id: string) => (await who.call('GET', `${base}/entities/${id}`)).body;
const lastChat = async (who: { call: Function }, base: string) => (await who.call('GET', base)).body.log.filter((e: any) => e.type === 'chat.message').at(-1)?.payload.text;

const FIGHTER = { group: 'Class', levels: [
  { level: 1, grants: [
    { type: 'field', fields: 'hp_max, hp', value: '10 + @con_mod', label: 'Hit points' },
    { type: 'resource', name: 'Second Wind', max: 1, per: 'short' },
    { type: 'ability', ability: { name: 'Second Wind', roll: '5', effect: 'heal', resource: 'Second Wind' } },
    { type: 'choice', name: 'Fighting style', pick: 1, options: [{ name: 'Defence', grants: [{ type: 'field', fields: 'ac', value: 1 }] }, { name: 'Archery', grants: [{ type: 'feature', name: 'Archery', text: '+2 to hit at range' }] }] },
  ] },
  { level: 2, grants: [{ type: 'field', fields: 'hp_max, hp', value: '1d10 + @con_mod', label: 'Hit points' }, { type: 'feature', name: 'Action Surge', text: 'Act again.' }] },
] };
const ELF = { group: 'Species', counts: false, levels: [{ level: 1, grants: [{ type: 'field', fields: 'dex', value: 2 }, { type: 'text', field: 'languages', value: 'Common, Elvish' }] }] };

async function paths(gm: { call: Function }, base: string) {
  await gm.call('POST', `${base}/templates`, { kind: 'character', name: 'Character', fields: [{ key: 'con', label: 'Con', type: 'number', default: 10 }, { key: 'con_mod', label: 'Con mod', type: 'formula', formula: 'floor((@con - 10) / 2)' }] });
  await gm.call('POST', `${base}/entities`, { kind: 'class', name: 'Fighter', visibility: 'party', data: { path: FIGHTER } });
  await gm.call('POST', `${base}/entities`, { kind: 'species', name: 'Elf', visibility: 'party', data: { path: ELF } });
}

describe('characters and levels', () => {
  it('builds a character from paths and levels it when the campaign allows', async () => {
    const { gm, player, base } = await table();
    await paths(gm, base);
    // Without the choice made, nothing is created.
    const short = await player.call('POST', `${base}/characters`, { name: 'Vex', data: { con: 14, ac: 15 }, paths: [{ path: 'Elf' }, { path: 'Fighter' }] });
    expect(short.status).toBe(400);
    expect(short.body.error).toMatch(/Fighting style/);
    expect((await gm.call('GET', `${base}/entities?kind=character`)).body).toHaveLength(0);

    const made = await player.call('POST', `${base}/characters`, { name: 'Vex', data: { con: 14, ac: 15 }, paths: [{ path: 'Elf' }, { path: 'Fighter', picks: { 'Fighter@1/Fighting style': ['Defence'] } }] });
    expect(made.status).toBe(200);
    const vex = made.body.entity;
    expect(vex).toMatchObject({ ownerId: player.id, visibility: 'party', data: { hp_max: 12, hp: 12, ac: 16, dex: 2, level: 1, languages: 'Common, Elvish' } });
    expect(vex.data.paths).toEqual([{ name: 'Elf', level: 1 }, { name: 'Fighter', level: 1 }]);
    expect(await lastChat(player, base)).toBe('Vex joins the campaign: Elf and Fighter.');

    // A milestone campaign: the party is level 1, so the player cannot go further yet.
    const early = await player.call('POST', `${base}/entities/${vex.id}/level`, { path: 'Fighter' });
    expect(early.status).toBe(403);
    expect(early.body.error).toMatch(/party is level 1/);
    expect((await player.call('POST', `${base}/milestone`, {})).status).toBe(403);
    expect((await gm.call('POST', `${base}/milestone`, {})).body.partyLevel).toBe(2);
    const plan = (await player.call('POST', `${base}/entities/${vex.id}/level/plan`, { path: 'Fighter' })).body;
    expect(plan).toMatchObject({ level: 2, open: [] });
    const up = await player.call('POST', `${base}/entities/${vex.id}/level`, { path: 'Fighter', dice: 'average' });
    expect(up.body).toMatchObject({ level: 2, characterLevel: 2, gained: ['Hit points: +8', 'Action Surge'] });
    expect((await sheet(player, base, vex.id)).data).toMatchObject({ hp_max: 20, level: 2, features: [{ name: 'Action Surge', source: 'Fighter 2' }] });
    expect(await lastChat(player, base)).toBe('Vex reaches level 2 of Fighter: Hit points: +8, Action Surge.');
    // Players do not get the best roll, cannot take a second species, and cannot level someone else.
    expect((await player.call('POST', `${base}/entities/${vex.id}/level`, { path: 'Fighter', dice: 'max' })).status).toBe(400);
    expect((await player.call('POST', `${base}/entities/${vex.id}/level`, { path: 'Elf' })).status).toBe(400);
    const other = (await gm.call('POST', `${base}/entities`, { name: 'Brakk', visibility: 'party' })).body;
    expect((await player.call('POST', `${base}/entities/${other.id}/level`, { path: 'Fighter' })).status).toBe(403);
    // Scripts hear about it.
    const leveled = ((await gm.call('GET', `${base}/events?limit=500`)).body as any[]).filter((e) => e.type === 'entity.leveled');
    expect(leveled.at(-1).payload).toMatchObject({ path: 'Fighter', level: 2, entity: { name: 'Vex' } });
  });

  it('levels by experience when the campaign counts it', async () => {
    const { gm, player, base } = await table();
    await paths(gm, base);
    expect((await gm.call('PATCH', base, { progression: { mode: 'xp', thresholds: '0, 100, 300' } })).body.progression).toMatchObject({ mode: 'xp', thresholds: [0, 100, 300] });
    expect((await gm.call('PATCH', base, { progression: { thresholds: [0, 50, 10] } })).status).toBe(400);
    const vex = (await player.call('POST', `${base}/characters`, { name: 'Vex', paths: [{ path: 'Fighter', picks: { 'Fighter@1/Fighting style': ['Archery'] } }] })).body.entity;
    expect((await player.call('POST', `${base}/entities/${vex.id}/level`, { path: 'Fighter' })).body.error).toMatch(/needs 100 experience/);
    expect((await player.call('POST', `${base}/xp`, { amount: 100 })).status).toBe(403);
    const award = (await gm.call('POST', `${base}/xp`, { amount: 150 })).body;
    expect(award).toMatchObject({ each: 150, recipients: [{ name: 'Vex', xp: 150, canLevel: true }] });
    expect(await lastChat(player, base)).toBe('Vex gains 150 experience. Vex can level up.');
    expect((await player.call('POST', `${base}/entities/${vex.id}/level`, { path: 'Fighter' })).status).toBe(200);
  });

  it('spends pools through abilities and rests them back', async () => {
    const { gm, player, base } = await table();
    await paths(gm, base);
    const vex = (await player.call('POST', `${base}/characters`, { name: 'Vex', paths: [{ path: 'Fighter', picks: { 'Fighter@1/Fighting style': ['Archery'] } }] })).body.entity;
    await gm.call('POST', `${base}/damage`, { target: vex.id, amount: 8 });
    expect((await player.call('POST', `${base}/entities/${vex.id}/use`, { ability: 'Second Wind' })).status).toBe(200);
    expect((await sheet(player, base, vex.id)).data).toMatchObject({ hp: 7, resources: [{ name: 'Second Wind', spent: 1 }] });
    const dry = await player.call('POST', `${base}/entities/${vex.id}/use`, { ability: 'Second Wind' });
    expect(dry.status).toBe(400);
    expect(dry.body.error).toMatch(/no Second Wind left/);
    await player.call('POST', `${base}/rest`, { entityId: vex.id, kind: 'short' });
    expect((await sheet(player, base, vex.id)).data).toMatchObject({ hp: 7, resources: [{ spent: 0 }] });
    // Only the game master rests the whole party; a long rest heals.
    expect((await player.call('POST', `${base}/rest`, { kind: 'long' })).status).toBe(403);
    expect((await gm.call('POST', `${base}/rest`, { kind: 'long' })).body.rested).toMatchObject([{ name: 'Vex' }]);
    expect((await sheet(player, base, vex.id)).data.hp).toBe(10);
    // An ability pointing at a pool the sheet lacks says so.
    await player.call('PATCH', `${base}/entities/${vex.id}`, { data: { abilities: [{ name: 'Bless', resource: 'Spell slots' }] } });
    expect((await player.call('POST', `${base}/entities/${vex.id}/use`, { ability: 'Bless' })).body.error).toMatch(/does not have/);
  });
});

describe('quests and the treasury', () => {
  it('tracks objectives, pays out on completion and shares the coins', async () => {
    const { gm, player, base } = await table();
    const vex = (await gm.call('POST', `${base}/entities`, { name: 'Vex', visibility: 'party', ownerId: player.id, data: { gp: 1 } })).body;
    const quest = (await gm.call('POST', `${base}/entities`, { kind: 'quest', name: 'The Sunken Bell', visibility: 'party',
      data: { objectives: [{ text: 'Find the bell' }, { text: 'Ring it at dawn' }], xp: 200, coins: { gp: 51 }, giver: 'Abbot Hale' } })).body;
    expect((await player.call('POST', `${base}/quests/${quest.id}/objective`, { index: 0 })).status).toBe(403);
    const ticked = await gm.call('POST', `${base}/quests/${quest.id}/objective`, { text: 'find the bell' });
    expect(ticked.body.progress).toEqual({ done: 1, of: 2 });
    expect(await lastChat(player, base)).toBe('The Sunken Bell: done: Find the bell (1 of 2)');
    expect((await gm.call('POST', `${base}/quests/${quest.id}/objective`, { index: 7 })).status).toBe(404);
    expect((await gm.call('POST', `${base}/quests/${vex.id}/status`, { status: 'done' })).status).toBe(400);

    expect((await gm.call('POST', `${base}/quests/${quest.id}/status`, { status: 'done' })).body.paid).toBe(true);
    expect((await sheet(player, base, quest.id)).data.status).toBe('done');
    expect((await sheet(player, base, vex.id)).data.xp).toBe(200);
    const treasury = (await player.call('GET', `${base}/treasury`)).body;
    expect(treasury).toMatchObject({ kind: 'treasury', data: { gp: 51 } });
    // Finishing it twice pays once.
    await gm.call('POST', `${base}/quests/${quest.id}/status`, { status: 'done' });
    expect((await sheet(player, base, vex.id)).data.xp).toBe(200);

    // Players add loot, share the coins and hand things out.
    await gm.call('POST', `${base}/entities`, { kind: 'item', name: 'Silver key', visibility: 'party' });
    await player.call('POST', `${base}/treasury/loot`, { coins: { sp: 3 }, items: ['Silver key', { name: 'Rope', qty: 2 }] });
    expect(await lastChat(player, base)).toBe("The party's treasury gains 3 sp, Silver key and 2 × Rope.");
    expect((await player.call('POST', `${base}/treasury/loot`, { coins: { gp: -100 } })).body.error).toMatch(/holds only 51 gp/);
    const second = (await gm.call('POST', `${base}/entities`, { name: 'Brakk', visibility: 'party', ownerId: player.id })).body;
    expect((await player.call('POST', `${base}/treasury/split`)).body).toMatchObject({ each: { gp: 25, sp: 1 }, left: { gp: 1, sp: 1 } });
    expect((await sheet(player, base, vex.id)).data).toMatchObject({ gp: 26, sp: 1 });
    expect((await sheet(player, base, second.id)).data).toMatchObject({ gp: 25 });
    await player.call('POST', `${base}/treasury/give`, { item: 'silver key', to: vex.id });
    await player.call('POST', `${base}/treasury/give`, { item: 'Rope', to: 'Vex' });
    const after = (await sheet(player, base, vex.id)).data;
    expect(after.items).toHaveLength(1);
    expect(after.equipment).toBe('Rope');
    expect((await player.call('GET', `${base}/treasury`)).body.data).toMatchObject({ gp: 1, sp: 1, loot: [{ name: 'Rope', qty: 1 }] });
  });

  it('are open to scripts', async () => {
    const { gm, player, base } = await table();
    await gm.call('POST', `${base}/entities`, { name: 'Vex', visibility: 'party', ownerId: player.id });
    await gm.call('POST', `${base}/entities`, { kind: 'quest', name: 'Rats', visibility: 'party', data: { objectives: [{ text: 'Clear the cellar' }], xp: 50 } });
    await gm.call('POST', `${base}/scripts`, { name: 'quests', source: `
      command('cleared', () => { quests.objective('Rats', 0); party.loot({ coins: { gp: 9 } }); quests.complete('Rats'); });` });
    await gm.call('POST', `${base}/scripts`, { name: 'cheer', source: `
      on('quest.completed', (e) => chat.send('Well done: ' + e.payload.quest.name + ', ' + party.treasury().data.gp + ' gp banked, ' + quests.list().length + ' quest'));` });
    await gm.call('POST', `${base}/chat`, { text: '!cleared' });
    const said = (await gm.call('GET', base)).body.log.map((e: any) => e.payload.text);
    expect(said).toContain('Quest complete: Rats.');
    expect(said).toContain('Vex gains 50 experience for Rats.');
    expect(said.some((t: string) => /^Well done: Rats, \d+ gp banked, 1 quest$/.test(t ?? ''))).toBe(true);
  });
});
