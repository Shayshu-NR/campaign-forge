import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { signUp, table } = useServer();
const lastChat = async (who: { call: Function }, base: string) => (await who.call('GET', base)).body.log.filter((e: any) => e.type === 'chat.message').at(-1)?.payload.text;

describe('scripts written by players', () => {
  const source = `
    command('peek', () => {
      const all = entities.list();
      chat.send('I can see: ' + all.map((e) => e.name).sort().join(', ') + ' | secrets: ' + JSON.stringify(all.map((e) => e.gmData)));
    });
    command('smite', (args) => { entities.update(args[0], { data: { hp: 0 } }); });
    on('entity.updated', (e) => { state.set('heard', (state.get('heard') || []).concat(e.payload.entity.name)); });
    command('heard', () => chat.send('Heard: ' + (state.get('heard') || []).join(', ')));
  `;

  it('wait for approval, then run with their author\'s permissions and view', async () => {
    const { gm, player, base } = await table();
    const mine = (await player.call('POST', `${base}/entities`, { name: 'Nyx', data: { hp: 20 } })).body;
    const secret = (await gm.call('POST', `${base}/entities`, { name: 'Lich', data: { hp: 99 }, gmData: { phylactery: 'under the altar' } })).body;
    const shared = (await gm.call('POST', `${base}/entities`, { name: 'Innkeeper', visibility: 'party', data: { hp: 4 }, gmData: { secret: 'is a spy' } })).body;

    const script = (await player.call('POST', `${base}/scripts`, { name: 'Helper', source })).body;
    expect(script).toMatchObject({ runAs: 'player', status: 'pending', authorId: player.id, authorName: 'player' });
    // Pending: nothing runs, and the game master is told there is something to review.
    await player.call('POST', `${base}/chat`, { text: '!peek' });
    expect(await lastChat(player, base)).toMatch(/No script provides/);
    expect((await gm.call('GET', `${base}/events`)).body.some((e: any) => e.type === 'script.submitted')).toBe(true);
    expect((await player.call('POST', `${base}/scripts/${script.id}/review`, { status: 'approved' })).status).toBe(403);
    expect((await player.call('POST', `${base}/scripts/${script.id}/run`, { command: 'peek' })).status).toBe(400);

    expect((await gm.call('POST', `${base}/scripts/${script.id}/review`, { status: 'approved', note: 'Looks fine' })).body.status).toBe('approved');
    await player.call('POST', `${base}/chat`, { text: '!peek' });
    // The author's view: no hidden sheets, no game master secrets.
    expect(await lastChat(player, base)).toBe('I can see: Innkeeper, Nyx | secrets: [null,null]');

    // The author's permissions: their own sheet can change, others cannot. Whoever types the command.
    await gm.call('POST', `${base}/chat`, { text: `!smite ${shared.id}` });
    await gm.call('POST', `${base}/chat`, { text: `!smite ${secret.id}` });
    await gm.call('POST', `${base}/chat`, { text: `!smite ${mine.id}` });
    expect((await gm.call('GET', `${base}/entities/${shared.id}`)).body.data.hp).toBe(4);
    expect((await gm.call('GET', `${base}/entities/${secret.id}`)).body.data.hp).toBe(99);
    expect((await gm.call('GET', `${base}/entities/${mine.id}`)).body.data.hp).toBe(0);
    const logs = (await player.call('GET', `${base}/scripts/${script.id}/logs`)).body.map((l: any) => l.message);
    expect(logs.some((m: string) => /only edit sheets you own/.test(m))).toBe(true);
    expect(logs.some((m: string) => /Entity not found/.test(m))).toBe(true);

    // Events reach the script only as the author would see them.
    await gm.call('PATCH', `${base}/entities/${secret.id}`, { data: { hp: 98 } });
    await gm.call('PATCH', `${base}/entities/${shared.id}`, { data: { hp: 5 } });
    await player.call('POST', `${base}/chat`, { text: '!heard' });
    expect(await lastChat(player, base)).toBe('Heard: Nyx, Innkeeper');
  });

  it('need a fresh review whenever the author changes the source', async () => {
    const { gm, player, base } = await table();
    const other = await signUp('rogue');
    await other.call('POST', '/api/campaigns/join', { code: (await gm.call('GET', base)).body.campaign.inviteCode });
    const script = (await player.call('POST', `${base}/scripts`, { name: 'Hi', source: `command('hi', () => chat.send('hello'))` })).body;
    await gm.call('POST', `${base}/scripts/${script.id}/review`, { status: 'approved' });
    // Renaming keeps the approval; changing the code does not.
    expect((await player.call('PATCH', `${base}/scripts/${script.id}`, { name: 'Hello' })).body.status).toBe('approved');
    expect((await player.call('PATCH', `${base}/scripts/${script.id}`, { source: `command('hi', () => chat.send('HELLO'))` })).body.status).toBe('pending');
    const rejected = (await gm.call('POST', `${base}/scripts/${script.id}/review`, { status: 'rejected', note: 'Too loud' })).body;
    expect(rejected).toMatchObject({ status: 'rejected', reviewNote: 'Too loud' });
    expect((await player.call('GET', `${base}/events`)).body.at(-1)).toMatchObject({ type: 'script.reviewed', payload: { status: 'rejected', note: 'Too loud' } });

    // Players see only their own scripts; the game master sees all, and their own run as game master.
    expect((await other.call('GET', `${base}/scripts`)).body).toEqual([]);
    expect((await other.call('GET', `${base}/scripts/${script.id}`)).status).toBe(404);
    expect((await other.call('DELETE', `${base}/scripts/${script.id}`)).status).toBe(404);
    const gmScript = (await gm.call('POST', `${base}/scripts`, { name: 'GM', source: '' })).body;
    expect(gmScript).toMatchObject({ runAs: 'gm', status: 'approved' });
    expect((await gm.call('GET', `${base}/scripts`)).body).toHaveLength(2);
    expect((await gm.call('POST', `${base}/scripts/${gmScript.id}/review`, { status: 'rejected' })).status).toBe(400);
    expect((await player.call('DELETE', `${base}/scripts/${script.id}`)).status).toBe(200);
  });

  it('stop running when the author leaves', async () => {
    const { gm, player, base } = await table();
    const script = (await player.call('POST', `${base}/scripts`, { name: 'Hi', source: `command('hi', () => chat.send('hello'))` })).body;
    await gm.call('POST', `${base}/scripts/${script.id}/review`, { status: 'approved' });
    await gm.call('PATCH', `${base}/members/${player.id}`, { role: 'spectator' });
    await gm.call('POST', `${base}/chat`, { text: '!hi' });
    expect(await lastChat(gm, base)).toMatch(/No script provides/);
  });
});

describe('undo and redo', () => {
  it('walk back and forward through changes, including deletions', async () => {
    const { gm, player, base, map } = await table();
    const state = async () => {
      const s = (await gm.call('GET', base)).body;
      return { tokens: s.tokens.map((t: any) => `${t.label}@${t.x},${t.y}`).sort(), maps: s.maps.map((m: any) => m.name).sort(), walls: s.maps.find((m: any) => m.id === map.id)?.walls ?? null, active: s.campaign.activeMapId };
    };
    const pc = (await player.call('POST', `${base}/entities`, { name: 'Nyx' })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', entityId: pc.id, x: 1, y: 1 })).body;
    await gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: [[5, 5]] });
    const s0 = await state();
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 2, y: 2 });
    const s1 = await state();
    await gm.call('DELETE', `${base}/maps/${map.id}`);
    const s2 = await state();
    expect(s2).toEqual({ tokens: [], maps: [], walls: null, active: null });

    expect((await player.call('POST', `${base}/undo`)).status).toBe(403);
    let h = (await gm.call('POST', `${base}/undo`)).body;
    expect(await state()).toEqual(s1); // the map, its walls, its token and its place on the table are back
    expect(h.undo.label).toBe('token.moved');
    expect(h.redo.label).toBe('map.deleted');
    await gm.call('POST', `${base}/undo`);
    expect(await state()).toEqual(s0);
    await gm.call('POST', `${base}/redo`);
    expect(await state()).toEqual(s1);
    await gm.call('POST', `${base}/redo`);
    expect(await state()).toEqual(s2);
    expect((await gm.call('POST', `${base}/redo`)).status).toBe(400);

    // A new action after an undo drops what could have been redone.
    await gm.call('POST', `${base}/undo`);
    await gm.call('POST', `${base}/chat`, { text: 'chat does not count as a change' });
    expect((await gm.call('GET', `${base}/history`)).body.redo.label).toBe('map.deleted');
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 7, y: 7 });
    h = (await gm.call('GET', `${base}/history`)).body;
    expect(h.redo).toBeNull();
    expect(h.undo).toMatchObject({ label: 'token.moved', actor: { name: 'gamemaster' } });

    // Players are told to reload, without learning what changed.
    const last = (await player.call('GET', `${base}/events`)).body.filter((e: any) => e.type.startsWith('history.')).at(-1);
    expect(last.payload).toEqual({ label: 'map.deleted', refetch: true });
  });

  it('undo everything a script did in response as one step', async () => {
    const { gm, base, map } = await table();
    await gm.call('POST', `${base}/scripts`, {
      name: 'trap', source: `on('token.moved', (e) => { if (e.payload.token.x === 3) { maps.addWalls(e.payload.token.mapId, [[0, 0]]); entities.create({ name: 'Pit' }); combat.start([{ name: 'Pit', initiative: 1 }]); } });`,
    });
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', x: 1, y: 1 })).body;
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 3, y: 1 });
    let snap = (await gm.call('GET', base)).body;
    expect([snap.maps[0].walls, snap.entities.length, snap.combat.active]).toEqual([['0,0'], 1, true]);
    await gm.call('POST', `${base}/undo`);
    snap = (await gm.call('GET', base)).body;
    expect([snap.maps[0].walls, snap.entities.length, snap.combat.active, snap.tokens[0].x]).toEqual([[], 0, false, 1]);
  });
});

describe('replay', () => {
  it('rebuilds any past moment from the event log', async () => {
    const { gm, player, base, map } = await table();
    const pc = (await player.call('POST', `${base}/entities`, { name: 'Nyx', data: { hp: 10 } })).body;
    await gm.call('POST', `${base}/templates`, { kind: 'character', fields: [{ key: 'hp', label: 'HP', type: 'number' }, { key: 'half', label: 'Half', type: 'formula', formula: '@hp / 2' }] });
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', entityId: pc.id, x: 1, y: 1 })).body;
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Spy', x: 4, y: 4, hidden: true });
    await gm.call('POST', `${base}/maps/${map.id}/cells`, { layer: 'walls', cells: [[5, 5], [5, 6]] });
    await gm.call('PATCH', `${base}/maps/${map.id}`, { vision: true });
    const middle = (await gm.call('GET', base)).body;
    await player.call('PATCH', `${base}/tokens/${token.id}`, { x: 2, y: 3 });
    await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'Nyx', initiative: 12, entityId: pc.id }] });
    await gm.call('POST', `${base}/maps`, { name: 'Second', cols: 4, rows: 4 });
    await gm.call('DELETE', `${base}/entities/${pc.id}`);
    await gm.call('POST', `${base}/undo`);
    await gm.call('POST', `${base}/roll`, { expr: '2d6' });
    const now = (await gm.call('GET', base)).body;

    const pick = (s: any) => ({
      entities: [...s.entities].sort((a: any, b: any) => a.id.localeCompare(b.id)), maps: [...s.maps].sort((a: any, b: any) => a.id.localeCompare(b.id)),
      tokens: [...s.tokens].sort((a: any, b: any) => a.id.localeCompare(b.id)), templates: s.templates, combat: s.combat, active: s.campaign.activeMapId,
    });
    // Folding the whole log gives exactly the present state.
    const all = (await gm.call('GET', `${base}/replay?from=${now.lastSeq + 1}`)).body;
    expect(pick(all.start)).toEqual(pick(now));
    expect(all.events).toEqual([]);
    // Folding up to an earlier moment gives exactly what was on screen then.
    const then = (await gm.call('GET', `${base}/replay?from=${middle.lastSeq + 1}`)).body;
    expect(pick(then.start)).toEqual(pick(middle));
    expect(then.events[0].type).toBe('token.moved');
    expect(then.events.at(-1).type).toBe('dice.rolled');
    expect((await player.call('GET', `${base}/replay`)).status).toBe(403);
  });
});

describe('webhooks', () => {
  const hooks = useServer({ webhooks: { allowPrivate: true, retryDelays: [5, 5], timeoutMs: 500 } });

  /** A local receiver that records what arrives and answers with the queued status codes. */
  async function receiver(statuses: number[] = []) {
    const { createServer } = await import('node:http');
    const got: { headers: Record<string, any>; body: string }[] = [];
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        got.push({ headers: req.headers, body });
        res.statusCode = statuses.shift() ?? 200;
        res.end('ok');
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    return { got, url: `http://127.0.0.1:${(srv.address() as any).port}/hook`, close: () => new Promise((r) => srv.close(r)) };
  }

  it('signs and delivers matching events in order, with the chosen view', async () => {
    const { createHmac } = await import('node:crypto');
    const { gm, player, base } = await hooks.table();
    const all = await receiver();
    const pub = await receiver();
    try {
      expect((await player.call('POST', `${base}/webhooks`, { name: 'x', url: all.url })).status).toBe(403);
      const hook = (await gm.call('POST', `${base}/webhooks`, { name: 'Everything about sheets', url: all.url, events: ['entity.*', 'dice.rolled'] })).body;
      expect(hook.secret).toMatch(/^whsec_/);
      await gm.call('POST', `${base}/webhooks`, { name: 'Public feed', url: pub.url, events: ['*'], view: 'player' });
      expect((await gm.call('GET', `${base}/webhooks`)).body[0].secret).toBeUndefined(); // shown once only

      await gm.call('POST', `${base}/entities`, { name: 'Lich', gmData: { weakness: 'sunlight' } });
      await gm.call('POST', `${base}/chat`, { text: 'hello' });
      await gm.call('POST', `${base}/roll`, { expr: '1d20', secret: true });
      await gm.call('POST', `${base}/roll`, { expr: '2d6' });
      await hooks.server.webhooks.idle();

      expect(all.got.map((g) => g.headers['x-campaign-forge-event'])).toEqual(['entity.created', 'dice.rolled', 'dice.rolled']);
      const first = all.got[0]!;
      expect(first.headers['x-campaign-forge-signature']).toBe(`sha256=${createHmac('sha256', hook.secret).update(first.body).digest('hex')}`);
      expect(JSON.parse(first.body)).toMatchObject({ type: 'entity.created', payload: { entity: { name: 'Lich', gmData: { weakness: 'sunlight' } } }, actor: { name: 'gamemaster' } });
      // The public feed never hears about the hidden sheet or the secret roll.
      expect(pub.got.map((g) => JSON.parse(g.body).type)).toEqual(['chat.message', 'dice.rolled']);
      const log = (await gm.call('GET', `${base}/webhooks/${hook.id}/deliveries`)).body;
      expect(log).toHaveLength(3);
      expect(log[0]).toMatchObject({ ok: true, status: 200, attempts: 1, eventType: 'dice.rolled' });
    } finally {
      await all.close();
      await pub.close();
    }
  });

  it('retries when the receiver is having trouble, and gives up on a plain refusal', async () => {
    const { gm, base } = await hooks.table();
    const flaky = await receiver([503, 500, 200, 404]);
    try {
      const hook = (await gm.call('POST', `${base}/webhooks`, { name: 'Flaky', url: flaky.url, events: ['chat.message'] })).body;
      await gm.call('POST', `${base}/chat`, { text: 'one' });
      await gm.call('POST', `${base}/chat`, { text: 'two' });
      await hooks.server.webhooks.idle();
      expect(flaky.got.map((g) => JSON.parse(g.body).payload.text)).toEqual(['one', 'one', 'one', 'two']);
      const log = (await gm.call('GET', `${base}/webhooks/${hook.id}/deliveries`)).body;
      expect(log.map((d: any) => [d.ok, d.status, d.attempts])).toEqual([[false, 404, 1], [true, 200, 3]]);
      expect((await gm.call('POST', `${base}/webhooks/${hook.id}/test`)).body).toMatchObject({ ok: true, status: 200 });
      expect(JSON.parse(flaky.got.at(-1)!.body).type).toBe('webhook.test');
      // Switched off: nothing more is sent.
      await gm.call('PATCH', `${base}/webhooks/${hook.id}`, { enabled: false });
      await gm.call('POST', `${base}/chat`, { text: 'three' });
      await hooks.server.webhooks.idle();
      expect(flaky.got).toHaveLength(5);
    } finally {
      await flaky.close();
    }
  });
});

describe('webhook addresses', () => {
  it('may not point at this machine or a private network by default', async () => {
    const { gm, base } = await table();
    for (const url of ['http://127.0.0.1:9/x', 'http://localhost/x', 'http://10.0.0.8/x', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/x', 'http://[::ffff:10.0.0.1]/x']) {
      const res = await gm.call('POST', `${base}/webhooks`, { name: 'inside', url });
      expect([url, res.status, res.body.error]).toEqual([url, 400, expect.stringMatching(/private network/)]);
    }
    expect((await gm.call('POST', `${base}/webhooks`, { name: 'x', url: 'ftp://example.com/x' })).body.error).toMatch(/http or https/);
    expect((await gm.call('POST', `${base}/webhooks`, { name: 'x', url: 'not a url' })).status).toBe(400);
  });
});

describe('encounter simulator', () => {
  it('plays the current fight many times without touching the campaign', async () => {
    const { readFileSync } = await import('node:fs');
    const { AUTO_BATTLE } = await import('../src/simulator.js');
    expect(AUTO_BATTLE).toBe(readFileSync(new URL('../../../examples/scripts/auto-battle.ts', import.meta.url), 'utf8'));

    const { gm, player, base } = await table();
    const hero = (await player.call('POST', `${base}/entities`, { name: 'Nyx', data: { hp: 30, ac: 16, attack_bonus: 6, damage: '1d8+4' } })).body;
    const rat = async (n: number) => (await gm.call('POST', `${base}/entities`, { name: `Rat ${n}`, kind: 'monster', data: { hp: 3, ac: 10, attacks: [{ name: 'Bite', bonus: 0, damage: '1d2' }] } })).body;
    const rats = [await rat(1), await rat(2)];
    // A house rule written as a script takes part in the simulation.
    await gm.call('POST', `${base}/scripts`, { name: 'Count turns', source: `on('turn.started', () => state.set('turns', (state.get('turns') || 0) + 1)); on('combat.started', () => chat.send('Fight!'));` });
    expect((await gm.call('POST', `${base}/simulate`, {})).body.error).toMatch(/Start combat/);
    await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'Nyx', initiative: 15, entityId: hero.id }, ...rats.map((r, i) => ({ name: r.name, initiative: 5 - i, entityId: r.id }))] });
    expect((await player.call('POST', `${base}/simulate`, {})).status).toBe(403);

    const before = (await gm.call('GET', base)).body;
    const report = (await gm.call('POST', `${base}/simulate`, { runs: 12, maxRounds: 30 })).body;
    expect(report.errors).toEqual([]);
    expect(report).toMatchObject({ runs: 12, draws: 0 });
    expect(report.sides).toEqual([{ side: 'monsters', wins: 0, winRate: 0 }, { side: 'party', wins: 12, winRate: 1 }]);
    expect(report.combatants.find((c: any) => c.name === 'Nyx')).toMatchObject({ side: 'party', survivalRate: 1, startingHp: 30 });
    expect(report.combatants.find((c: any) => c.name === 'Rat 1')).toMatchObject({ side: 'monsters', survivalRate: 0, averageHp: 0 });
    expect(report.averageRounds).toBeGreaterThanOrEqual(1);
    expect(report.sampleLog[0]).toBe('Fight!');
    expect(report.sampleLog.some((l: string) => /Nyx (hits|misses) Rat/.test(l))).toBe(true);
    // The real campaign is exactly as it was.
    const after = (await gm.call('GET', base)).body;
    expect(after.lastSeq).toBe(before.lastSeq);
    expect(after.entities).toEqual(before.entities);
    expect(after.combat).toEqual(before.combat);
  }, 30_000);

  it('explains what a fight needs', async () => {
    const { gm, base } = await table();
    const a = (await gm.call('POST', `${base}/entities`, { name: 'A', kind: 'monster', data: { hp: 5 } })).body;
    const b = (await gm.call('POST', `${base}/entities`, { name: 'B', kind: 'monster', data: { hp: 5 } })).body;
    const c = (await gm.call('POST', `${base}/entities`, { name: 'C', kind: 'monster', data: {} })).body;
    const start = (list: any[]) => gm.call('POST', `${base}/combat/start`, { combatants: list.map((e) => ({ name: e.name, entityId: e.id })) });
    await start([a, c]);
    expect((await gm.call('POST', `${base}/simulate`, {})).body.error).toMatch(/"C" needs a sheet with a number field "hp"/);
    await start([a, b]);
    expect((await gm.call('POST', `${base}/simulate`, {})).body.error).toMatch(/same side/);
    await gm.call('PATCH', `${base}/entities/${b.id}`, { data: { side: 'rebels' } });
    const report = (await gm.call('POST', `${base}/simulate`, { runs: 2 })).body;
    expect(report.sides.map((s: any) => s.side)).toEqual(['monsters', 'rebels']);
  }, 30_000);
});

describe('the list of commands', () => {
  it('names what enabled scripts provide, for anyone at the table', async () => {
    const { gm, player, base } = await table();
    const a = (await gm.call('POST', `${base}/scripts`, { name: 'Rests', source: "command('rest', () => {}); command('camp', () => {});" })).body;
    await gm.call('POST', `${base}/scripts`, { name: 'Zed', source: "command('rest', () => {}); command('watch', () => {});" });
    await gm.call('POST', `${base}/scripts`, { name: 'Broken', source: "command('never', () => {}); syntax error here" });
    expect((await player.call('GET', `${base}/commands`)).body).toEqual([
      { name: 'camp', script: 'Rests' }, { name: 'rest', script: 'Rests' }, { name: 'watch', script: 'Zed' },
    ]);
    await gm.call('PATCH', `${base}/scripts/${a.id}`, { enabled: false });
    expect((await player.call('GET', `${base}/commands`)).body.map((c: any) => c.name)).toEqual(['rest', 'watch']);
    const stranger = await signUp('stranger');
    expect((await stranger.call('GET', `${base}/commands`)).status).toBe(404);
  });
});
