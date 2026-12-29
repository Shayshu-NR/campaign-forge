import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table } = useServer({ packsDir: resolve(__dirname, '../../../packs') });
const sheet = async (who: { call: Function }, base: string, id: string) => (await who.call('GET', `${base}/entities/${id}`)).body;

describe('rules packs', () => {
  it('copies a pack\'s classes into a campaign and builds a character from them', async () => {
    const { gm, player, base } = await table();
    const pack = (await gm.call('GET', '/api/packs')).body.find((p: any) => p.slug === 'dnd5e-srd-2024');
    expect((await player.call('POST', `${base}/compendium/packs/${pack.id}/paths`)).status).toBe(403);
    const first = (await gm.call('POST', `${base}/compendium/packs/${pack.id}/paths`)).body;
    expect(first.added).toEqual(expect.arrayContaining(['Fighter', 'Champion', 'Elf', 'Soldier']));
    expect((await gm.call('POST', `${base}/compendium/packs/${pack.id}/paths`)).body.added).toEqual([]);

    const made = await player.call('POST', `${base}/characters`, { name: 'Brakka', data: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 }, paths: [
      { path: 'Orc' },
      { path: 'Soldier', picks: { 'Soldier@1/Ability scores': ['Strength', 'Strength', 'Constitution'], 'Soldier@1/Proficiencies': ['Dice'] } },
      { path: 'Fighter', picks: { 'Fighter@1/Skills': ['Athletics', 'Perception'] } },
    ] });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const d = made.body.entity.data;
    // Strength 15 + 2, Constitution 14 + 1 = 15, so +2: a d10 fighter starts with 12 hit points.
    expect(d).toMatchObject({ level: 1, str: 17, con: 15, hp_max: 12, hp: 12, class: 'Fighter', species: 'Orc', background: 'Soldier' });
    expect(d.skills).toMatch(/Athletics/);
    expect(d.resources.find((r: any) => r.name === 'Second Wind')).toMatchObject({ max: 2 });
    expect(d.features.map((f: any) => f.name)).toEqual(expect.arrayContaining(['Second Wind', 'Relentless Endurance']));

    // Level 3 offers the subclass, and taking it brings the subclass's own features along.
    await gm.call('POST', `${base}/milestone`, { level: 3 });
    await player.call('POST', `${base}/entities/${made.body.entity.id}/level`, { path: 'Fighter' });
    const open = await player.call('POST', `${base}/entities/${made.body.entity.id}/level`, { path: 'Fighter' });
    expect(open.status).toBe(400);
    const three = await player.call('POST', `${base}/entities/${made.body.entity.id}/level`, { path: 'Fighter', picks: { 'Fighter@3/Subclass': ['Champion'] } });
    expect(three.status, JSON.stringify(three.body)).toBe(200);
    const after = (await sheet(player, base, made.body.entity.id)).data;
    expect(after).toMatchObject({ level: 3, hp_max: 12 + 8 + 8, subclass: 'Champion' });
    expect(after.features.map((f: any) => f.name)).toContain('Improved Critical');
    expect(after.resources.find((r: any) => r.name === 'Action Surge')).toBeUndefined(); // the 2024 data lists no count for it
  });

  it('ship level tables that parse, for both editions', async () => {
    const { readFileSync } = await import('node:fs');
    const { parsePath } = await import('@campaign-forge/core');
    for (const file of ['dnd5e-srd.json', 'dnd5e-srd-2024.json']) {
      const pack = JSON.parse(readFileSync(new URL(`../../../packs/${file}`, import.meta.url), 'utf8'));
      const paths = pack.entries.filter((e: any) => e.data.path);
      expect(paths.filter((e: any) => e.kind === 'class')).toHaveLength(12);
      for (const e of paths) {
        expect(() => parsePath(e.data.path), e.name).not.toThrow();
        expect(JSON.stringify(e.data).length, e.name).toBeLessThan(90_000);
      }
    }
  });
});
