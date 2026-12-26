import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { buildApp } from '../src/app.js';
import { testDatabase } from './database.js';
import { compile, runScript, initSandbox } from '../src/sandbox.js';

let app: FastifyInstance;
let cleanup = async () => {};
beforeEach(async () => {
  const db = await testDatabase();
  cleanup = db.cleanup;
  ({ app } = await buildApp({ database: db.url }));
});
afterEach(async () => {
  await app.close();
  await cleanup();
});

type Client = { token: string; id: string; call: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any }> };

async function signUp(username: string): Promise<Client> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'correct horse' } });
  const { token, user } = res.json();
  return {
    token, id: user.id,
    call: async (method, url, body) => {
      const r = await app.inject({ method: method as any, url, payload: body as any, headers: { authorization: `Bearer ${token}` } });
      return { status: r.statusCode, body: r.json() };
    },
  };
}

/** A GM, a player who has joined, and a campaign with one map. */
async function table() {
  const gm = await signUp('gamemaster');
  const player = await signUp('player');
  const campaign = (await gm.call('POST', '/api/campaigns', { name: 'Lost Mine', system: 'D&D 5e' })).body;
  const base = `/api/campaigns/${campaign.id}`;
  expect((await player.call('POST', '/api/campaigns/join', { code: campaign.inviteCode })).status).toBe(200);
  const map = (await gm.call('POST', `${base}/maps`, { name: 'Cave', cols: 10, rows: 10 })).body;
  return { gm, player, base, map, campaign };
}

describe('accounts', () => {
  it('registers, signs in and rejects bad credentials', async () => {
    await signUp('ada');
    const ok = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ADA', password: 'correct horse' } });
    expect(ok.statusCode).toBe(200);
    const bad = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ada', password: 'wrong' } });
    expect(bad.statusCode).toBe(401);
    expect((await app.inject({ url: '/api/campaigns' })).statusCode).toBe(401);
  });

  it('issues API tokens that work as bearer tokens', async () => {
    const ada = await signUp('ada');
    const { token } = (await ada.call('POST', '/api/tokens', { label: 'ci' })).body;
    const res = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${token}` } });
    expect(res.json().user.username).toBe('ada');
  });
});

describe('account security', () => {
  const login = (username: string, password: string) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });

  it('locks out repeated wrong passwords', async () => {
    await signUp('ada');
    for (let i = 0; i < 5; i++) expect((await login('ada', 'nope')).statusCode).toBe(401);
    const blocked = await login('ada', 'correct horse');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toMatch(/Try again in/);
  });

  it('changes a password and signs out other browsers', async () => {
    const ada = await signUp('ada');
    const other = (await login('ada', 'correct horse')).json().token;
    expect((await ada.call('POST', '/api/auth/password', { current: 'wrong', next: 'new password 1' })).status).toBe(403);
    expect((await ada.call('POST', '/api/auth/password', { current: 'correct horse', next: 'short' })).status).toBe(400);
    expect((await ada.call('POST', '/api/auth/password', { current: 'correct horse', next: 'new password 1' })).status).toBe(200);
    expect((await ada.call('GET', '/api/me')).status).toBe(200);
    expect((await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${other}` } })).statusCode).toBe(401);
    expect((await login('ada', 'new password 1')).statusCode).toBe(200);
  });

  it('lets only admins issue one-time reset links', async () => {
    const admin = await signUp('first');
    const bob = await signUp('bob');
    expect((await admin.call('GET', '/api/me')).body.user.isAdmin).toBe(true);
    expect((await bob.call('GET', '/api/admin/users')).status).toBe(403);
    expect((await bob.call('POST', `/api/admin/users/${admin.id}/reset`)).status).toBe(403);
    expect((await admin.call('GET', '/api/admin/users')).body.map((u: any) => u.username)).toEqual(['first', 'bob']);
    const { token } = (await admin.call('POST', `/api/admin/users/${bob.id}/reset`)).body;
    const reset = (password: string, t = token) => app.inject({ method: 'POST', url: '/api/auth/reset', payload: { token: t, password } });
    expect((await reset('brand new pass', 'cfr_wrong')).statusCode).toBe(400);
    expect((await reset('brand new pass')).statusCode).toBe(200);
    expect((await reset('another pass 2')).statusCode).toBe(400); // single use
    expect((await login('bob', 'brand new pass')).statusCode).toBe(200);
    expect((await bob.call('GET', '/api/me')).status).toBe(401); // old session is gone
  });
});

describe('roles and secrets', () => {
  it('hides campaigns from non-members', async () => {
    const { base } = await table();
    const stranger = await signUp('stranger');
    expect((await stranger.call('GET', base)).status).toBe(404);
  });

  it('never sends GM-only entities or secret fields to players', async () => {
    const { gm, player, base } = await table();
    const secret = (await gm.call('POST', `${base}/entities`, { name: 'Villain', kind: 'npc' })).body;
    const shared = (await gm.call('POST', `${base}/entities`, {
      name: 'Innkeeper', kind: 'npc', visibility: 'party', data: { mood: 'friendly' }, gmData: { secretly: 'a dragon' },
    })).body;
    const seen = (await player.call('GET', base)).body.entities;
    expect(seen.map((e: any) => e.name)).toEqual(['Innkeeper']);
    expect(seen[0].gmData).toBeUndefined();
    expect((await player.call('GET', `${base}/entities/${secret.id}`)).status).toBe(404);
    expect((await player.call('PATCH', `${base}/entities/${shared.id}`, { data: { mood: 'x' } })).status).toBe(403);
    const events = (await player.call('GET', `${base}/events`)).body;
    expect(JSON.stringify(events)).not.toMatch(/Villain|a dragon/);
  });

  it('lets players edit their own sheet but not its secrets', async () => {
    const { gm, player, base } = await table();
    const pc = (await player.call('POST', `${base}/entities`, { name: 'Nyx', data: { hp: 10, str: 3 } })).body;
    expect(pc.ownerId).toBe(player.id);
    const updated = (await player.call('PATCH', `${base}/entities/${pc.id}`, { data: { hp: 7, str: null } })).body;
    expect(updated.data).toEqual({ hp: 7 });
    expect((await player.call('PATCH', `${base}/entities/${pc.id}`, { gmData: { cursed: true } })).status).toBe(403);
    expect((await gm.call('PATCH', `${base}/entities/${pc.id}`, { gmData: { cursed: true } })).status).toBe(200);
  });

  it('stops players doing GM things and spectators doing anything', async () => {
    const { gm, player, base, map } = await table();
    expect((await player.call('POST', `${base}/maps`, { name: 'x' })).status).toBe(403);
    expect((await player.call('POST', `${base}/scripts`, { name: 'x', source: '' })).status).toBe(403);
    expect((await player.call('GET', `${base}/export`)).status).toBe(403);
    expect((await player.call('POST', `${base}/tokens`, { mapId: map.id, label: 'x' })).status).toBe(403);
    await gm.call('PATCH', `${base}/members/${player.id}`, { role: 'spectator' });
    expect((await player.call('POST', `${base}/roll`, { expr: '1d20' })).status).toBe(403);
    expect((await gm.call('PATCH', `${base}/members/${gm.id}`, { role: 'player' })).status).toBe(400);
  });
});

describe('maps, tokens and fog', () => {
  it('only shows players tokens that are unhidden and out of the fog', async () => {
    const { gm, player, base, map } = await table();
    const tokens = `${base}/tokens`;
    await gm.call('POST', tokens, { mapId: map.id, label: 'Guard', x: 1, y: 1 });
    const lurker = (await gm.call('POST', tokens, { mapId: map.id, label: 'Lurker', x: 2, y: 2, hidden: true })).body;
    const labels = async () => (await player.call('GET', tokens)).body.map((t: any) => t.label).sort();
    expect(await labels()).toEqual(['Guard']);
    await gm.call('PATCH', `${tokens}/${lurker.id}`, { hidden: false });
    expect(await labels()).toEqual(['Guard', 'Lurker']);
    await gm.call('PATCH', `${base}/maps/${map.id}`, { fogEnabled: true });
    expect(await labels()).toEqual([]);
    await gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'revealed', cells: [[1, 1]] });
    expect(await labels()).toEqual(['Guard']);
    // Walls stay secret until the fog over them lifts.
    await gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: [[1, 1], [7, 7]] });
    expect((await player.call('GET', `${base}/maps/${map.id}`)).body.walls).toEqual(['1,1']);
    // The player's event stream says the same thing the queries do.
    const events = (await player.call('GET', `${base}/events`)).body;
    const last = events.at(-1);
    expect(last.type).toBe('map.updated');
    expect(last.payload.tokens.map((t: any) => t.label)).toEqual(['Guard']);
  });

  it('lets a player move only their own token, and not through walls', async () => {
    const { gm, player, base, map } = await table();
    const pc = (await player.call('POST', `${base}/entities`, { name: 'Nyx' })).body;
    const mine = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', entityId: pc.id })).body;
    const other = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Guard', x: 5, y: 5 })).body;
    await gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: [[3, 0]] });
    expect((await player.call('PATCH', `${base}/tokens/${mine.id}`, { x: 2, y: 0 })).status).toBe(200);
    expect((await player.call('PATCH', `${base}/tokens/${mine.id}`, { x: 3, y: 0 })).status).toBe(400);
    expect((await player.call('PATCH', `${base}/tokens/${mine.id}`, { hidden: true })).status).toBe(403);
    expect((await player.call('PATCH', `${base}/tokens/${other.id}`, { x: 6 })).status).toBe(403);
    expect((await player.call('PATCH', `${base}/tokens/${mine.id}`, { x: 99 })).status).toBe(400);
  });

  it('shows players only the active map', async () => {
    const { gm, player, base, map } = await table();
    const vault = (await gm.call('POST', `${base}/maps`, { name: 'Secret vault', parentId: map.id })).body;
    expect((await player.call('GET', `${base}/maps`)).body.map((m: any) => m.name)).toEqual(['Cave']);
    await gm.call('PATCH', base, { activeMapId: vault.id });
    expect((await player.call('GET', `${base}/maps`)).body.map((m: any) => m.name)).toEqual(['Secret vault']);
  });
});

describe('concurrency', () => {
  it('does not lose updates when requests arrive together', async () => {
    const { gm, base, map } = await table();
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: [[i, 0]] })));
    expect((await gm.call('GET', `${base}/maps/${map.id}`)).body.walls).toHaveLength(10);
  });
});

describe('dice, chat and combat', () => {
  it('rolls with sheet variables and logs the roll', async () => {
    const { player, base } = await table();
    const pc = (await player.call('POST', `${base}/entities`, { name: 'Nyx', data: { str: 3 } })).body;
    const r = (await player.call('POST', `${base}/roll`, { expr: '1d20+@str', entityId: pc.id, label: 'Athletics' })).body;
    expect(r.total).toBeGreaterThanOrEqual(4);
    expect(r.total).toBeLessThanOrEqual(23);
    expect((await player.call('POST', `${base}/roll`, { expr: '1d20+' })).status).toBe(400);
    const log = (await player.call('GET', base)).body.log;
    expect(log.at(-1).payload.label).toBe('Athletics');
  });

  it('keeps secret rolls between the roller and the GM', async () => {
    const { gm, player, base } = await table();
    await gm.call('POST', `${base}/roll`, { expr: '1d20', secret: true });
    expect((await player.call('GET', base)).body.log).toHaveLength(0);
    expect((await gm.call('GET', base)).body.log).toHaveLength(1);
  });

  it('runs initiative order and hides hidden combatants', async () => {
    const { gm, player, base } = await table();
    const pc = (await player.call('POST', `${base}/entities`, { name: 'Nyx' })).body;
    await gm.call('POST', `${base}/combat/start`, {
      combatants: [
        { name: 'Goblin', initiative: 8 }, { name: 'Nyx', initiative: 15, entityId: pc.id }, { name: 'Assassin', initiative: 12, hidden: true },
      ],
    });
    let seen = (await player.call('GET', `${base}/combat`)).body;
    expect(seen.combatants.map((c: any) => c.name)).toEqual(['Nyx', 'Goblin']);
    expect((await player.call('POST', `${base}/combat/next`)).status).toBe(200); // Nyx ends their own turn
    seen = (await player.call('GET', `${base}/combat`)).body;
    expect(seen.currentId).toBeNull(); // the hidden assassin is up
    expect((await player.call('POST', `${base}/combat/next`)).status).toBe(403);
    await gm.call('POST', `${base}/combat/next`);
    const full = (await gm.call('POST', `${base}/combat/next`)).body;
    expect(full.round).toBe(2);
    expect(full.combatants.find((c: any) => c.id === full.currentId).name).toBe('Nyx');
  });
});

describe('scripts', () => {
  const trap = `
    // A pressure plate: anything that steps on (4, 4) takes damage.
    on('token.moved', (e) => {
      const { token } = e.payload;
      if (token.x !== 4 || token.y !== 4 || !token.entityId) return;
      const dmg: number = roll('2d6', { label: 'Spike trap' }).total;
      const target = entities.get(token.entityId);
      entities.update(target.id, { data: { hp: (target.data.hp as number) - dmg } });
      state.set('sprung', (state.get('sprung') ?? 0) + 1);
      chat.send(target.name + ' takes ' + dmg + ' damage');
    });
    command('sprung', () => chat.send('Sprung ' + (state.get('sprung') ?? 0) + ' times'));
  `;

  it('reacts to events, changes the world and keeps state', async () => {
    const { gm, player, base, map } = await table();
    const script = (await gm.call('POST', `${base}/scripts`, { name: 'Spike trap', source: trap })).body;
    expect(script).toMatchObject({ error: null, subscriptions: ['token.moved'], commands: ['sprung'] });
    const pc = (await player.call('POST', `${base}/entities`, { name: 'Nyx', data: { hp: 20 } })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', entityId: pc.id })).body;
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 4, y: 4 });
    const hp = (await player.call('GET', `${base}/entities/${pc.id}`)).body.data.hp;
    expect(hp).toBeLessThanOrEqual(18);
    expect(hp).toBeGreaterThanOrEqual(8);
    await player.call('POST', `${base}/chat`, { text: '!sprung' });
    const log = (await player.call('GET', base)).body.log.map((e: any) => (e.type === 'dice.rolled' ? e.payload.label : e.payload.text));
    expect(log).toEqual(['Spike trap', `Nyx takes ${20 - hp} damage`, '!sprung', 'Sprung 1 times']);
  });

  it('reports compile and load errors instead of running', async () => {
    const { gm, base } = await table();
    const broken = (await gm.call('POST', `${base}/scripts`, { name: 'x', source: 'on("a", () => {' })).body;
    expect(broken.error).toBeTruthy();
    const eager = (await gm.call('POST', `${base}/scripts`, { name: 'y', source: 'chat.send("hi")' })).body;
    expect(eager.error).toMatch(/inside on/);
    const imports = (await gm.call('POST', `${base}/scripts`, { name: 'z', source: 'import fs from "fs"' })).body;
    expect(imports.error).toMatch(/import/);
  });

  it('stops runaway scripts and logs the failure', async () => {
    const { gm, base } = await table();
    const loop = (await gm.call('POST', `${base}/scripts`, { name: 'loop', source: 'command("spin", () => { for (;;) {} })' })).body;
    const run = (await gm.call('POST', `${base}/scripts/${loop.id}/run`, { command: 'spin' })).body;
    expect(run.error).toMatch(/longer than/);
    const logs = (await gm.call('GET', `${base}/scripts/${loop.id}/logs`)).body;
    expect(logs.at(-1).level).toBe('error');
  });

  it('cuts off scripts that trigger each other forever', async () => {
    const { gm, base } = await table();
    const echo = (await gm.call('POST', `${base}/scripts`, { name: 'echo', source: 'on("chat.message", () => chat.send("again"))' })).body;
    await gm.call('POST', `${base}/chat`, { text: 'hello' });
    const count = (await gm.call('GET', `${base}/events?limit=500`)).body.filter((e: any) => e.type === 'chat.message').length;
    expect(count).toBe(9); // the original plus 8 levels of echo
    expect((await gm.call('GET', `${base}/scripts/${echo.id}/logs`)).body.at(-1).message).toMatch(/levels deep/);
  });

  it('gives the sandbox no way out', async () => {
    await initSandbox();
    const probe = async (code: string) => {
      const seen: unknown[] = [];
      const r = await runScript(compile(`command('t', () => log(${code}))`), (_op, a) => void seen.push(a), { kind: 'command', name: 't', payload: { args: [] } });
      return r.error ?? seen[0];
    };
    expect(await probe('typeof process')).toBe('undefined');
    expect(await probe('typeof require')).toBe('undefined');
    expect(await probe('typeof fetch')).toBe('undefined');
    expect(await probe('typeof __host')).toBe('undefined');
    expect(await probe('typeof globalThis.constructor.constructor("return this")().process')).toBe('undefined');
  });
});

describe('example scripts', () => {
  const dir = new URL('../../../examples/scripts/', import.meta.url);
  it.each(readdirSync(dir))('%s loads without errors', async (file) => {
    const { gm, base } = await table();
    const script = (await gm.call('POST', `${base}/scripts`, { name: file, source: readFileSync(new URL(file, dir), 'utf8') })).body;
    expect(script.error).toBeNull();
    expect(script.subscriptions.length + script.commands.length).toBeGreaterThan(0);
  });

  it('the cave generator and monster chase change the map', async () => {
    const { gm, base, map } = await table();
    const load = (file: string) => gm.call('POST', `${base}/scripts`, { name: file, source: readFileSync(new URL(file, dir), 'utf8') });
    await load('cave-generator.ts');
    await load('monster-chase.ts');
    await gm.call('POST', `${base}/chat`, { text: '!cave' });
    expect((await gm.call('GET', `${base}/maps/${map.id}`)).body.walls.length).toBeGreaterThan(30);
    await gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: (await gm.call('GET', `${base}/maps/${map.id}`)).body.walls, on: false });
    const hero = (await gm.call('POST', `${base}/entities`, { name: 'Hero', kind: 'character' })).body;
    const orc = (await gm.call('POST', `${base}/entities`, { name: 'Orc', kind: 'monster' })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Hero', entityId: hero.id, x: 8, y: 8 });
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Orc', entityId: orc.id, x: 2, y: 2 })).body;
    await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'Orc', initiative: 5 }] });
    await gm.call('POST', `${base}/combat/next`); // one combatant, so this starts round 2
    const moved = (await gm.call('GET', `${base}/tokens`)).body.find((t: any) => t.id === token.id);
    expect([moved.x, moved.y]).toEqual([3, 3]);
  });
});

describe('import and export', () => {
  it('round-trips a campaign into a new one', async () => {
    const { gm, base, map } = await table();
    const npc = (await gm.call('POST', `${base}/entities`, { name: 'Villain', kind: 'npc', gmData: { plan: 'x' } })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'V', x: 3, y: 3, entityId: npc.id });
    await gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: [[0, 0]] });
    await gm.call('POST', `${base}/scripts`, { name: 's', source: 'command("hi", () => chat.send("hi"))' });
    const file = (await gm.call('GET', `${base}/export`)).body;
    const copy = (await gm.call('POST', '/api/campaigns/import', file)).body;
    expect(copy.id).not.toBe(file.campaign.id);
    const again = (await gm.call('GET', `/api/campaigns/${copy.id}/export`)).body;
    const strip = (o: any) => JSON.parse(JSON.stringify(o, (k, v) => (/[iI]d$/.test(k) ? undefined : v)));
    expect(strip(again)).toEqual(strip(file));
    expect(again.tokens[0].entityId).toBe(again.entities[0].id);
  });
});

describe('live updates', () => {
  it('streams redacted events over the WebSocket', async () => {
    const { gm, player, base } = await table();
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const ws = new WebSocket(`${address.replace('http', 'ws')}${base}/ws`);
    const messages: any[] = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ token: player.token }));
    await expect.poll(() => messages.length).toBe(1);
    await gm.call('POST', `${base}/entities`, { name: 'Secret', kind: 'npc' });
    await gm.call('POST', `${base}/entities`, { name: 'Public', kind: 'npc', visibility: 'party', gmData: { s: 1 } });
    await expect.poll(() => messages.length).toBe(2);
    expect(messages[1].payload.entity.name).toBe('Public');
    expect(messages[1].payload.entity.gmData).toBeUndefined();
    ws.close();
  });
});
