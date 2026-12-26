import { describe, expect, it } from 'vitest';
import { diffDocs, GREGORIAN_CALENDAR, PLAIN_CALENDAR, SYNC_FORMAT, type SyncDoc } from '@campaign-forge/core';
import { useServer } from './helpers.js';

const { table } = useServer();
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('notes', () => {
  it('are saved on sheets, and players read only the sheets shared with them', async () => {
    const { gm, player, base } = await table();
    const inn = (await gm.call('POST', `${base}/entities`, { name: 'The Yawning Portal', kind: 'place', visibility: 'party', body: 'Run by [[Durnan]]. Hides [[The Vault]].' })).body;
    await gm.call('POST', `${base}/entities`, { name: 'The Vault', kind: 'place', body: 'Under [[The Yawning Portal]].' });
    expect(inn.body).toContain('[[Durnan]]');
    const seen = (await player.call('GET', base)).body.entities;
    expect(seen.map((e: any) => e.name)).toEqual(['The Yawning Portal']);
    // A player may write notes on their own sheet, not on others'.
    const mine = (await player.call('POST', `${base}/entities`, { name: 'Nyx', body: 'Met at [[The Yawning Portal]].' })).body;
    expect((await player.call('PATCH', `${base}/entities/${mine.id}`, { body: 'Changed.' })).body.body).toBe('Changed.');
    expect((await player.call('PATCH', `${base}/entities/${inn.id}`, { body: 'Mine now' })).status).toBe(403);
    expect((await gm.call('PATCH', `${base}/entities/${inn.id}`, { body: 'x'.repeat(50_001) })).status).toBe(400);
  });
});

describe('game time', () => {
  it('follows the campaign calendar and can be advanced by game masters and their scripts', async () => {
    const { gm, player, base } = await table();
    expect((await gm.call('GET', `${base}/time`)).body).toMatchObject({ year: 1, month: 1, day: 1, hour: 0 });
    expect((await gm.call('PATCH', base, { calendar: { ...GREGORIAN_CALENDAR, months: [] } })).status).toBe(400);
    expect((await gm.call('PATCH', base, { calendar: PLAIN_CALENDAR })).body.calendar.months[2].name).toBe('Month 3');
    expect((await gm.call('GET', `${base}/time`)).body.text).toBe('1 Month 1, year 1, 00:00');
    expect((await gm.call('PATCH', base, { calendar: GREGORIAN_CALENDAR })).body.calendar.months[2].name).toBe('March');
    expect((await player.call('POST', `${base}/time`, { hours: 8 })).status).toBe(403);
    expect((await gm.call('POST', `${base}/time`, { days: 31, hours: 8, minutes: 30 })).body).toMatchObject({ monthName: 'February', day: 1, hour: 8, minute: 30 });
    expect((await gm.call('POST', `${base}/time`, { days: -400 })).status).toBe(400);
    expect((await player.call('GET', base)).body.campaign.time).toBe(31 * 1440 + 510);

    const source = `
      on('time.advanced', (e) => { if (e.payload.by >= 480) chat.send('A long rest: it is now ' + e.payload.date.text); });
      command('rest', () => { calendar.advance({ hours: 8 }); });
      command('who', () => chat.send(campaign.me().role + ' with ' + templates.list().length + ' templates, session: ' + (sessions.current() || {}).title));
    `;
    expect((await gm.call('POST', `${base}/scripts`, { name: 'Clock', source })).body.error).toBeNull();
    await gm.call('POST', `${base}/chat`, { text: '!who' });
    expect((await gm.call('GET', base)).body.log.filter((e: any) => e.type === 'chat.message').at(-1).payload.text).toBe('gm with 0 templates, session: undefined');
    await gm.call('POST', `${base}/chat`, { text: '!rest' });
    const log = (await gm.call('GET', base)).body.log.filter((e: any) => e.type === 'chat.message').map((e: any) => e.payload.text);
    expect(log.at(-1)).toMatch(/^A long rest: it is now .*1 February, year 1, 16:30$/);
    // Undo puts the clock back.
    await gm.call('POST', `${base}/undo`);
    expect((await gm.call('GET', `${base}/time`)).body).toMatchObject({ hour: 8, minute: 30 });
  });
});

describe('sessions', () => {
  it('are planned, answered, run and looked back on', async () => {
    const { gm, player, base } = await table();
    expect((await player.call('POST', `${base}/sessions`, { title: 'Mine' })).status).toBe(403);
    const s = (await gm.call('POST', `${base}/sessions`, { title: 'Into the cave', scheduledAt: '2030-01-05T19:00:00Z', gmNotes: 'The chief is a doppelganger.' })).body;
    expect(s).toMatchObject({ status: 'planned', scheduledAt: Date.parse('2030-01-05T19:00:00Z'), gmNotes: 'The chief is a doppelganger.' });
    expect((await gm.call('POST', `${base}/sessions`, { title: 'Bad', scheduledAt: 'next tuesday-ish' })).status).toBe(400);

    // Players see the plan without the preparation notes, and answer for themselves.
    const seen = (await player.call('GET', `${base}/sessions`)).body;
    expect(seen).toHaveLength(1);
    expect(seen[0].gmNotes).toBeUndefined();
    expect((await player.call('POST', `${base}/sessions/${s.id}/rsvp`, { answer: 'yes' })).body.rsvps).toEqual({ [player.id]: 'yes' });
    expect((await player.call('POST', `${base}/sessions/${s.id}/rsvp`, { answer: 'perhaps' })).status).toBe(400);
    expect(JSON.stringify((await player.call('GET', `${base}/events`)).body)).not.toContain('doppelganger');

    expect((await player.call('POST', `${base}/sessions/${s.id}/start`)).status).toBe(403);
    const running = (await gm.call('POST', `${base}/sessions/${s.id}/start`)).body;
    expect(running.status).toBe('running');
    const other = (await gm.call('POST', `${base}/sessions`, { title: 'Next time' })).body;
    expect((await gm.call('POST', `${base}/sessions/${other.id}/start`)).status).toBe(409);
    await player.call('POST', `${base}/roll`, { expr: '1d20' });
    const done = (await gm.call('POST', `${base}/sessions/${s.id}/end`, { recap: 'They met [[Sildar]].' })).body;
    expect(done).toMatchObject({ status: 'done', recap: 'They met [[Sildar]].' });

    // The session knows which stretch of the log it covers, so it can be replayed.
    const replay = (await gm.call('GET', `${base}/replay?from=${done.firstSeq}&to=${done.lastSeq}`)).body;
    expect(replay.events.map((e: any) => e.type)).toEqual(['session.started', 'session.saved', 'dice.rolled', 'session.ended']);
    expect((await player.call('GET', base)).body.sessions.map((x: any) => x.status)).toEqual(['done', 'planned']);
    expect((await gm.call('DELETE', `${base}/sessions/${other.id}`)).status).toBe(200);
    expect((await gm.call('GET', `${base}/sessions`)).body).toHaveLength(1);
  });
});

describe('sync with a folder', () => {
  async function setup() {
    const t = await table();
    const { gm, base, map } = t;
    await gm.call('POST', `${base}/templates`, { kind: 'character', name: 'Character', fields: [{ key: 'hp', label: 'Hit points', type: 'number' }, { key: 'str', label: 'Strength', type: 'number' }, { key: 'str_mod', label: 'Strength modifier', type: 'formula', formula: 'floor((@str - 10) / 2)' }] });
    const hero = (await gm.call('POST', `${base}/entities`, { name: 'Nyx', data: { hp: 20, str: 14 }, gmData: { secret: 'heir' }, body: 'A rogue.' })).body;
    const token = (await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Nyx', entityId: hero.id, x: 1, y: 1 })).body;
    const script = (await gm.call('POST', `${base}/scripts`, { name: 'Greeter', source: "command('hi', () => chat.send('hi'));" })).body;
    const doc: SyncDoc = (await gm.call('GET', `${base}/sync`)).body;
    const push = async (next: SyncDoc, extra: object = {}, from = doc) => (await gm.call('POST', `${base}/sync`, { format: SYNC_FORMAT, changes: diffDocs(from, next), ...extra })).body;
    return { ...t, hero, token, script, doc, push };
  }

  it('pulls everything a game master owns, with ids', async () => {
    const { player, base, doc, hero, token, script, map } = await setup();
    expect((await player.call('GET', `${base}/sync`)).status).toBe(403);
    expect(doc.format).toBe(SYNC_FORMAT);
    expect(doc.entities).toEqual([{ id: hero.id, kind: 'character', name: 'Nyx', ownerId: null, visibility: 'gm', data: { hp: 20, str: 14, str_mod: 2 }, gmData: { secret: 'heir' }, body: 'A rogue.' }]);
    expect(doc.tokens[0]).toMatchObject({ id: token.id, mapId: map.id, entityId: hero.id });
    expect(doc.scripts).toEqual([{ id: script.id, name: 'Greeter', source: "command('hi', () => chat.send('hi'));", enabled: true }]);
    expect(doc.maps[0]).not.toHaveProperty('visible');
    expect(doc.members.map((m) => m.role).sort()).toEqual(['gm', 'player']);
  });

  it('pushes edits, new things that refer to each other, and deletions', async () => {
    const { gm, base, doc, push, hero, script, map } = await setup();
    const next = clone(doc);
    next.campaign.name = 'Lost Mine of Phandelver';
    next.entities[0]!.data.str = 18;
    next.entities[0]!.body = 'A rogue. Knows [[Sildar]].';
    next.entities.push({ id: 'local-sildar', kind: 'npc', name: 'Sildar', ownerId: null, visibility: 'party', data: {}, gmData: {}, body: '' });
    next.maps.push({ ...clone(doc.maps[0]!), id: 'local-town', name: 'Town', walls: ['1,1', '2,1'], parentId: map.id });
    next.tokens.push({ ...clone(doc.tokens[0]!), id: 'local-token', mapId: 'local-town', entityId: 'local-sildar', label: 'Sildar', x: 4, y: 4 });
    next.scripts = [{ id: 'local-script', name: 'Farewell', source: "command('bye', () => chat.send('bye'));", enabled: true }];
    next.sessions.push({ id: 'local-session', title: 'Session one', scheduledAt: null, recap: '', gmNotes: 'Start in the tavern.', status: 'planned' });

    const dry = await push(next, { dryRun: true });
    expect(dry).toMatchObject({ applied: false, created: 5, updated: 2, deleted: 1, conflicts: [] });
    expect((await gm.call('GET', base)).body.campaign.name).toBe('Lost Mine');

    const result = await push(next);
    expect(result).toMatchObject({ applied: true, created: 5, updated: 2, deleted: 1, conflicts: [], errors: [] });
    const after: SyncDoc = (await gm.call('GET', `${base}/sync`)).body;
    expect(after.campaign.name).toBe('Lost Mine of Phandelver');
    // Only what changed was sent to the sheet, and its formula was worked out again.
    expect(after.entities.find((e) => e.id === hero.id)).toMatchObject({ data: { hp: 20, str: 18, str_mod: 4 }, gmData: { secret: 'heir' }, body: 'A rogue. Knows [[Sildar]].' });
    const town = after.maps.find((m) => m.name === 'Town')!;
    const sildar = after.entities.find((e) => e.name === 'Sildar')!;
    expect(result.ids).toMatchObject({ 'local-town': town.id, 'local-sildar': sildar.id });
    expect(town).toMatchObject({ walls: ['1,1', '2,1'], parentId: map.id });
    expect(after.tokens.find((t) => t.label === 'Sildar')).toMatchObject({ mapId: town.id, entityId: sildar.id, x: 4, y: 4 });
    expect(after.scripts.map((s) => s.name)).toEqual(['Farewell']);
    expect(after.scripts[0]!.id).not.toBe(script.id);
    expect(after.sessions).toMatchObject([{ title: 'Session one', gmNotes: 'Start in the tavern.' }]);
    // Pushing the same thing again changes nothing.
    expect(await push(after, {}, after)).toMatchObject({ applied: true, created: 0, updated: 0, deleted: 0 });
  });

  it('merges with play at the table field by field, and stops on a real clash', async () => {
    const { gm, base, doc, push, hero, token } = await setup();
    // Meanwhile, at the table: the hero is hurt and moves.
    await gm.call('PATCH', `${base}/entities/${hero.id}`, { data: { hp: 7 } });
    await gm.call('PATCH', `${base}/tokens/${token.id}`, { x: 5, y: 5 });

    // Different fields: both survive.
    const next = clone(doc);
    next.entities[0]!.data.str = 16;
    next.tokens[0]!.label = 'Nyx the Bold';
    expect(await push(next)).toMatchObject({ applied: true, updated: 2, conflicts: [] });
    expect((await gm.call('GET', `${base}/entities/${hero.id}`)).body.data).toMatchObject({ hp: 7, str: 16, str_mod: 3 });
    expect((await gm.call('GET', `${base}/sync`)).body.tokens[0]).toMatchObject({ x: 5, y: 5, label: 'Nyx the Bold' });

    // The same field: nothing is applied, and the clash is named.
    const clash = clone(doc);
    clash.entities[0]!.data.hp = 30;
    clash.campaign.description = 'Should not be saved';
    const refused = await push(clash);
    expect(refused).toMatchObject({ applied: false, conflicts: [{ type: 'entities', id: hero.id, name: 'Nyx' }] });
    expect(refused.conflicts[0].message).toMatch(/data\.hp/);
    expect((await gm.call('GET', base)).body.campaign.description).toBe('');
    // Deleting something that changed on the server is a clash too.
    const gone = clone(doc);
    gone.entities = [];
    gone.tokens = [];
    expect((await push(gone)).conflicts.map((c: any) => c.type).sort()).toEqual(['entities', 'tokens']);
    // Forcing takes the folder's version.
    expect(await push(clash, { force: true })).toMatchObject({ applied: true, conflicts: [] });
    expect((await gm.call('GET', `${base}/entities/${hero.id}`)).body.data.hp).toBe(30);
  });

  it('applies what it can and reports what the server refused', async () => {
    const { gm, base, doc, push } = await setup();
    const next = clone(doc);
    next.entities[0]!.name = 'Nyx Shadowstep';
    next.templates[0]!.fields.push({ key: 'bad', label: 'Bad', type: 'formula', formula: '@@ +' } as any);
    next.scripts[0]!.name = '';
    const result = await push(next);
    expect(result).toMatchObject({ applied: true, updated: 1 });
    expect(result.errors.map((e: any) => e.type).sort()).toEqual(['scripts', 'templates']);
    expect((await gm.call('GET', `${base}/sync`)).body.entities[0].name).toBe('Nyx Shadowstep');
    expect((await gm.call('POST', `${base}/sync`, { format: 'something-else', changes: [] })).status).toBe(400);
  });
});
