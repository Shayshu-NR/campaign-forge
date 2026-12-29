import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table } = useServer();
const gritty = JSON.parse(readFileSync(new URL('../../../examples/mods/gritty-rests.json', import.meta.url), 'utf8'));

describe('mods', () => {
  it('installs the example, applies its settings, and removes it cleanly', async () => {
    const { gm, player, base, map } = await table();
    expect((await player.call('POST', `${base}/mods`, gritty)).status).toBe(403);
    const vex = (await player.call('POST', `${base}/entities`, { name: 'Vex', kind: 'character', data: { hp: 3, hp_max: 10 } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Vex', x: 1, y: 1, entityId: vex.id });
    await gm.call('POST', `${base}/maps/${map.id}/areas`, { name: 'Camp', cells: [[4, 4], [5, 4]] });

    const mod = (await gm.call('POST', `${base}/mods`, gritty)).body;
    expect(mod).toMatchObject({ modId: 'gritty-rests', version: '1.0.0', enabled: true, updated: false, added: { scripts: 2, sheets: 1, templates: 0 }, values: { safeAreas: 'Inn, Camp', fumbles: true, luck: 0 } });
    expect(mod.scripts.map((s: any) => [s.name, s.error])).toEqual([['Gritty rests: Dice', null], ['Gritty rests: Rests', null]]);

    const tired = await player.call('POST', `${base}/rest`, { kind: 'long', entityId: vex.id });
    expect([tired.status, tired.body.error]).toEqual([400, 'Vex needs somewhere safe to sleep: inn or camp']);
    const token = (await gm.call('GET', base)).body.tokens[0];
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 4, y: 4 });
    expect((await player.call('POST', `${base}/rest`, { kind: 'long', entityId: vex.id })).status).toBe(200);

    // Settings the game master fills in reach the scripts.
    expect((await gm.call('PATCH', `${base}/mods/${mod.id}`, { values: { luck: 'lots' } })).status).toBe(400);
    expect((await gm.call('PATCH', `${base}/mods/${mod.id}`, { values: { luck: 2, safeAreas: 'Inn' } })).body.values).toMatchObject({ luck: 2, safeAreas: 'Inn' });
    expect((await gm.call('POST', `${base}/roll`, { expr: '10', label: 'Luck check' })).body.total).toBe(12);
    expect((await player.call('POST', `${base}/rest`, { kind: 'long', entityId: vex.id })).status).toBe(400);

    // Switched off, its rules stop; an update keeps the settings and does not duplicate sheets.
    await gm.call('PATCH', `${base}/mods/${mod.id}`, { enabled: false });
    expect((await gm.call('POST', `${base}/roll`, { expr: '10', label: 'Luck check' })).body.total).toBe(10);
    const next = (await gm.call('POST', `${base}/mods`, { ...gritty, version: '1.1.0', scripts: [gritty.scripts[1]] })).body;
    expect(next).toMatchObject({ id: mod.id, version: '1.1.0', updated: true, enabled: false, added: { sheets: 0 }, skipped: ['Fumbles'], values: { luck: 2 } });
    expect(next.scripts.map((s: any) => s.name)).toEqual(['Gritty rests: Dice']);

    const gone = (await gm.call('DELETE', `${base}/mods/${mod.id}?sheets=true`)).body;
    expect(gone.removed).toEqual({ scripts: 1, sheets: 1 });
    expect((await gm.call('GET', `${base}/scripts`)).body).toEqual([]);
    expect((await gm.call('GET', `${base}/mods`)).body).toEqual([]);
  });

  it('refuses what is not a mod, honours requirements, and packs a campaign\'s parts as one', async () => {
    const { gm, base } = await table();
    expect((await gm.call('POST', `${base}/mods`, { name: 'x' })).body.error).toMatch(/not a mod file/);
    expect((await gm.call('POST', `${base}/mods`, { ...gritty, id: 'Bad Id!' })).status).toBe(400);
    const addon = { format: 'campaign-forge-mod', id: 'grittier', name: 'Grittier', version: '0.1.0', requires: ['gritty-rests'] };
    expect((await gm.call('POST', `${base}/mods`, addon)).body.error).toMatch(/Install gritty-rests first/);
    const base1 = (await gm.call('POST', `${base}/mods`, gritty)).body;
    expect((await gm.call('POST', `${base}/mods`, addon)).status).toBe(200);
    expect((await gm.call('DELETE', `${base}/mods/${base1.id}`)).body.error).toMatch(/Grittier builds on this mod/);

    const script = (await gm.call('POST', `${base}/scripts`, { name: 'Greeter', source: `command('hi', () => chat.send('Hello'));` })).body;
    await gm.call('POST', `${base}/entities`, { name: 'Rusty key', kind: 'item', data: { weight: 1 } });
    const packed = (await gm.call('POST', `${base}/mods/build`, { id: 'my-table', name: 'My table', scripts: [script.id], kinds: ['item'], settings: [{ key: 'tone', label: 'Tone', type: 'choice', options: ['grim', 'silly'] }] })).body;
    expect(packed).toMatchObject({ format: 'campaign-forge-mod', id: 'my-table', version: '1.0.0', scripts: [{ name: 'Greeter' }], sheets: [{ name: 'Rusty key', kind: 'item', data: { weight: 1 } }], settings: [{ key: 'tone', default: 'grim' }] });
  });
});
