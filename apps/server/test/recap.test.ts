import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table, server } = useServer({ webhooks: { allowPrivate: true, retryDelays: [] }, reminders: false });

describe('recaps and reminders', () => {
  it('drafts a recap from what the log recorded, leaving out what players could not see', async () => {
    const { gm, player, base } = await table();
    const hero = (await player.call('POST', `${base}/entities`, { name: 'Vex', kind: 'character', data: { hp: 20, hp_max: 20 } })).body;
    const wolf = (await gm.call('POST', `${base}/entities`, { name: 'Wolf', kind: 'monster', visibility: 'party', data: { hp: 6, hp_max: 6 } })).body;
    const quest = (await gm.call('POST', `${base}/entities`, { name: 'Clear the mill', kind: 'quest', visibility: 'party', data: { objectives: [{ text: 'Find the miller' }], xp: 100, coins: { gp: 30 } } })).body;
    const s = (await gm.call('POST', `${base}/sessions`, { title: 'Into the mill' })).body;
    expect((await gm.call('POST', `${base}/sessions/${s.id}/recap/draft`)).status).toBe(400);
    await gm.call('POST', `${base}/sessions/${s.id}/start`);

    await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'Vex', entityId: hero.id, initiative: 15 }, { name: 'Wolf', entityId: wolf.id, initiative: 9 }] });
    await gm.call('POST', `${base}/damage`, { target: wolf.id, sourceId: hero.id, amount: 9 });
    await gm.call('POST', `${base}/combat/end`);
    await gm.call('POST', `${base}/roll`, { expr: '1d20', secret: true, label: 'A secret check' });
    await gm.call('POST', `${base}/quests/${quest.id}/objective`, { index: 0, done: true });
    await gm.call('POST', `${base}/quests/${quest.id}/status`, { status: 'done' });
    await gm.call('POST', `${base}/sessions/${s.id}/end`);

    expect((await player.call('POST', `${base}/sessions/${s.id}/recap/draft`)).status).toBe(403);
    const { recap } = (await gm.call('POST', `${base}/sessions/${s.id}/recap/draft`)).body;
    expect(recap).toMatch(/\*\*Into the mill\*\* was played over 1 minute by gamemaster/);
    expect(recap).toMatch(/\[\[Clear the mill\]\] was completed/);
    expect(recap).toMatch(/Find the miller/);
    expect(recap).toMatch(/## The fight/);
    expect(recap).toMatch(/Most damage dealt: Vex \(\d+\)/);
    expect(recap).toMatch(/Wolf went down/);
    expect(recap).toMatch(/Into the treasury: 30 gp/);
    expect(recap).not.toMatch(/secret/i);
  });

  it('reminds once about a session that starts within a day, and again if it is moved', async () => {
    const { gm, player, base } = await table();
    const soon = Date.now() + 5 * 3_600_000;
    const s = (await gm.call('POST', `${base}/sessions`, { title: 'Next week', scheduledAt: soon })).body;
    await gm.call('POST', `${base}/sessions`, { title: 'Far off', scheduledAt: Date.now() + 9 * 24 * 3_600_000 });
    await gm.call('POST', `${base}/sessions/${s.id}/rsvp`, { answer: 'yes' });
    const seq = (await gm.call('GET', base)).body.lastSeq;
    expect(await server.engine.sendReminders()).toBe(1);
    expect(await server.engine.sendReminders()).toBe(0);
    const events = (await player.call('GET', `${base}/events?after=${seq}`)).body;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'session.reminder', payload: { when: 'in about 5 hours', waiting: ['player'] } });
    // The game master's copy of the session keeps its preparation notes: the reminder is not a new copy of it.
    await gm.call('PATCH', `${base}/sessions/${s.id}`, { scheduledAt: soon + 3_600_000 });
    expect(await server.engine.sendReminders()).toBe(1);
  });

  it('sends a Discord webhook messages rather than events', async () => {
    const { gm, base } = await table();
    const got: any[] = [];
    const http = createServer((req, res) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => { got.push(JSON.parse(data)); res.end('ok'); });
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    try {
      const { chatBody } = await import('../src/webhooks.js');
      expect(chatBody('https://discord.com/api/webhooks/1/abc', { type: 'session.recap', payload: { session: { title: 'Into the mill' }, recap: 'They met [[Sister Ro|the sister]] at [[The Mill]].' }, actor: { type: 'user', name: 'gm' } }))
        .toEqual({ content: '📜 **Into the mill**\n\nThey met the sister at The Mill.', allowed_mentions: { parse: [] } });
      expect(chatBody('https://hooks.slack.com/services/x', { type: 'quest.completed', payload: { quest: { name: 'Clear the mill' } } })).toEqual({ text: '✅ Quest completed: **Clear the mill**' });
      expect(chatBody('https://discord.com/api/webhooks/1/abc', { type: 'token.moved', payload: {} })).toBeNull();
      expect(chatBody('https://example.com/hook', { type: 'quest.completed', payload: {} })).toBeUndefined();
      // An ordinary address still gets the signed event.
      const port = (http.address() as any).port;
      await gm.call('POST', `${base}/webhooks`, { name: 'Bot', url: `http://127.0.0.1:${port}/hook`, events: ['quest.*'] });
      const quest = (await gm.call('POST', `${base}/entities`, { name: 'Clear the mill', kind: 'quest', visibility: 'party' })).body;
      await gm.call('POST', `${base}/quests/${quest.id}/status`, { status: 'done', reward: false });
      for (let i = 0; i < 50 && !got.length; i++) await new Promise((r) => setTimeout(r, 20));
      expect(got[0]).toMatchObject({ type: 'quest.completed', payload: { quest: { name: 'Clear the mill' } } });
    } finally {
      http.close();
    }
  });
});

describe('seeing the campaign as players do', () => {
  it('gives a game master the players\' view when asked, and changes nothing for anyone else', async () => {
    const { gm, player, base, map } = await table();
    await gm.call('POST', `${base}/entities`, { name: 'The traitor', kind: 'note' });
    await gm.call('POST', `${base}/tokens`, { mapId: map.id, label: 'Lurker', x: 1, y: 1, hidden: true });
    await gm.call('POST', `${base}/roll`, { expr: '1d20', secret: true });
    const own = (await gm.call('GET', base)).body;
    const seen = (await gm.call('GET', `${base}?as=player`)).body;
    expect([own.role, own.entities.length, own.tokens.length]).toEqual(['gm', 1, 1]);
    expect([seen.role, seen.entities.length, seen.tokens.length]).toEqual(['spectator', 0, 0]);
    expect(seen.log.filter((e: any) => e.type === 'dice.rolled')).toEqual([]);
    expect((await gm.call('GET', `${base}/events?as=player`)).body.some((e: any) => e.type === 'dice.rolled')).toBe(false);
    expect((await player.call('GET', `${base}?as=player`)).body.role).toBe('player');
  });
});

describe('conditions that end by themselves', () => {
  it('counts rounds down, ends the condition, and watches concentration', async () => {
    const { gm, base } = await table();
    const a = (await gm.call('POST', `${base}/entities`, { name: 'Vex', kind: 'character', visibility: 'party', data: { hp: 20, hp_max: 20, conditions: ['poisoned', 'prone', 'concentrating'], condition_rounds: { poisoned: 2 } } })).body;
    const b = (await gm.call('POST', `${base}/entities`, { name: 'Wolf', kind: 'monster', visibility: 'party', data: { hp: 6 } })).body;
    await gm.call('POST', `${base}/combat/start`, { combatants: [{ name: 'Vex', entityId: a.id, initiative: 15 }, { name: 'Wolf', entityId: b.id, initiative: 9 }] });
    const data = async () => (await gm.call('GET', `${base}/entities/${a.id}`)).body.data;
    const chat = async () => (await gm.call('GET', base)).body.log.filter((e: any) => e.type === 'chat.message').map((e: any) => e.payload.text);
    await gm.call('POST', `${base}/combat/next`);
    expect((await data()).condition_rounds).toEqual({ poisoned: 2 }); // same round still
    await gm.call('POST', `${base}/combat/next`);
    expect(await data()).toMatchObject({ conditions: ['poisoned', 'prone', 'concentrating'], condition_rounds: { poisoned: 1 } });
    await gm.call('POST', `${base}/combat/next`);
    await gm.call('POST', `${base}/combat/next`);
    expect(await data()).toMatchObject({ conditions: ['prone', 'concentrating'], condition_rounds: {} });
    expect(await chat()).toContain('Vex is no longer poisoned.');

    await gm.call('POST', `${base}/damage`, { target: a.id, amount: 7 });
    expect((await chat()).at(-1)).toMatch(/Vex is concentrating and took 7 damage. Keeping it takes a save against 10/);
    await gm.call('POST', `${base}/damage`, { target: a.id, amount: 40 });
    expect((await data()).conditions).toEqual(['prone']);
    expect((await chat()).at(-1)).toBe('Vex goes down and loses concentration.');
  });
});
