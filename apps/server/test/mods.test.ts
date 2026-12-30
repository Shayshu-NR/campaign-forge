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

describe('panels and buttons from mods', () => {
  const mod = {
    format: 'campaign-forge-mod', id: 'weather', name: 'Weather', version: '1.0.0',
    panels: [
      { id: 'sky', title: 'Weather', body: 'Clear skies.', buttons: [{ label: 'Look up', command: 'sky', args: ['look'] }] },
      { id: 'notes', title: 'Storm notes', for: 'gm', body: 'Lightning strikes on a 1.' },
      { id: 'mood', title: 'Mood', where: 'sheet', kinds: ['character'] },
    ],
    buttons: [
      { label: 'Change the weather', command: 'sky', args: ['change'], for: 'gm', confirm: 'Change it?' },
      { label: 'Cheer up', command: 'cheer', where: 'sheet', kinds: ['character'] },
    ],
    scripts: [{ name: 'Sky', source: `
      command('sky', (args, ctx) => {
        if (args[0] === 'change') panels.set('sky', { body: 'Rain, since ' + ctx.user.name + ' said so.', buttons: [{ label: 'Take cover', command: 'sky', args: ['cover'] }] });
        else chat.send('sky:' + args[0] + ':' + ctx.role);
      });
      command('cheer', (args) => {
        const sheet = entities.get(args[0]);
        panels.set('mood', { title: 'Mood of ' + sheet.name, body: 'Cheerful.' }, { sheet: sheet.id });
      });
      command('bad', () => panels.set('nope', 'x'));
    ` }],
  };

  it('shows each member what is meant for them, and runs commands when buttons are pressed', async () => {
    const { gm, player, base } = await table();
    const vex = (await player.call('POST', `${base}/entities`, { name: 'Vex', kind: 'character' })).body;
    const secret = (await gm.call('POST', `${base}/entities`, { name: 'Spy', kind: 'character' })).body;
    const m = (await gm.call('POST', `${base}/mods`, mod)).body;
    expect(m).toMatchObject({ panels: 3, buttons: 2 });
    const chat = async () => (await gm.call('GET', base)).body.log.filter((e: any) => e.type === 'chat.message').map((e: any) => e.payload.text);

    const seen = (await player.call('GET', `${base}/mods/ui`)).body;
    expect(seen.panels.map((p: any) => p.id)).toEqual(['sky', 'mood']);
    expect(seen.panels[0]).toMatchObject({ title: 'Weather', body: 'Clear skies.', where: 'table', buttons: [{ label: 'Look up' }] });
    expect(seen.buttons).toEqual([{ mod: m.id, modName: 'Weather', index: 1, where: 'sheet', kinds: ['character'], label: 'Cheer up' }]);
    expect(JSON.stringify(seen)).not.toContain('command');
    const all = (await gm.call('GET', `${base}/mods/ui`)).body;
    expect([all.panels.length, all.buttons.length, all.buttons[0].confirm]).toEqual([3, 2, 'Change it?']);

    // A panel's button runs its command as whoever pressed it; a game master's button is not a player's to press.
    expect((await player.call('POST', `${base}/mods/${m.id}/press`, { panel: 'sky', index: 0 })).status).toBe(200);
    expect((await chat()).at(-1)).toBe('sky:look:player');
    expect((await player.call('POST', `${base}/mods/${m.id}/press`, { index: 0 })).status).toBe(404);
    expect((await gm.call('POST', `${base}/mods/${m.id}/press`, { index: 0 })).status).toBe(200);
    const after = (await player.call('GET', `${base}/mods/ui`)).body.panels[0];
    expect(after).toMatchObject({ title: 'Weather', body: expect.stringMatching(/^Rain, since game/), buttons: [{ label: 'Take cover' }] });
    await player.call('POST', `${base}/mods/${m.id}/press`, { panel: 'sky', index: 0 });
    expect((await chat()).at(-1)).toBe('sky:cover:player');

    // A sheet's button passes the sheet along, and a panel can read differently on each sheet.
    expect((await player.call('POST', `${base}/mods/${m.id}/press`, { index: 1 })).body.error).toMatch(/belongs on a sheet/);
    expect((await player.call('POST', `${base}/mods/${m.id}/press`, { index: 1, sheetId: secret.id })).status).toBe(404);
    await player.call('POST', `${base}/mods/${m.id}/press`, { index: 1, sheetId: vex.id });
    await gm.call('POST', `${base}/mods/${m.id}/press`, { index: 1, sheetId: secret.id });
    const mood = (await player.call('GET', `${base}/mods/ui`)).body.panels[1];
    expect(mood.sheets).toEqual({ [vex.id]: { title: 'Mood of Vex', body: 'Cheerful.', buttons: [] } });
    expect(Object.keys((await gm.call('GET', `${base}/mods/ui`)).body.panels[2].sheets).sort()).toEqual([secret.id, vex.id].sort());

    // Switched off, it shows nothing and its buttons are gone.
    await gm.call('PATCH', `${base}/mods/${m.id}`, { enabled: false });
    expect((await player.call('GET', `${base}/mods/ui`)).body).toEqual({ panels: [], buttons: [] });
    expect((await player.call('POST', `${base}/mods/${m.id}/press`, { panel: 'sky', index: 0 })).status).toBe(404);
  });

  it('checks what a mod declares and what a script writes', async () => {
    const { gm, base } = await table();
    expect((await gm.call('POST', `${base}/mods`, { ...mod, panels: [{ id: 'a b' }] })).status).toBe(400);
    expect((await gm.call('POST', `${base}/mods`, { ...mod, buttons: [{ label: 'x', command: 'y', where: 'moon' }] })).body.error).toMatch(/"table" or "sheet"/);
    await gm.call('POST', `${base}/mods`, mod);
    await gm.call('POST', `${base}/chat`, { text: '!bad' });
    const script = (await gm.call('GET', `${base}/scripts`)).body[0];
    expect((await gm.call('GET', `${base}/scripts/${script.id}/logs`)).body.some((l: any) => /no panel "nope"/.test(l.message))).toBe(true);
  });
});
