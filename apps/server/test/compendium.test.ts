import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testDatabase } from './database.js';

const packsDir = resolve(__dirname, '../../../packs');
const assetsDir = mkdtempSync(join(tmpdir(), 'cf-assets-'));
afterAll(() => rmSync(assetsDir, { recursive: true, force: true }));

let app: FastifyInstance;
let cleanup = async () => {};
beforeEach(async () => {
  const db = await testDatabase();
  cleanup = db.cleanup;
  ({ app } = await buildApp({ database: db.url, assetsDir, packsDir }));
});
afterEach(async () => {
  await app.close();
  await cleanup();
});

async function signUp(username: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'correct horse' } });
  const { token, user } = res.json();
  const call = async (method: string, url: string, body?: unknown) => {
    const r = await app.inject({ method: method as any, url, payload: body as any, headers: { authorization: `Bearer ${token}` } });
    return { status: r.statusCode, body: r.json() };
  };
  return { token, id: user.id as string, call };
}

async function table() {
  const gm = await signUp('gamemaster'); // the first account is the server admin
  const player = await signUp('player');
  const campaign = (await gm.call('POST', '/api/campaigns', { name: 'Lost Mine' })).body;
  const base = `/api/campaigns/${campaign.id}`;
  await player.call('POST', '/api/campaigns/join', { code: campaign.inviteCode });
  return { gm, player, base };
}

describe('sheet templates', () => {
  const fields = [
    { key: 'level', label: 'Level', type: 'number', default: 1 },
    { key: 'str', label: 'Strength', type: 'number', default: 10 },
    { key: 'str_mod', label: 'Strength modifier', type: 'formula', formula: 'floor((@str - 10) / 2)' },
    { key: 'prof', label: 'Proficiency', type: 'formula', formula: 'floor((@level - 1) / 4) + 2' },
    { key: 'attack', label: 'Attack bonus', type: 'formula', formula: '@str_mod + @prof' },
    { key: 'hit', label: 'Attack roll', type: 'dice', formula: '1d20 + @attack' },
    { key: 'class', label: 'Class', type: 'select', options: ['Fighter', 'Wizard'] },
  ];

  it('fills in defaults and keeps formulas up to date', async () => {
    const { gm, player, base } = await table();
    expect((await player.call('POST', `${base}/templates`, { kind: 'character', fields })).status).toBe(403);
    const template = (await gm.call('POST', `${base}/templates`, { kind: 'Character', name: 'Hero', fields })).body;
    expect(template.kind).toBe('character');
    expect((await gm.call('POST', `${base}/templates`, { kind: 'character', fields })).status).toBe(409);

    const hero = (await player.call('POST', `${base}/entities`, { name: 'Nyx', kind: 'character', data: { str: 16 } })).body;
    expect(hero.data).toEqual({ str: 16, level: 1, str_mod: 3, prof: 2, attack: 5 });
    // A player cannot overwrite a derived value: it is recalculated on every save.
    const patched = (await player.call('PATCH', `${base}/entities/${hero.id}`, { data: { level: 9, attack: 99 } })).body;
    expect(patched.data).toMatchObject({ level: 9, prof: 4, attack: 7 });
    // Dice fields roll with the derived numbers.
    const roll = (await player.call('POST', `${base}/roll`, { expr: '1d20 + @attack', entityId: hero.id })).body;
    expect(roll.total).toBeGreaterThanOrEqual(8);

    // Changing a formula updates existing sheets, and everyone hears about it.
    const next = fields.map((f) => (f.key === 'attack' ? { ...f, formula: '@str_mod + @prof + 1' } : f));
    expect((await gm.call('PUT', `${base}/templates/${template.id}`, { fields: next })).status).toBe(200);
    expect((await player.call('GET', `${base}/entities/${hero.id}`)).body.data.attack).toBe(8);
    const events = (await player.call('GET', `${base}/events`)).body.map((e: any) => e.type);
    expect(events.slice(-2)).toEqual(['template.saved', 'entity.updated']);
    expect((await player.call('GET', base)).body.templates).toHaveLength(1);

    // A formula that cannot be worked out is left off the sheet rather than failing the save.
    const blank = (await gm.call('PATCH', `${base}/entities/${hero.id}`, { data: { str: 'strong' } })).body;
    expect(blank.data.str_mod).toBeUndefined();
    expect(blank.data.prof).toBe(4);
  });

  it('refuses broken templates', async () => {
    const { gm, base } = await table();
    const bad = async (f: object[]) => (await gm.call('POST', `${base}/templates`, { kind: 'x', fields: f })).body.error;
    expect(await bad([{ key: 'a b', label: 'A', type: 'number' }])).toMatch(/letters, digits/);
    expect(await bad([{ key: 'a', label: 'A', type: 'formula', formula: '@missing + 1' }])).toMatch(/Formula of "a"/);
    expect(await bad([{ key: 'a', label: 'A', type: 'formula', formula: '1d6' }])).toMatch(/cannot roll dice/);
    expect(await bad([{ key: 'a', label: 'A', type: 'number' }, { key: 'a', label: 'B', type: 'text' }])).toMatch(/share the key/);
    expect(await bad([{ key: 'a', label: 'A', type: 'select' }])).toMatch(/options/);
    expect(await bad([{ key: 'a', label: 'A', type: 'number', default: 'ten' }])).toMatch(/default/);
  });

  it('travels with exports', async () => {
    const { gm, base } = await table();
    await gm.call('POST', `${base}/templates`, { kind: 'character', fields });
    await gm.call('POST', `${base}/entities`, { name: 'Nyx', kind: 'character', data: { str: 14 } });
    const file = (await gm.call('GET', `${base}/export`)).body;
    const copy = (await gm.call('POST', '/api/campaigns/import', file)).body;
    const snap = (await gm.call('GET', `/api/campaigns/${copy.id}`)).body;
    expect(snap.templates[0].fields).toHaveLength(fields.length);
    expect(snap.entities[0].data.str_mod).toBe(2);
  });
});

describe('compendium', () => {
  it('ships the 5e SRD and finds entries by name', async () => {
    const { player } = await table();
    const packs = (await player.call('GET', '/api/packs')).body;
    expect(packs.map((p: any) => p.slug)).toEqual(['dnd5e-srd', 'dnd5e-srd-2024']);
    expect(packs[0]).toMatchObject({ slug: 'dnd5e-srd', license: 'CC-BY-4.0' });
    expect(packs[1].attribution).toMatch(/System Reference Document 5.2.1/);
    expect(packs[0].attribution).toMatch(/System Reference Document 5.1/);
    expect(packs[0].kinds.find((k: any) => k.kind === 'monster').count).toBe(334);
    expect(packs[0].kinds.find((k: any) => k.kind === 'spell').count).toBe(319);

    const hits = (await player.call('GET', '/api/packs/entries?q=gobl&pack=dnd5e-srd')).body;
    expect(hits.map((h: any) => `${h.kind}:${h.name}`)).toEqual(['language:Goblin', 'monster:Goblin', 'monster:Hobgoblin']);
    const monsters = (await player.call('GET', '/api/packs/entries?q=dragon&kind=monster&limit=500&pack=dnd5e-srd')).body;
    expect(monsters.length).toBeGreaterThan(40);
    expect(monsters[0].name).toMatch(/^Dragon/); // names that start with the query come first
    expect((await player.call('GET', '/api/packs/entries?q=%25')).body).toEqual([]); // % is not a wildcard
    expect((await app.inject({ url: '/api/packs' })).statusCode).toBe(401);

    const goblin = (await player.call('GET', `/api/packs/entries/${hits[1].id}`)).body;
    expect(goblin.data).toMatchObject({ ac: 15, hp: 7, dex: 14, cr: 0.25 });
    expect(goblin.data.attacks[0]).toEqual({ name: 'Scimitar', bonus: 4, damage: '1d6+2', type: 'slashing' });
  });

  it('copies an entry into a campaign with its template', async () => {
    const { gm, player, base } = await table();
    const [goblin] = (await gm.call('GET', '/api/packs/entries?q=goblin&kind=monster')).body;
    const sheet = (await gm.call('POST', `${base}/compendium/${goblin.id}`, { name: 'Goblin boss' })).body;
    expect(sheet).toMatchObject({ kind: 'monster', name: 'Goblin boss', visibility: 'gm' });
    expect(sheet.data).toMatchObject({ hp: 7, dex_mod: 2, str_mod: -1 }); // modifiers come from the pack's template
    const templates = (await gm.call('GET', `${base}/templates`)).body;
    expect(templates.map((t: any) => t.kind)).toEqual(['monster']);
    // Players can add entries too; the sheet is theirs.
    const [fireball] = (await player.call('GET', '/api/packs/entries?q=fireball')).body;
    const spell = (await player.call('POST', `${base}/compendium/${fireball.id}`)).body;
    expect(spell).toMatchObject({ kind: 'spell', ownerId: player.id, visibility: 'party' });
    expect(spell.data.level).toBe(3);
    expect((await gm.call('GET', `${base}/templates`)).body).toHaveLength(1); // players do not install templates
  });

  it('lets scripts spawn monsters from the compendium', async () => {
    const { gm, base } = await table();
    const script = (await gm.call('POST', `${base}/scripts`, {
      name: 'spawn', source: `command('spawn', (args) => {
        const entry = compendium.find(args.join(' '), 'monster');
        if (!entry) return chat.send('No such monster');
        const sheet = compendium.add(entry.id, { name: entry.name + ' 1' });
        chat.send(sheet.name + ' has ' + sheet.data.hp + ' hit points and attacks with ' + entry.data.attacks[0].name);
      })`,
    })).body;
    expect(script.error).toBeNull();
    await gm.call('POST', `${base}/chat`, { text: '!spawn dire wolf' });
    const log = (await gm.call('GET', base)).body.log;
    expect(log.at(-1).payload.text).toBe('Dire Wolf 1 has 37 hit points and attacks with Bite');
  });

  it('lets only server admins install and remove packs', async () => {
    const { gm, player } = await table();
    const pack = {
      format: 'campaign-forge-pack/v1', slug: 'homebrew', version: '1', name: 'Homebrew',
      entries: [{ kind: 'Monster', name: 'Gloom Toad', summary: 'Small beast', data: { hp: 9 } }],
    };
    expect((await player.call('POST', '/api/packs', pack)).status).toBe(403);
    expect((await gm.call('POST', '/api/packs', { ...pack, format: 'nope' })).status).toBe(400);
    const installed = (await gm.call('POST', '/api/packs', pack)).body;
    expect(installed.entryCount).toBe(1);
    // Installing the same slug again replaces the pack instead of doubling it.
    await gm.call('POST', '/api/packs', { ...pack, version: '2' });
    const packs = (await gm.call('GET', '/api/packs')).body;
    expect(packs.map((x: any) => `${x.slug} ${x.version}`)).toEqual(['dnd5e-srd 5.1-2', 'dnd5e-srd-2024 5.2.1-1', 'homebrew 2']);
    expect((await gm.call('GET', '/api/packs/entries?q=gloom')).body).toHaveLength(1);
    const home = packs.find((x: any) => x.slug === 'homebrew');
    expect((await player.call('DELETE', `/api/packs/${home.id}`)).status).toBe(403);
    expect((await gm.call('DELETE', `/api/packs/${home.id}`)).status).toBe(200);
    expect((await gm.call('GET', '/api/packs/entries?q=gloom')).body).toEqual([]);
  });

  it('keeps every SRD entry small enough to become a sheet', () => {
    const pack = JSON.parse(readFileSync(join(packsDir, 'dnd5e-srd.json'), 'utf8'));
    const tooBig = pack.entries.filter((e: any) => JSON.stringify(e.data).length > 90_000).map((e: any) => e.name);
    expect(tooBig).toEqual([]);
    expect(pack.entries.length).toBe(1842);
  });
});
