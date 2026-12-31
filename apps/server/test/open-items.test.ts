import { describe, expect, it } from 'vitest';
import { edgeBlocks, lineOfSight, reachable, readUvtt } from '@campaign-forge/core';
import { useServer } from './helpers.js';

const { table, signUp } = useServer();

describe('sheets shown to chosen players', () => {
  it('reach only the players named, without the secrets, and leave when they are un-named', async () => {
    const { gm, player, base, campaign } = await table();
    const other = await signUp('other');
    await other.call('POST', `/api/campaigns/join`, { code: campaign.inviteCode });
    const events = async (who: typeof gm, after: number) => ((await who.call('GET', `${base}/events?after=${after}&limit=500`)).body as any[]).filter((e) => e.type.startsWith('entity.'));
    const names = async (who: typeof gm) => (await who.call('GET', base)).body.entities.map((e: any) => e.name);
    let seq = (await gm.call('GET', base)).body.lastSeq;

    const made = await gm.call('POST', `${base}/entities`, { name: 'Letter', kind: 'note', body: 'Meet me at midnight.', gmData: { truth: 'forged' }, sharedWith: [player.id] });
    expect(made.body.sharedWith).toEqual([player.id]);
    const id = made.body.id;
    expect(await names(player)).toEqual(['Letter']);
    expect(await names(other)).toEqual([]);
    expect((await other.call('GET', `${base}/entities/${id}`)).status).toBe(404);
    const mine = (await player.call('GET', `${base}/entities/${id}`)).body;
    expect([mine.body, mine.gmData, mine.sharedWith]).toEqual(['Meet me at midnight.', undefined, []]);
    expect((await events(player, seq)).map((e) => [e.type, e.payload.entity.name, e.payload.entity.gmData])).toEqual([['entity.created', 'Letter', undefined]]);
    expect(await events(other, seq)).toEqual([]);
    // Reading is not editing, and only a game master chooses who sees it.
    expect((await player.call('PATCH', `${base}/entities/${id}`, { body: 'x' })).status).toBe(403);
    expect((await gm.call('PATCH', `${base}/entities/${id}`, { sharedWith: ['nobody'] })).status).toBe(400);

    // Shown to the other player instead: one gains it, one loses it.
    seq = (await gm.call('GET', base)).body.lastSeq;
    await gm.call('PATCH', `${base}/entities/${id}`, { sharedWith: ['other'] });
    expect(await names(player)).toEqual([]);
    expect(await names(other)).toEqual(['Letter']);
    expect((await events(player, seq)).map((e) => [e.type, e.payload])).toEqual([['entity.unshared', { id, removed: true }]]);
    expect((await events(other, seq)).map((e) => [e.type, e.payload.entity?.name])).toEqual([['entity.updated', 'Letter']]);

    // Opened to everyone, then hidden again: the one it is still shown to keeps it.
    await gm.call('PATCH', `${base}/entities/${id}`, { visibility: 'party' });
    expect(await names(player)).toEqual(['Letter']);
    seq = (await gm.call('GET', base)).body.lastSeq;
    await gm.call('PATCH', `${base}/entities/${id}`, { visibility: 'gm' });
    expect((await events(player, seq)).map((e) => e.payload)).toEqual([{ id, removed: true }]);
    expect((await events(other, seq)).map((e) => [e.type, !!e.payload.removed, e.payload.entity?.name])).toEqual([['entity.updated', true, undefined], ['entity.shared', false, 'Letter']]);
    // An export does not carry the list, which names people on this server.
    expect(JSON.stringify((await gm.call('GET', `${base}/export`)).body)).not.toContain('sharedWith');
    seq = (await gm.call('GET', base)).body.lastSeq;
    await gm.call('DELETE', `${base}/entities/${id}`);
    expect([(await events(player, seq)).length, (await events(other, seq)).map((e) => e.type)]).toEqual([0, ['entity.deleted']]);
  });
});

describe('thin walls', () => {
  const map = { gridType: 'square' as const, cols: 6, rows: 6, walls: [], edges: ['2,0,w', '2,1,w', '2,2,w', '0,3,n', '1,3,n'] };

  it('block sight and walking across an edge, and corners only when both ways round are shut', () => {
    const edges = new Set(map.edges);
    expect([edgeBlocks(edges, { x: 1, y: 0 }, { x: 2, y: 0 }), edgeBlocks(edges, { x: 2, y: 0 }, { x: 3, y: 0 }), edgeBlocks(edges, { x: 1, y: 2 }, { x: 1, y: 3 })]).toEqual([true, false, true]);
    expect([edgeBlocks(edges, { x: 1, y: 2 }, { x: 2, y: 3 }), edgeBlocks(edges, { x: 1, y: 3 }, { x: 2, y: 4 })]).toEqual([true, false]);
    expect([lineOfSight(map, { x: 0, y: 1 }, { x: 4, y: 1 }), lineOfSight(map, { x: 2, y: 1 }, { x: 5, y: 1 }), lineOfSight(map, { x: 0, y: 0 }, { x: 0, y: 5 }), lineOfSight(map, { x: 0, y: 4 }, { x: 5, y: 4 })]).toEqual([false, true, false, true]);
    // The room in the corner is sealed: three cells wide, three tall.
    expect(reachable(map, { x: 0, y: 0 }, new Set()).size).toBe(6);
    expect(reachable({ ...map, edges: map.edges.slice(1) }, { x: 0, y: 0 }, new Set()).size).toBe(36);
    expect(reachable(map, { x: 5, y: 5 }, new Set(['4,4'])).size).toBe(29);
  });

  it('are kept on a map, stop players and sight, and stay unknown under fog', async () => {
    const { gm, player, base, map: made } = await table();
    const url = `${base}/maps/${made.id}`;
    expect((await player.call('POST', `${url}/edges`, { edges: ['3,0,w'] })).status).toBe(403);
    const wall = Array.from({ length: 10 }, (_, y) => `3,${y},w`);
    expect((await gm.call('POST', `${url}/edges`, { edges: [...wall, 'nonsense', '99,0,w'] })).body.edges).toEqual(wall);
    const hero = (await player.call('POST', `${base}/entities`, { name: 'Vex', kind: 'character' })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: made.id, label: 'Vex', x: 1, y: 1, entityId: hero.id })).body;
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 2, y: 5 })).status).toBe(200);
    const stopped = await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 5 });
    expect([stopped.status, stopped.body.error]).toEqual([400, 'A wall is in the way']);
    expect((await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 5 })).status).toBe(200);
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 2, y: 5 });
    // A gap is a doorway.
    await gm.call('POST', `${url}/edges`, { edges: ['3,5,w'], on: false });
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 6, y: 0 })).status).toBe(200);
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 1, y: 1 });

    // With sight on, the party sees through the doorway but not through the wall.
    const seen = (await gm.call('PATCH', url, { vision: true })).body;
    expect([seen.visible.includes('2,1'), seen.visible.includes('3,1'), seen.visible.includes('4,9')]).toEqual([true, false, true]);
    const theirs = (await player.call('GET', url)).body;
    expect(theirs.edges).toContain('3,1,w');
    await gm.call('PATCH', url, { vision: false, fogEnabled: true });
    await gm.call('POST', `${url}/cells`, { layer: 'revealed', cells: seen.revealed, on: false });
    expect((await player.call('GET', url)).body.edges).toEqual([]);
    // Scripts can raise and lower them, and an export carries them.
    const script = await gm.call('POST', `${base}/scripts`, { name: 'Gate', source: `command('gate', () => { const m = maps.active(); maps.addThinWalls(m.id, ['3,5,w']); maps.removeThinWalls(m.id, ['3,0,w']); });` });
    expect(script.body.error ?? null).toBeNull();
    await gm.call('POST', `${base}/chat`, { text: '!gate' });
    const now = (await gm.call('GET', url)).body.edges;
    expect([now.includes('3,5,w'), now.includes('3,0,w'), now.length]).toEqual([true, false, 9]);
    expect((await gm.call('GET', `${base}/export`)).body.maps[0].edges.length).toBe(9);
  });

  it('come out of a map file where a wall has floor on both sides', () => {
    const line = (...p: number[][]) => p.map(([x, y]) => ({ x, y }));
    const file = { resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 6, y: 4 }, pixels_per_grid: 50 },
      line_of_sight: [line([0, 0], [6, 0], [6, 4], [0, 4], [0, 0]), line([3, 0], [3, 3])], lights: [{ position: { x: 1.5, y: 1.5 } }, { position: { x: 4.5, y: 1.5 } }] };
    const read = readUvtt(file);
    expect(read.edges.sort()).toEqual(['3,0,w', '3,1,w', '3,2,w']);
    expect(read.thin).toBe(3);
  });
});
