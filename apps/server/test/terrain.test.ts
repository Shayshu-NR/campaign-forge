import { describe, expect, it } from 'vitest';
import { useServer, type Client } from './helpers.js';

const { server, table } = useServer();
const events = async (who: Client, base: string, type: string) => (await who.call('GET', `${base}/events`)).body.filter((e: any) => e.type === type);
const texts = async (who: Client, base: string) => (await events(who, base, 'chat.message')).map((e: any) => e.payload.text);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** A table with a player's token at 1,1 and a monster at 8,8. */
async function scene() {
  const t = await table();
  const { gm, player, base, map } = t;
  const nyx = (await gm.call('POST', `${base}/entities`, { name: 'Nyx', kind: 'character', visibility: 'party', ownerId: player.id })).body;
  const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', x: 1, y: 1, entityId: nyx.id })).body;
  const ogre = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Ogre', x: 8, y: 8 })).body;
  const maps = `${base}/maps/${map.id}`;
  return { ...t, nyx, token, ogre, maps };
}

describe('tiles', () => {
  it('are a set the game master builds, with a starter set to begin from', async () => {
    const { gm, player, base } = await table();
    const made = await gm.call('POST', `${base}/tiles`, { name: 'Mossy wall', color: '#3A5F3A', blocksSight: true, blocksMove: true });
    expect(made.body).toMatchObject({ name: 'Mossy wall', color: '#3a5f3a', blocksSight: true, blocksMove: true, imageUrl: null });
    expect((await gm.call('POST', `${base}/tiles`, { name: 'mossy wall' })).body.error).toMatch(/already a tile/);
    expect((await gm.call('POST', `${base}/tiles`, { name: 'Bad', color: 'green' })).status).toBe(400);
    expect((await player.call('POST', `${base}/tiles`, { name: 'Mine' })).status).toBe(403);

    // A picture has to be an uploaded image of this campaign.
    const upload = await server.app.inject({ method: 'POST', url: `${base}/assets`, payload: PNG, headers: { authorization: `Bearer ${gm.token}`, 'content-type': 'image/png' } });
    const pictured = await gm.call('PATCH', `${base}/tiles/${made.body.id}`, { assetId: upload.json().id });
    expect(pictured.body.imageUrl).toBe(upload.json().url);
    expect(pictured.body.name).toBe('Mossy wall');
    expect((await gm.call('PATCH', `${base}/tiles/${made.body.id}`, { assetId: 'nope' })).status).toBe(400);

    const starter = (await gm.call('POST', `${base}/tiles/starter`)).body;
    expect(starter.map((t: any) => t.name)).toEqual(expect.arrayContaining(['Stone wall', 'Wooden door', 'Water', 'Mossy wall']));
    expect((await gm.call('POST', `${base}/tiles/starter`)).body).toHaveLength(starter.length);
    expect((await player.call('GET', base)).body.tiles).toHaveLength(starter.length);
  });

  it('stop movement and sight according to their rules', async () => {
    const { gm, player, base, map, token, maps } = await scene();
    const tiles = (await gm.call('POST', `${base}/tiles/starter`)).body;
    const id = (name: string) => tiles.find((t: any) => t.name === name).id;
    // A stone wall down column 3, a window at 3,1, and water at 2,2.
    const painted = await gm.call('POST', `${maps}/tiles`, { tile: 'stone wall', cells: Array.from({ length: map.rows }, (_, y) => [3, y]) });
    expect(painted.body.tiles['3,5']).toBe(id('Stone wall'));
    await gm.call('POST', `${maps}/tiles`, { tile: id('Water'), cells: [[2, 2], [6, 6], [99, 99]] });
    // Vision goes on once the walls are up, so nothing behind them has been explored.
    await gm.call('PATCH', maps, { vision: true });
    const behindWall = (await gm.call('GET', maps)).body.visible;
    expect(behindWall).toContain('3,1');
    expect(behindWall).not.toContain('5,1');

    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 1 })).body.error).toBe('A wall is in the way');
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 2, y: 2 })).status).toBe(200);
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 1, y: 1 });

    // A window lets the party see through but not walk through.
    await gm.call('POST', `${maps}/tiles`, { tile: 'Window', cells: [[3, 1]] });
    expect((await gm.call('GET', maps)).body.visible).toContain('5,1');
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 1 })).status).toBe(400);
    // Players only learn of tiles they have seen.
    const seen = (await player.call('GET', base)).body.maps[0];
    expect(seen.tiles['3,1']).toBe(id('Window'));
    expect(seen.tiles['2,2']).toBe(id('Water'));
    expect(seen.tiles['6,6']).toBeUndefined();

    // Changing a tile's rules changes every map it is on; deleting it clears it.
    await gm.call('PATCH', `${base}/tiles/${id('Window')}`, { blocksSight: true });
    expect((await gm.call('GET', maps)).body.visible).not.toContain('5,1');
    await gm.call('DELETE', `${base}/tiles/${id('Window')}`);
    const after = (await gm.call('GET', maps)).body;
    expect(after.tiles['3,1']).toBeUndefined();
    expect(after.visible).toContain('5,1');
    // Clearing cells.
    expect((await gm.call('POST', `${maps}/tiles`, { tile: null, cells: [[2, 2]] })).body.tiles['2,2']).toBeUndefined();
    expect((await player.call('POST', `${maps}/tiles`, { tile: null, cells: [[3, 3]] })).status).toBe(403);
  });
});

describe('areas', () => {
  it('are made on a map and kept from players unless shown', async () => {
    const { gm, player, base, maps } = await scene();
    const trap = await gm.call('POST', `${maps}/areas`, { name: 'Pit trap', cells: [[4, 4], [5, 4]], actions: [{ on: 'enter', do: 'whisper', value: '{token} is over the pit' }] });
    expect(trap.status).toBe(200);
    expect(trap.body).toMatchObject({ name: 'Pit trap', cells: ['4,4', '5,4'], shown: false, trips: 'party' });
    const lever = (await gm.call('POST', `${maps}/areas`, { name: 'Lever', cells: [[0, 5]], shown: true, clickable: true, actions: [{ on: 'click', do: 'message', value: 'Clunk.' }] })).body;
    expect((await gm.call('POST', `${maps}/areas`, { name: 'lever' })).body.error).toMatch(/already has an area/);
    expect((await gm.call('POST', `${maps}/areas`, { name: 'Bad', actions: [{ on: 'enter', do: 'explode' }] })).status).toBe(400);
    expect((await player.call('POST', `${maps}/areas`, { name: 'Mine' })).status).toBe(403);

    const seen = (await player.call('GET', base)).body.maps[0].areas;
    expect(seen).toEqual([{ ...lever, actions: [] }]);
    expect(JSON.stringify((await player.call('GET', `${base}/events`)).body)).not.toContain('Pit trap');

    expect((await gm.call('PATCH', `${maps}/areas/${lever.id}`, { color: '#00ff00' })).body).toMatchObject({ name: 'Lever', color: '#00ff00', clickable: true });
    expect((await gm.call('DELETE', `${maps}/areas/Pit trap`)).status).toBe(200);
    expect((await gm.call('GET', `${maps}/areas`)).body.map((a: any) => a.name)).toEqual(['Lever']);
  });

  it('react to tokens walking in and out', async () => {
    const { gm, player, base, token, ogre, maps } = await scene();
    await gm.call('POST', `${maps}/areas`, {
      name: 'Shrine', cells: [[4, 1], [5, 1], [4, 2], [5, 2]],
      actions: [
        { on: 'enter', do: 'message', value: '{token} feels a chill in the {area}.' },
        { on: 'enter', do: 'whisper', value: 'First visit by {token}', once: true },
        { on: 'leave', do: 'message', value: 'The chill fades.' },
      ],
    });
    const move = (who: Client, id: string, x: number, y: number) => who.call('PATCH', `${base}/tokens/${id}`, { x, y });
    await move(player, token.id, 4, 1);
    await move(player, token.id, 5, 2); // still inside: nothing new
    await move(player, token.id, 6, 2);
    await move(player, token.id, 5, 1);
    expect(await texts(gm, base)).toEqual(['Nyx feels a chill in the Shrine.', 'First visit by Nyx', 'The chill fades.', 'Nyx feels a chill in the Shrine.']);
    expect(await texts(player, base)).toEqual(['Nyx feels a chill in the Shrine.', 'The chill fades.', 'Nyx feels a chill in the Shrine.']);
    const entered = await events(gm, base, 'area.entered');
    expect(entered).toHaveLength(2);
    expect(entered[0].payload).toMatchObject({ area: { name: 'Shrine' }, token: { label: 'Nyx' }, party: true, by: player.id });
    // The area is not shown, so players do not get its events.
    expect(await events(player, base, 'area.entered')).toHaveLength(0);

    // Monsters raise the event but do not set off the actions, unless the area says anyone does.
    await move(gm, ogre.id, 4, 2);
    expect((await events(gm, base, 'area.entered')).at(-1).payload).toMatchObject({ token: { label: 'Ogre' }, party: false });
    expect(await texts(gm, base)).toHaveLength(4);
    await gm.call('PATCH', `${maps}/areas/Shrine`, { trips: 'anyone' });
    await move(gm, ogre.id, 8, 8);
    expect((await texts(gm, base)).at(-1)).toBe('The chill fades.');

    // Resetting lets the once-only action happen again.
    expect((await gm.call('GET', `${maps}/areas`)).body[0].actions[1].done).toBe(true);
    expect((await gm.call('POST', `${maps}/areas/Shrine/reset`)).body.actions[1].done).toBe(false);
  });

  it('can be clicked: a door that opens, within reach', async () => {
    const { gm, player, base, token, maps } = await scene();
    await gm.call('POST', `${base}/tiles/starter`);
    await gm.call('POST', `${maps}/tiles`, { tile: 'Wooden door', cells: [[5, 1]] });
    const door = (await gm.call('POST', `${maps}/areas`, {
      name: 'Door', cells: [[5, 1]], shown: true, clickable: true, reach: 1,
      actions: [{ on: 'click', do: 'tile', value: 'Open door' }, { on: 'click', do: 'message', value: '{token} opens the door.' }],
    })).body;
    const hidden = (await gm.call('POST', `${maps}/areas`, { name: 'Secret switch', cells: [[0, 0]], clickable: true })).body;

    expect((await player.call('POST', `${maps}/areas/${door.id}/click`)).body.error).toBe('Move one of your tokens within 1 cell of Door to use it');
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 5, y: 1 })).body.error).toBe('A wall is in the way');
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 4, y: 1 });
    const clicked = await player.call('POST', `${maps}/areas/${door.id}/click`);
    expect(clicked.status).toBe(200);
    expect(clicked.body).toMatchObject({ area: { name: 'Door', actions: [] }, tokenId: token.id });
    expect((await texts(player, base)).at(-1)).toBe('Nyx opens the door.');
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 5, y: 1 })).status).toBe(200);
    expect((await events(player, base, 'area.clicked'))[0].payload.area).toMatchObject({ name: 'Door', actions: [] });

    // Players cannot click what they cannot see, by id or by name.
    expect((await player.call('POST', `${maps}/areas/${hidden.id}/click`)).status).toBe(404);
    expect((await player.call('POST', `${maps}/areas/Door/click`)).status).toBe(404);
    expect((await gm.call('POST', `${maps}/areas/Secret switch/click`)).status).toBe(200);
  });

  it('lift fog, play animations and report actions that cannot run', async () => {
    const { gm, player, base, token, maps } = await scene();
    await gm.call('PATCH', maps, { fogEnabled: true });
    await gm.call('POST', `${base}/animations`, { name: 'Flash', steps: [{ type: 'glow' }] });
    await gm.call('POST', `${maps}/areas`, {
      name: 'Vault', cells: [[6, 6], [7, 6], [6, 7], [7, 7]],
      actions: [{ on: 'enter', do: 'music', value: 'No such track' }, { on: 'enter', do: 'reveal' }, { on: 'enter', do: 'animation', value: 'Flash' }],
    });
    // Under fog the player cannot see their own token yet, so the game master walks it in.
    expect((await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 6, y: 6 })).status).toBe(200);
    expect((await gm.call('GET', maps)).body.revealed).toEqual(expect.arrayContaining(['6,6', '7,7']));
    expect((await events(player, base, 'animation.played'))[0].payload).toMatchObject({ from: { px: 6.5, py: 6.5 } });
    expect((await texts(gm, base)).at(-1)).toMatch(/Could not react to Nyx: There is no track called "No such track"/);
    expect(await texts(player, base)).toEqual([]);
  });

  it('run scripts: by event, by name, and by command', async () => {
    const { gm, player, base, token, map, maps } = await scene();
    await gm.call('POST', `${base}/tiles/starter`);
    await gm.call('POST', `${maps}/tiles`, { tile: 'Stone wall', cells: [[9, 0], [9, 1]] });
    await gm.call('POST', `${maps}/areas`, { name: 'Boss room', cells: [[6, 0], [7, 0], [6, 1], [7, 1]], actions: [{ on: 'enter', do: 'command', value: 'alarm loud' }] });
    await gm.call('POST', `${maps}/areas`, { name: 'Gate', cells: [[9, 0], [9, 1]] });
    await gm.call('POST', `${maps}/areas`, { name: 'Lever', cells: [[5, 5]], shown: true, clickable: true });
    const script = await gm.call('POST', `${base}/scripts`, {
      name: 'Dungeon', source: `
        area('Boss room', {
          enter: (e) => e.payload.party && chat.send(e.payload.token.label + ' wakes the dragon'),
          leave: (e) => chat.send(e.payload.token.label + ' flees'),
        });
        area('Lever', { click: (e) => {
          const gate = maps.area(e.payload.mapId, 'Gate');
          maps.setTiles(e.payload.mapId, gate.cells, null);
          chat.send('The gate grinds open (' + tiles.list().length + ' tiles known)');
        } });
        command('alarm', (args, ctx) => chat.send('ALARM ' + args.join(' ') + ' by ' + ctx.user.name));
      `,
    });
    expect(script.status).toBe(200);
    expect(script.body.subscriptions.sort()).toEqual(['area.clicked', 'area.entered', 'area.left']);

    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 6, y: 1 });
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 5, y: 1 });
    expect((await texts(gm, base)).sort()).toEqual(['ALARM loud by Boss room', 'Nyx flees', 'Nyx wakes the dragon']);

    expect((await gm.call('GET', maps)).body.tiles['9,0']).toBeTruthy();
    await player.call('POST', `${maps}/areas/${(await player.call('GET', base)).body.maps[0].areas[0].id}/click`);
    expect((await gm.call('GET', maps)).body.tiles).toEqual({});
    expect((await texts(gm, base)).at(-1)).toMatch(/^The gate grinds open \(\d+ tiles known\)$/);
    expect(map.id).toBeTruthy();
  });

  it('travel with an export, tiles and all', async () => {
    const { gm, base, maps } = await scene();
    await gm.call('POST', `${base}/tiles/starter`);
    await gm.call('POST', `${maps}/tiles`, { tile: 'Lava', cells: [[2, 2], [2, 3]] });
    await gm.call('POST', `${maps}/areas`, { name: 'Lava pool', cells: [[2, 2], [2, 3]], actions: [{ on: 'enter', do: 'message', value: 'Ouch' }] });
    const file = (await gm.call('GET', `${base}/export`)).body;
    const copy = (await gm.call('POST', '/api/campaigns/import', file)).body;
    const snap = (await gm.call('GET', `/api/campaigns/${copy.id}`)).body;
    const lava = snap.tiles.find((t: any) => t.name === 'Lava');
    expect(snap.maps[0].tiles).toEqual({ '2,2': lava.id, '2,3': lava.id });
    expect(snap.maps[0].areas[0]).toMatchObject({ name: 'Lava pool', cells: ['2,2', '2,3'], actions: [{ on: 'enter', do: 'message', value: 'Ouch' }] });
  });
});

describe('stairs between maps', () => {
  it('carries a token to another floor, and the table follows a player\'s character', async () => {
    const { gm, player, base, map } = await table();
    const upstairs = (await gm.call('POST', `${base}/maps`, { name: 'Upper floor', cols: 10, rows: 10 })).body;
    const vex = (await player.call('POST', `${base}/entities`, { name: 'Vex', kind: 'character' })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Vex', x: 1, y: 1, entityId: vex.id })).body;
    const rat = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Rat', x: 6, y: 6 })).body;
    const stairs = await gm.call('POST', `${base}/maps/${map.id}/areas`, { name: 'Stairs up', cells: [[3, 3]], trips: 'anyone', actions: [{ on: 'enter', do: 'travel', value: 'upper floor at 8, 2' }] });
    expect(stairs.status).toBe(200);

    // A monster takes the stairs: it changes map, the table stays.
    await gm.call('PATCH', `${base}/tokens/${rat.id}`, { x: 3, y: 3 });
    let snap = (await gm.call('GET', base)).body;
    expect(snap.tokens.find((t: any) => t.id === rat.id)).toMatchObject({ mapId: upstairs.id, x: 8, y: 2 });
    expect(snap.campaign.activeMapId).toBe(map.id);
    expect((await player.call('GET', base)).body.tokens.map((t: any) => t.label)).toEqual(['Vex']);

    // The player's character follows, and the players are shown the floor it arrived on.
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 3 });
    snap = (await player.call('GET', base)).body;
    expect(snap.campaign.activeMapId).toBe(upstairs.id);
    expect(snap.maps.map((m: any) => m.name)).toEqual(['Upper floor']);
    expect(snap.tokens.map((t: any) => [t.label, t.x, t.y]).sort()).toEqual([['Rat', 8, 2], ['Vex', 8, 2]]);
  });
});
