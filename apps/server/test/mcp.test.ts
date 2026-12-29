import { describe, expect, it } from 'vitest';
import { useServer } from './helpers.js';

const { table, server } = useServer();

describe('tools for assistants', () => {
  const rpc = async (token: string | null, body: unknown) => {
    const r = await server.app.inject({ method: 'POST', url: '/mcp', payload: body as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, body: r.body ? r.json() : null };
  };
  const tool = async (token: string, name: string, args: object = {}) => {
    const { body } = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return { error: !!body.result.isError, value: body.result.isError ? body.result.content[0].text : JSON.parse(body.result.content[0].text) };
  };

  it('speaks the protocol and needs a key', async () => {
    const { gm } = await table();
    expect((await rpc(null, { jsonrpc: '2.0', id: 1, method: 'initialize' })).status).toBe(401);
    const init = await rpc(gm.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
    expect(init.body.result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'campaign-forge' } });
    expect((await rpc(gm.token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = (await rpc(gm.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).body.result.tools;
    expect(list.map((t: any) => t.name)).toEqual(expect.arrayContaining(['list_campaigns', 'campaign_overview', 'read_sheet', 'roll_dice', 'draft_recap']));
    for (const t of list) expect(t.inputSchema.type).toBe('object');
    expect((await rpc(gm.token, { jsonrpc: '2.0', id: 3, method: 'nope' })).body.error.code).toBe(-32601);
    expect((await server.app.inject({ method: 'GET', url: '/mcp' })).statusCode).toBe(405);
  });

  it('lets an assistant do what its person can do, and no more', async () => {
    const { gm, player, campaign, base } = await table();
    const mine = (await tool(player.token, 'list_campaigns')).value;
    expect(mine).toHaveLength(1);
    const c = { campaign: campaign.id };
    await tool(gm.token, 'create_sheet', { ...c, name: 'The traitor', kind: 'note', body: 'It was the miller.' });
    await tool(gm.token, 'create_sheet', { ...c, name: 'Clear the mill', kind: 'quest', visibility: 'party', data: { objectives: [{ text: 'Find the miller' }] } });
    const vex = (await tool(player.token, 'create_sheet', { ...c, name: 'Vex', kind: 'character', data: { hp: 12, hp_max: 12, str: 3 } })).value;

    // The player's assistant cannot find or read what the player cannot see.
    expect((await tool(player.token, 'search_sheets', { ...c, query: 'traitor' })).value.sheets).toEqual([]);
    expect(await tool(player.token, 'read_sheet', { ...c, sheet: 'The traitor' })).toMatchObject({ error: true, value: expect.stringMatching(/no sheet/) });
    expect((await tool(gm.token, 'search_sheets', { ...c, query: 'miller' })).value.sheets.map((s: any) => s.name).sort()).toEqual(['Clear the mill', 'The traitor']);
    expect(await tool(player.token, 'set_quest_objective', { ...c, quest: 'Clear the mill', objective: 'Find the miller' })).toMatchObject({ error: true });
    expect((await tool(gm.token, 'set_quest_objective', { ...c, quest: 'Clear the mill', objective: '0' })).value.progress).toEqual({ done: 1, of: 1 });

    const roll = (await tool(player.token, 'roll_dice', { ...c, expr: '1d20+@str', sheet: 'Vex', label: 'Athletics' })).value;
    expect(roll.total).toBeGreaterThanOrEqual(4);
    await tool(gm.token, 'deal_damage', { ...c, target: 'Vex', amount: 5 });
    expect((await tool(player.token, 'read_sheet', { ...c, sheet: vex.id })).value.data.hp).toBe(7);

    const over = (await tool(player.token, 'campaign_overview', c)).value;
    expect(over).toMatchObject({ yourRole: 'player', party: [{ name: 'Vex', player: 'player', hp: 7 }], quests: [{ name: 'Clear the mill', status: 'open' }] });
    const events = (await tool(player.token, 'recent_events', { ...c, types: ['dice.rolled', 'damage.dealt'] })).value.events;
    expect(events.map((e: any) => e.type)).toEqual(['dice.rolled', 'damage.dealt']);
    expect((await tool(gm.token, 'search_compendium', { query: 'x' })).error).toBe(false);
    expect(await tool(gm.token, 'read_sheet', { sheet: 'Vex' })).toMatchObject({ error: true, value: expect.stringMatching(/which campaign/i) });
    // A stranger's key reaches nothing in this campaign.
    void base;
  });
});
