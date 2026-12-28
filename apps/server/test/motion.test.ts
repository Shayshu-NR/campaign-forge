import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table } = useServer();

describe('token movement settings', () => {
  it('default to a slide, and can be set by game masters and by the owner of the sheet', async () => {
    const { gm, player, base, map } = await table();
    const nyx = (await gm.call('POST', `${base}/entities`, { name: 'Nyx', kind: 'character', visibility: 'party', ownerId: player.id })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', x: 1, y: 1, entityId: nyx.id })).body;
    const ogre = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Ogre', x: 5, y: 5, motion: { style: 'hop', speed: 3 } })).body;
    expect(token.motion).toEqual({ style: 'slide', speed: 6, sprites: {} });
    expect(ogre.motion).toEqual({ style: 'hop', speed: 3, sprites: {} });

    const walk = { style: 'slide', speed: 4, sprites: { right: { url: '/api/assets/walk', frames: 4, fps: 10 }, idle: { url: '/api/assets/stand' } } };
    const set = await player.call('PATCH', `${base}/tokens/${token.id}`, { motion: walk });
    expect(set.status).toBe(200);
    expect(set.body.motion).toEqual({ ...walk, sprites: { right: walk.sprites.right, idle: { url: '/api/assets/stand', frames: 1, fps: 8 } } });
    // Everyone is told, so every browser draws the same walk.
    const seen = (await gm.call('GET', `${base}/events`)).body.at(-1);
    expect(seen).toMatchObject({ type: 'token.updated', payload: { token: { motion: { speed: 4 } } } });
    // Moving is still just a move.
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 2, y: 1 })).body.motion.speed).toBe(4);
    expect((await gm.call('GET', `${base}/events`)).body.at(-1)).toMatchObject({ type: 'token.moved', payload: { from: { x: 1, y: 1 } } });

    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { motion: { style: 'fly' } })).body.error).toMatch(/motion.style/);
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { motion: { sprites: { down: { url: 'javascript:alert(1)' } } } })).status).toBe(400);
    // Players cannot restyle tokens that are not theirs, or change anything else about their own.
    expect((await player.call('PATCH', `${base}/tokens/${ogre.id}`, { motion: walk })).status).toBe(403);
    expect((await player.call('PATCH', `${base}/tokens/${token.id}`, { motion: walk, size: 3 })).status).toBe(403);
    // Clearing it goes back to the default.
    expect((await gm.call('PATCH', `${base}/tokens/${token.id}`, { motion: null })).body.motion).toEqual({ style: 'slide', speed: 6, sprites: {} });
  });

  it('travel with an export', async () => {
    const { gm, base, map } = await table();
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Wisp', x: 0, y: 0, motion: { style: 'blink' } });
    const copy = (await gm.call('POST', '/api/campaigns/import', (await gm.call('GET', `${base}/export`)).body)).body;
    expect((await gm.call('GET', `/api/campaigns/${copy.id}`)).body.tokens[0].motion.style).toBe('blink');
  });
});
