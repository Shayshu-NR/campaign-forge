import { describe, expect, it } from 'vitest';
import { parseNotes, wikiLinks } from '@campaign-forge/core';
import { tutorialCampaign } from '../src/tutorial.js';
import { useServer } from './helpers.js';

const { signUp } = useServer();

describe('the tutorial campaign', () => {
  it('can be played from the first square to the last, and put back', async () => {
    const gm = await signUp('newcomer');
    const made = await gm.call('POST', '/api/campaigns/tutorial');
    expect(made.status).toBe(200);
    const base = `/api/campaigns/${made.body.id}`;
    const snap = async () => (await gm.call('GET', base)).body;
    let start = 0;
    const said = async () => ((await gm.call('GET', `${base}/events?after=${start}&limit=500`)).body as any[]).filter((e) => e.type === 'chat.message').map((e) => e.payload.text as string);
    const types = async () => ((await gm.call('GET', `${base}/events?after=${start}&limit=500`)).body as any[]).map((e) => e.type as string);

    let s = await snap();
    start = s.lastSeq;
    const map = s.maps[0];
    expect(s.campaign.activeMapId).toBe(map.id);
    expect(s.tracks.map((t: any) => t.name).sort()).toEqual(['Alarm', 'Chime', 'Hall ambience', 'Shrine song']);
    expect(s.tracks.find((t: any) => t.id === map.ambienceTrackId).name).toBe('Hall ambience');
    const scripts = (await gm.call('GET', `${base}/scripts`)).body as any[];
    expect(scripts).toHaveLength(3);
    for (const script of scripts) expect([script.name, script.enabled, script.error ?? null]).toEqual([script.name, true, null]);

    const token = (label: string) => s.tokens.find((t: any) => t.label === label);
    const pip = token('Pip');
    const sheet = (name: string) => s.entities.find((e: any) => e.name === name);
    expect(sheet('Pip').ownerId).toBe(gm.id);
    expect(sheet('Pip').data.attack).toBe(5);
    const walk = (x: number, y: number) => gm.call('PATCH', `${base}/tokens/${pip.id}`, { x, y });

    // 1. Start here.
    await walk(3, 3);
    expect((await said()).at(-1)).toMatch(/^Step 1\. Pip walked here/);
    // 2. The shrine changes the music and gives it back.
    await walk(9, 3);
    expect((await snap()).campaign.audio.trackId).toBe(s.tracks.find((t: any) => t.name === 'Shrine song').id);
    expect(await types()).toContain('animation.played');
    await walk(9, 6);
    expect((await snap()).campaign.audio.trackId).toBe(map.ambienceTrackId);
    // 3. The range: the ability rolls, and the script takes it off the dummy.
    await walk(3, 10);
    const dummy = token('Training dummy');
    const used = await gm.call('POST', `${base}/entities/${sheet('Pip').id}/use`, { ability: 'Fire bolt', target: { x: dummy.x, y: dummy.y } });
    expect(used.status).toBe(200);
    s = await snap();
    // Its straw padding, an item with a damage handler, takes 2 off.
    expect(used.body.hits[0]).toMatchObject({ original: used.body.roll.total, amount: used.body.roll.total - 2, type: 'fire' });
    expect(sheet('Training dummy').data.hp).toBe(30 - (used.body.roll.total - 2));
    await gm.call('POST', `${base}/entities/${sheet('Pip').id}/use`, { ability: 'Second wind' });
    s = await snap();
    expect(sheet('Pip').data.hp).toBeGreaterThan(18);
    // 4. The alarm plate starts a fight and brings the sentry over.
    await walk(14, 9);
    s = await snap();
    expect(s.combat.active).toBe(true);
    expect(s.combat.combatants.map((c: any) => c.name).sort()).toEqual(['Pip', 'Sentry']);
    expect([token('Sentry').x, token('Sentry').y]).toEqual([16, 9]);
    expect(await types()).toContain('audio.effect');
    // 5. Clicking the door swaps its tile for one that does not block the way.
    const tileAt = (cell: string) => s.tiles.find((t: any) => t.id === s.maps[0].tiles[cell])?.name;
    expect(tileAt('19,6')).toBe('Wooden door');
    const door = s.maps[0].areas.find((a: any) => a.name === '5. The locked door');
    expect((await gm.call('POST', `${base}/maps/${map.id}/areas/${door.id}/click`)).status).toBe(200);
    s = await snap();
    expect(tileAt('19,6')).toBe('Open door');
    // 6. The vault is under fog until someone walks in.
    expect(s.maps[0].revealed).not.toContain('23,4');
    await walk(20, 6);
    s = await snap();
    expect(s.maps[0].revealed).toContain('23,4');
    expect((await said()).at(-1)).toMatch(/^Step 6\./);

    // Back to the start.
    await gm.call('POST', `${base}/chat`, { text: '!reset' });
    s = await snap();
    expect([token('Pip').x, token('Pip').y, token('Sentry').x]).toEqual([2, 6, 17]);
    expect(s.combat.active).toBe(false);
    expect(s.maps[0].revealed).not.toContain('23,4');
    expect(sheet('Training dummy').data.hp).toBe(30);
    expect(s.tiles.find((t: any) => t.id === s.maps[0].tiles['19,6']).name).toBe('Wooden door');
    // The once-only actions are ready to happen again.
    await walk(20, 6);
    expect((await said()).at(-1)).toMatch(/^Step 6\./);
    for (const script of (await gm.call('GET', `${base}/scripts`)).body) expect([script.name, script.error ?? null]).toEqual([script.name, null]);
  });

  it('has guide pages whose links all lead somewhere', () => {
    const file = tutorialCampaign();
    const names = new Set(file.entities.map((e) => e.name.toLowerCase()));
    const guide = file.entities.filter((e) => e.kind === 'guide' || e.kind === 'note');
    expect(guide.length).toBeGreaterThan(8);
    for (const e of file.entities) {
      for (const link of wikiLinks(e.body)) expect([e.name, link.target, names.has(link.target.toLowerCase())]).toEqual([e.name, link.target, true]);
      expect(parseNotes(e.body).length).toBeGreaterThan(0);
    }
    // Every page can be reached from the first one.
    const start = wikiLinks(guide.find((e) => e.name === 'Start here')!.body).map((l) => l.target);
    for (const e of guide) if (e.name !== 'Start here') expect(start).toContain(e.name);
  });
});
