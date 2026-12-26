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
