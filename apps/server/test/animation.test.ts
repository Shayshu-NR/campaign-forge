import { describe, expect, it } from 'vitest';
import { ANIMATION_PRESETS } from '@campaign-forge/core';
import { useServer, type Client } from './helpers.js';

const { table } = useServer();
const fireball = ANIMATION_PRESETS.find((p) => p.name === 'Fireball')!;
const events = async (who: Client, base: string, type: string) => (await who.call('GET', `${base}/events`)).body.filter((e: any) => e.type === type);

/** A table with a wizard on the map who can throw a fireball. */
async function scene() {
  const t = await table();
  const { gm, player, base, map } = t;
  const animation = (await gm.call('POST', `${base}/animations`, fireball)).body;
  const nyx = (await gm.call('POST', `${base}/entities`, {
    name: 'Nyx', kind: 'character', visibility: 'party', ownerId: player.id,
    data: { level: 5, abilities: [{ name: 'Fireball', target: 'cell', animation: 'Fireball', roll: '8d6' }, { name: 'Second wind', roll: '1d10+@level' }, { name: 'Shout' }] },
  })).body;
  const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', x: 2, y: 3, entityId: nyx.id })).body;
  return { ...t, animation, nyx, token };
}

describe('animations', () => {
  it('are made, changed and deleted by game masters, and everyone gets the library', async () => {
    const { gm, player, base } = await table();
    const made = await gm.call('POST', `${base}/animations`, { name: 'Fireball', steps: [{ type: 'projectile', trail: true }, { type: 'burst', size: 3 }] });
    expect(made.status).toBe(200);
    expect(made.body.steps).toHaveLength(2);
    expect(made.body.steps[0]).toMatchObject({ type: 'projectile', size: 0.5, duration: 0.6, trail: true });
    expect((await gm.call('POST', `${base}/animations`, { name: 'fireball', steps: [{ type: 'glow' }] })).body.error).toMatch(/already an animation/);
    expect((await gm.call('POST', `${base}/animations`, { name: 'Bad', steps: [{ type: 'explosion' }] })).body.error).toMatch(/Step 1/);
    expect((await gm.call('POST', `${base}/animations`, { name: 'Empty', steps: [] })).status).toBe(400);
    expect((await player.call('POST', `${base}/animations`, { name: 'Mine', steps: [{ type: 'glow' }] })).status).toBe(403);

    const renamed = await gm.call('PATCH', `${base}/animations/${made.body.id}`, { name: 'Big fireball', sound: 'Boom' });
    expect(renamed.body).toMatchObject({ name: 'Big fireball', sound: 'Boom' });
    expect(renamed.body.steps).toEqual(made.body.steps);
    expect((await player.call('GET', base)).body.animations.map((a: any) => a.name)).toEqual(['Big fireball']);

    expect((await gm.call('DELETE', `${base}/animations/${made.body.id}`)).status).toBe(200);
    expect((await player.call('GET', base)).body.animations).toEqual([]);
  });

  it('play between tokens and cells, measured to the middle of each', async () => {
    const { gm, player, base, map, token } = await scene();
    const played = await player.call('POST', `${base}/animations/play`, { animation: 'fireball', from: token.id, to: { x: 7, y: 3 } });
    expect(played.status).toBe(200);
    expect(played.body).toMatchObject({ mapId: map.id, from: { px: 2.5, py: 3.5 }, to: { px: 7.5, py: 3.5 } });
    // With one end only, it all happens there.
    expect((await gm.call('POST', `${base}/animations/play`, { animation: 'Fireball', to: { x: 1, y: 1 } })).body).toMatchObject({ from: { px: 1.5, py: 1.5 }, to: { px: 1.5, py: 1.5 } });
    const seen = await events(player, base, 'animation.played');
    expect(seen).toHaveLength(2);
    expect(seen[0].payload.animation.steps).toEqual(fireball.steps);

    expect((await gm.call('POST', `${base}/animations/play`, { animation: 'Fireball' })).body.error).toMatch(/where the animation goes/);
    expect((await gm.call('POST', `${base}/animations/play`, { animation: 'Nope', to: { x: 1, y: 1 } })).status).toBe(404);
    expect((await gm.call('POST', `${base}/animations/play`, { animation: 'Fireball', to: { x: 900, y: 1 } })).status).toBe(400);
    expect((await gm.call('POST', `${base}/animations/play`, { animation: 'Fireball', to: { x: 1, y: 1 }, delay: 0.5 })).body.delay).toBe(0.5);
    expect((await gm.call('POST', `${base}/animations/play`, { animation: 'Fireball', to: { x: 1, y: 1 }, delay: 60 })).status).toBe(400);
  });

  it('travel with an exported campaign', async () => {
    const { gm, base } = await scene();
    const file = (await gm.call('GET', `${base}/export`)).body;
    expect(file.animations).toEqual([{ name: 'Fireball', steps: fireball.steps, sound: '' }]);
    const copy = (await gm.call('POST', '/api/campaigns/import', file)).body;
    expect((await gm.call('GET', `/api/campaigns/${copy.id}`)).body.animations.map((a: any) => a.name)).toEqual(['Fireball']);
  });
});

describe('abilities', () => {
  it('roll, tell the table, and play their animation from the token to the target', async () => {
    const { gm, player, base, nyx, token, map } = await scene();
    const used = await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'fireball', target: { x: 8, y: 3 } });
    expect(used.status).toBe(200);
    expect(used.body).toMatchObject({ entity: { id: nyx.id, name: 'Nyx' }, ability: { name: 'Fireball' }, mapId: map.id, tokenId: token.id, from: { x: 2, y: 3 }, target: { x: 8, y: 3 } });
    expect(used.body.roll.total).toBeGreaterThanOrEqual(8);
    const [shot] = await events(gm, base, 'animation.played');
    expect(shot.payload).toMatchObject({ from: { px: 2.5, py: 3.5 }, to: { px: 8.5, py: 3.5 } });
    expect((await events(gm, base, 'dice.rolled')).at(-1).payload.label).toBe('Nyx: Fireball');

    // Sheet numbers work in an ability's dice, and one with no dice is announced in the log instead.
    const wind = (await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Second wind' })).body;
    expect(wind.roll.total).toBeGreaterThanOrEqual(6);
    expect(wind.target).toBeNull();
    await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Shout' });
    expect((await events(gm, base, 'chat.message')).at(-1).payload.text).toBe('Nyx uses Shout.');
    expect(await events(gm, base, 'ability.used')).toHaveLength(3);
    expect(await events(gm, base, 'animation.played')).toHaveLength(1);
  });

  it('need a target when they are aimed, an owner, and a real name', async () => {
    const { gm, player, base, nyx } = await scene();
    expect((await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Fireball' })).body.error).toMatch(/Choose where Fireball goes/);
    expect((await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Fireball', target: { x: 99, y: 0 } })).status).toBe(400);
    expect((await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Meteor swarm', target: { x: 1, y: 1 } })).status).toBe(404);
    const other = (await gm.call('POST', `${base}/entities`, { name: 'Brakk', kind: 'character', visibility: 'party', data: { abilities: [{ name: 'Rage' }] } })).body;
    expect((await player.call('POST', `${base}/entities/${other.id}/use`, { ability: 'Rage' })).status).toBe(403);
    expect((await gm.call('POST', `${base}/entities/${other.id}/use`, { ability: 'Rage' })).status).toBe(200);
  });

  it('do not name a sheet the players cannot see', async () => {
    const { gm, player, base, map } = await scene();
    const lich = (await gm.call('POST', `${base}/entities`, { name: 'Vexmor the Lich', kind: 'monster', visibility: 'gm', data: { abilities: [{ name: 'Finger of death', target: 'cell' }] } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Hooded figure', x: 9, y: 9, entityId: lich.id });
    await gm.call('POST', `${base}/entities/${lich.id}/use`, { ability: 'Finger of death', target: { x: 2, y: 3 } });
    const [seen] = await events(player, base, 'ability.used');
    expect(seen.payload.entity).toBeNull();
    expect(JSON.stringify(await (await player.call('GET', `${base}/events`)).body)).not.toContain('Vexmor');
    expect((await events(gm, base, 'ability.used'))[0].payload.entity.name).toBe('Vexmor the Lich');
  });

  it('fire the scripts registered to that character, and only those', async () => {
    const { gm, player, base, nyx, token, map } = await scene();
    // Take the built-in animation off the ability so the script is the only thing drawing.
    await gm.call('PATCH', `${base}/entities/${nyx.id}`, { data: { abilities: [{ name: 'Fireball', target: 'cell' }] } });
    const brakk = (await gm.call('POST', `${base}/entities`, { name: 'Brakk', kind: 'character', visibility: 'party', data: { abilities: [{ name: 'Fireball', target: 'cell' }] } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Brakk', x: 0, y: 0, entityId: brakk.id });
    const script = await gm.call('POST', `${base}/scripts`, {
      name: 'Nyx: fireball', source: `
        ability('Fireball', (e) => {
          const { tokenId, target, entity } = e.payload;
          animations.play('Fireball', { from: tokenId, to: target });
          if (animations.length('Fireball') !== 1.25) throw new Error('wrong length ' + animations.length('Fireball'));
          chat.send(entity.name + ' hurls fire at ' + target.x + ',' + target.y);
        }, { entity: 'Nyx' });
        command('burn', (args) => entities.use(entities.find('Nyx').id, 'Fireball', { target: { x: Number(args[0]), y: Number(args[1]) } }));
      `,
    });
    expect(script.status).toBe(200);
    expect(script.body.subscriptions).toEqual(['ability.used']);

    await gm.call('POST', `${base}/entities/${brakk.id}/use`, { ability: 'Fireball', target: { x: 5, y: 5 } });
    expect(await events(gm, base, 'animation.played')).toHaveLength(0);

    await player.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Fireball', target: { x: 6, y: 3 } });
    const shots = await events(player, base, 'animation.played');
    expect(shots).toHaveLength(1);
    expect(shots[0].payload).toMatchObject({ from: { px: token.x + 0.5, py: token.y + 0.5 }, to: { px: 6.5, py: 3.5 } });
    expect((await events(player, base, 'chat.message')).at(-1).payload.text).toBe('Nyx hurls fire at 6,3');

    // A script can use an ability too, which fires the same listeners.
    await gm.call('POST', `${base}/chat`, { text: '!burn 1 1' });
    expect((await events(player, base, 'animation.played')).at(-1).payload.to).toEqual({ px: 1.5, py: 1.5 });
  });

  it('play the sound an animation names over the music', async () => {
    const { gm, base, nyx, animation } = await scene();
    await gm.call('PATCH', `${base}/animations/${animation.id}`, { sound: 'Whoosh' });
    // No such track yet: the animation still plays, silently.
    expect((await gm.call('POST', `${base}/entities/${nyx.id}/use`, { ability: 'Fireball', target: { x: 4, y: 4 } })).status).toBe(200);
    expect(await events(gm, base, 'audio.effect')).toHaveLength(0);
  });
});
