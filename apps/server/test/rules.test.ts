import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table } = useServer();

describe('rules a script adds to the game', () => {
  it('changes rolls and initiative, redirects and refuses moves, and refuses rests', async () => {
    const { gm, player, base, map } = await table();
    const vex = (await player.call('POST', `${base}/entities`, { name: 'Vex', kind: 'character', data: { hp: 5, hp_max: 12, dex: 2 } })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Vex', x: 1, y: 1, entityId: vex.id })).body;
    const made = await gm.call('POST', `${base}/scripts`, { name: 'House rules', source: `
      rule('roll', (r) => r.add(1, 'Bless'), { entity: 'Vex', label: 'attack' });
      rule('roll', (r) => { if (r.label === 'cursed') r.set(1, 'The curse'); });
      rule('initiative', (i) => i.add(5, 'Alert'), { entity: 'Vex' });
      rule('move', (m) => {
        if (m.to.x === 5) m.redirect(6, m.to.y);          // a slide trap
        if (m.to.x === 9 && m.by.role !== 'gm') m.cancel('The portcullis is down');
      });
      rule('rest', (r) => { if (r.kind === 'long' && state.get('hunted')) r.cancel('Nobody sleeps while the hunt is on'); });
      command('hunt', () => state.set('hunted', true));
    ` });
    expect(made.body.error).toBeNull();

    const plain = (await player.call('POST', `${base}/roll`, { expr: '10', entityId: vex.id, label: 'Stealth' })).body;
    expect([plain.total, plain.notes]).toEqual([10, undefined]);
    const blessed = (await player.call('POST', `${base}/roll`, { expr: '10', entityId: vex.id, label: 'Sword attack' })).body;
    expect(blessed).toMatchObject({ total: 11, text: expect.stringContaining('+ 1 (Bless)'), notes: [{ by: 'House rules', text: 'Bless', from: 10, to: 11 }] });
    expect((await gm.call('POST', `${base}/roll`, { expr: '2d6+20', label: 'cursed' })).body.total).toBe(1);

    const fight = (await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'Wolf', initiative: 12 }, { name: 'Vex', entityId: vex.id, initiative: 10 }] })).body;
    expect(fight.combatants.map((c: any) => [c.name, c.initiative])).toEqual([['Vex', 15], ['Wolf', 12]]);

    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 5, y: 2 })).body).toMatchObject({ x: 6, y: 2 });
    const stopped = await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 9, y: 2 });
    expect([stopped.status, stopped.body.error]).toEqual([400, 'The portcullis is down']);
    expect((await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 9, y: 2 })).body.x).toBe(9);

    expect((await player.call('POST', `${base}/rest`, { kind: 'long', entityId: vex.id })).status).toBe(200);
    await gm.call('POST', `${base}/chat`, { text: '!hunt' });
    const awake = await player.call('POST', `${base}/rest`, { kind: 'long', entityId: vex.id });
    expect([awake.status, awake.body.error]).toEqual([400, 'Nobody sleeps while the hunt is on']);
    expect((await player.call('POST', `${base}/rest`, { kind: 'short', entityId: vex.id })).status).toBe(200);
  });

  it('refuses a rule it does not know, and leaves things alone when a rule throws', async () => {
    const { gm, base } = await table();
    expect((await gm.call('POST', `${base}/scripts`, { name: 'Bad', source: `rule('weather', () => {});` })).body.error).toMatch(/no rule "weather"/);
    await gm.call('POST', `${base}/scripts`, { name: 'Broken', source: `rule('roll', (r) => { throw new Error('oops'); });` });
    expect((await gm.call('POST', `${base}/roll`, { expr: '7' })).body.total).toBe(7);
  });
});
