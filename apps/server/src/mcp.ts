import type { FastifyInstance, FastifyRequest } from 'fastify';
import { gameDate, party, questOf, questProgress, vitals } from '@campaign-forge/core';
import type { User } from '@campaign-forge/core';
import type { Auth } from './auth.js';
import type { Compendium } from './compendium.js';
import type { Ctx, Engine } from './engine.js';
import { HttpError } from './util.js';

/**
 * The campaign as tools for an AI assistant, over the Model Context Protocol (streamable HTTP,
 * without sessions: every request stands alone). An assistant connects with one of a person's API
 * keys and can then do what that person can do and nothing more: a player's key cannot read a
 * hidden sheet, because every tool goes through the same engine and the same checks as the app.
 */

const PROTOCOL = '2025-06-18';
type Args = Record<string, any>;
interface Tool {
  name: string;
  description: string;
  /** JSON Schema properties, and which are required. Every campaign tool also takes `campaign`. */
  props: Record<string, object>;
  required?: string[];
  /** Tools that change nothing say so, so a client can run them without asking. */
  readOnly?: boolean;
  /** Runs inside the campaign's lock with the caller's role resolved. */
  run?: (ctx: Ctx, a: Args, user: User) => Promise<unknown>;
  /** For tools that are not about one campaign. */
  global?: (user: User, a: Args) => Promise<unknown>;
}

const S = { type: 'string' } as const;
const N = { type: 'number' } as const;
const B = { type: 'boolean' } as const;
const text = (description: string) => ({ ...S, description });

export function registerMcp(app: FastifyInstance, deps: { engine: Engine; auth: Auth; compendium: Compendium }) {
  const { engine, auth, compendium } = deps;

  /** A sheet by id, or by name when the name is not shared. */
  const sheet = async (ctx: Ctx, ref: unknown) => {
    const all = await engine.listEntities(ctx);
    const key = String(ref ?? '').trim();
    const hit = all.find((e) => e.id === key) ?? all.filter((e) => e.name.toLowerCase() === key.toLowerCase());
    if (Array.isArray(hit)) {
      if (hit.length === 1) return hit[0]!;
      throw new HttpError(hit.length ? 400 : 404, hit.length ? `${hit.length} sheets are called "${key}". Use the id of the one you mean.` : `There is no sheet "${key}". search_sheets lists what there is.`);
    }
    return hit;
  };
  const brief = (e: { id: string; name: string; kind: string; visibility: string; ownerId: string | null }) => ({ id: e.id, name: e.name, kind: e.kind, visibility: e.visibility, ownerId: e.ownerId });

  const tools: Tool[] = [
    { name: 'list_campaigns', description: 'The campaigns this person belongs to, with their role in each. Start here: every other tool needs a campaign id.', props: {}, readOnly: true,
      global: (user) => engine.listCampaigns(user) },
    { name: 'campaign_overview', description: 'Where a campaign stands: who plays, the party\'s characters with level and hit points, open quests, the fight in progress, the map on the table, the in-game date and the sessions coming up.', props: {}, readOnly: true,
      run: async (ctx, _a, user) => {
        const snap = await engine.snapshot(ctx, user);
        const { seats, companions } = party(snap);
        const character = (e: (typeof snap.entities)[number], player?: string) => ({ id: e.id, name: e.name, player, ...vitals(e) });
        const map = snap.maps.find((m) => m.id === snap.campaign.activeMapId);
        return {
          campaign: { id: snap.campaign.id, name: snap.campaign.name, system: snap.campaign.system, description: snap.campaign.description },
          yourRole: snap.role,
          members: snap.members.map((m) => ({ username: m.username, role: m.role })),
          party: [...seats.flatMap((s) => s.sheets.map((e) => character(e, s.member.username))), ...companions.map((e) => character(e))],
          levels: { mode: snap.campaign.progression.mode, partyLevel: snap.campaign.progression.partyLevel },
          quests: snap.entities.filter((e) => e.kind === 'quest').map((e) => ({ id: e.id, name: e.name, visibility: e.visibility, status: questOf(e.data).status, progress: questProgress(questOf(e.data)), next: questOf(e.data).objectives.find((o) => !o.done)?.text ?? null })),
          fight: snap.combat.active ? { round: snap.combat.round, order: snap.combat.combatants.map((c) => ({ name: c.name, initiative: c.initiative, turn: c.id === snap.combat.currentId })) } : null,
          map: map ? { id: map.id, name: map.name, cols: map.cols, rows: map.rows, tokens: snap.tokens.filter((t) => t.mapId === map.id).length } : null,
          date: gameDate(snap.campaign.calendar, snap.campaign.time).text,
          sessions: snap.sessions.filter((s) => s.status !== 'done').map((s) => ({ id: s.id, title: s.title, status: s.status, scheduledAt: s.scheduledAt ? new Date(s.scheduledAt).toISOString() : null })),
          sheetKinds: Object.entries(snap.entities.reduce<Record<string, number>>((n, e) => ({ ...n, [e.kind]: (n[e.kind] ?? 0) + 1 }), {})).map(([kind, count]) => ({ kind, count })),
        };
      } },
    { name: 'search_sheets', description: 'Find sheets (characters, monsters, places, notes, quests, items: everything in a campaign is a sheet) by part of a name, a kind, or words in their notes and fields.', props: { query: text('Words to look for in names and notes. Omit to list everything of a kind.'), kind: text('Such as character, monster, note, quest, item.') }, readOnly: true,
      run: async (ctx, a) => {
        const q = String(a.query ?? '').toLowerCase().trim();
        const all = await engine.listEntities(ctx, a.kind ? String(a.kind).toLowerCase() : undefined);
        const named = all.filter((e) => !q || e.name.toLowerCase().includes(q));
        const inNotes = q ? all.filter((e) => !named.includes(e) && (e.body.toLowerCase().includes(q) || JSON.stringify(e.data).toLowerCase().includes(q))) : [];
        return { sheets: [...named, ...inNotes].slice(0, 100).map(brief), total: named.length + inNotes.length };
      } },
    { name: 'read_sheet', description: 'One sheet in full: its fields, its notes (Markdown, with [[links]] to other sheets) and, for a game master, its secrets.', props: { sheet: text('The sheet\'s id or its exact name.') }, required: ['sheet'], readOnly: true,
      run: async (ctx, a) => sheet(ctx, a.sheet) },
    { name: 'create_sheet', description: 'Add a sheet. Players own what they create; a game master\'s new sheet is hidden from players unless visibility is "party".', props: { name: S, kind: text('Such as character, monster, note, quest, item. Defaults to note.'), data: { type: 'object', description: 'Fields, such as { "hp": 12 }.' }, body: text('Notes in Markdown. [[Another sheet]] links to it.'), visibility: { enum: ['gm', 'party'] } }, required: ['name'],
      run: async (ctx, a) => engine.createEntity(ctx, { name: a.name, kind: a.kind ?? 'note', data: a.data ?? {}, body: a.body ?? '', visibility: a.visibility }) },
    { name: 'update_sheet', description: 'Change a sheet. Fields in data are merged into what is there (send null to remove one); body replaces the notes.', props: { sheet: text('Id or exact name.'), name: S, data: { type: 'object' }, body: S, visibility: { enum: ['gm', 'party'] } }, required: ['sheet'],
      run: async (ctx, a) => {
        const patch: Args = {};
        for (const k of ['name', 'data', 'body', 'visibility']) if (a[k] !== undefined) patch[k] = a[k];
        return engine.updateEntity(ctx, (await sheet(ctx, a.sheet)).id, patch);
      } },
    { name: 'roll_dice', description: 'Roll dice in the campaign, where everyone sees the result in the log. Expressions such as 2d6+3, 1d20+@str (with a sheet), 4d6kh3.', props: { expr: S, label: text('What the roll is for.'), sheet: text('A sheet whose number fields the expression may use as @name.'), secret: { ...B, description: 'Only the roller and the game master see it.' } }, required: ['expr'],
      run: async (ctx, a) => engine.roll(ctx, a.expr, { label: a.label, secret: a.secret, entityId: a.sheet ? (await sheet(ctx, a.sheet)).id : undefined }) },
    { name: 'send_chat', description: 'Say something in the campaign\'s log. A line starting with ! runs a script command, as it would when typed.', props: { text: S }, required: ['text'],
      run: async (ctx, a) => engine.chat(ctx, a.text) },
    { name: 'recent_events', description: 'What has happened lately, as this person may see it: chat, rolls, damage, moves, quests. Use after to read on from a sequence number.', props: { after: { ...N, description: 'Only events after this sequence number.' }, limit: N, types: { type: 'array', items: S, description: 'Only these event types, such as dice.rolled.' } }, readOnly: true,
      run: async (ctx, a) => {
        const limit = Math.min(Math.max(1, Number(a.limit) || 50), 200);
        const last = await engine.currentSeq(ctx.campaignId);
        const from = a.after === undefined ? Math.max(0, last - 400) : Number(a.after) || 0;
        const types = Array.isArray(a.types) ? new Set(a.types.map(String)) : null;
        const events = (await engine.events(ctx, from, 500)).filter((e) => !types || types.has(e.type));
        return { events: (a.after === undefined ? events.slice(-limit) : events.slice(0, limit)).map((e) => ({ seq: e.seq, type: e.type, by: e.actor.name, at: new Date(e.ts).toISOString(), payload: e.payload })), lastSeq: last };
      } },
    { name: 'map_state', description: 'The map on the table: its size and every token this person can see, with its square and the sheet behind it.', props: { map: text('A map id. Defaults to the map on the table.') }, readOnly: true,
      run: async (ctx, a, user) => {
        const snap = await engine.snapshot(ctx, user);
        const map = snap.maps.find((m) => m.id === (a.map ?? snap.campaign.activeMapId));
        if (!map) throw new HttpError(404, 'There is no map on the table');
        return { map: { id: map.id, name: map.name, cols: map.cols, rows: map.rows, areas: (map.areas ?? []).map((r: any) => ({ name: r.name, x: r.x, y: r.y, w: r.w, h: r.h })) },
          tokens: snap.tokens.filter((t) => t.mapId === map.id).map((t) => ({ id: t.id, label: t.label, x: t.x, y: t.y, size: t.size, hidden: t.hidden, sheet: snap.entities.find((e) => e.id === t.entityId)?.name ?? null })) };
      } },
    { name: 'move_token', description: 'Move a token to a square of its map. Players can move only tokens of their own sheets.', props: { token: text('The token\'s id, from map_state.'), x: N, y: N }, required: ['token', 'x', 'y'],
      run: async (ctx, a) => engine.updateToken(ctx, String(a.token), { x: a.x, y: a.y }) },
    { name: 'deal_damage', description: 'Deal damage or healing to a sheet. The campaign\'s rules and any scripts that change damage apply, and the result is logged.', props: { target: text('Sheet id or exact name.'), amount: N, heal: B, type: text('Such as fire.'), source: text('The sheet dealing it.') }, required: ['target', 'amount'],
      run: async (ctx, a) => engine.dealDamage(ctx, { target: (await sheet(ctx, a.target)).id, amount: a.amount, heal: a.heal, type: a.type, sourceId: a.source ? (await sheet(ctx, a.source)).id : undefined }) },
    { name: 'set_quest_objective', description: 'Tick or untick one objective of a quest. Game masters only.', props: { quest: text('Quest id or exact name.'), objective: text('The objective\'s text, or its number from 0.'), done: B }, required: ['quest', 'objective'],
      run: async (ctx, a) => engine.progress.objective(ctx, (await sheet(ctx, a.quest)).id, { ...(/^\d+$/.test(String(a.objective)) ? { index: Number(a.objective) } : { text: String(a.objective) }), done: a.done !== false }) },
    { name: 'set_quest_status', description: 'Complete, fail or reopen a quest. Completing pays its experience to the party and its coins to the treasury. Game masters only.', props: { quest: S, status: { enum: ['open', 'done', 'failed'] }, reward: { ...B, description: 'False to complete without paying out.' } }, required: ['quest', 'status'],
      run: async (ctx, a) => engine.progress.questStatus(ctx, (await sheet(ctx, a.quest)).id, { status: a.status, reward: a.reward }) },
    { name: 'add_loot', description: 'Put coins or finds in the party\'s treasury.', props: { coins: { type: 'object', description: 'Such as { "gp": 40 }. Negative amounts spend.' }, items: { type: 'array', items: S }, note: S },
      run: async (ctx, a) => engine.progress.loot(ctx, { coins: a.coins, items: a.items, note: a.note }) },
    { name: 'level_up_plan', description: 'What the next level of a path (a class, say) would give a character, and which choices are still open. Changes nothing.', props: { sheet: S, path: text('The path\'s name, such as Fighter.'), picks: { type: 'object', description: 'Choices made so far, by choice id.' } }, required: ['sheet', 'path'], readOnly: true,
      run: async (ctx, a) => engine.progress.plan(ctx, (await sheet(ctx, a.sheet)).id, { path: a.path, picks: a.picks }) },
    { name: 'list_sessions', description: 'The campaign\'s sessions: planned, running and played, with recaps.', props: {}, readOnly: true,
      run: async (ctx) => engine.listSessions(ctx) },
    { name: 'draft_recap', description: 'A factual draft of a played session\'s recap, built from the event log: fights, quests, levels, loot, notable rolls. Rewrite it as a story and store it with save_recap. Game masters only.', props: { session: text('Session id, from list_sessions.') }, required: ['session'], readOnly: true,
      run: async (ctx, a) => engine.draftRecap(ctx, String(a.session)) },
    { name: 'save_recap', description: 'Store a session\'s recap, which everyone in the campaign reads. Game masters only.', props: { session: S, recap: text('Markdown. [[Sheet name]] links to a sheet.') }, required: ['session', 'recap'],
      run: async (ctx, a) => engine.updateSession(ctx, String(a.session), { recap: a.recap }) },
    { name: 'search_compendium', description: 'Look up rules content installed on this server: monsters, spells, items, classes. Not tied to a campaign.', props: { query: S, kind: text('Such as monster, spell, item.'), pack: text('A pack id or slug, to search one pack.') }, required: ['query'], readOnly: true,
      global: (_user, a) => compendium.search({ query: a.query, kind: a.kind, packId: a.pack, limit: 25 }) },
    { name: 'read_compendium_entry', description: 'One compendium entry in full.', props: { entry: text('The entry\'s id, from search_compendium.') }, required: ['entry'], readOnly: true,
      global: (_user, a) => compendium.entry(a.entry) },
    { name: 'add_from_compendium', description: 'Copy a compendium entry into a campaign as a sheet, such as a monster ready to fight.', props: { entry: S, name: text('A different name for the copy.') }, required: ['entry'],
      run: async (ctx, a) => compendium.addToCampaign(ctx, String(a.entry), a.name ? { name: a.name } : {}) },
  ];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const listed = tools.map((t) => ({
    name: t.name, description: t.description,
    inputSchema: { type: 'object', properties: { ...(t.run ? { campaign: text('The campaign\'s id, from list_campaigns.') } : {}), ...t.props }, required: [...(t.run ? ['campaign'] : []), ...(t.required ?? [])] },
    annotations: { readOnlyHint: !!t.readOnly },
  }));

  async function call(user: User, name: string, args: Args): Promise<unknown> {
    const tool = byName.get(name);
    if (!tool) throw new HttpError(404, `There is no tool "${name}"`);
    if (tool.global) return tool.global(user, args);
    const campaignId = String(args.campaign ?? '');
    if (!campaignId) throw new HttpError(400, 'Say which campaign: pass "campaign" with an id from list_campaigns');
    return engine.locked(campaignId, async () => tool.run!(await engine.ctxForUser(campaignId, user), args, user));
  }

  async function answer(user: User, msg: any): Promise<object | null> {
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Not a JSON-RPC 2.0 request');
    // A notification wants no answer.
    if (msg.id === undefined) return null;
    switch (msg.method) {
      case 'initialize':
        return reply({
          protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'campaign-forge', version: '1' },
          instructions: `You are connected to Campaign Forge as ${user.username}, and can do what they can do. Call list_campaigns first, then campaign_overview. Everything in a campaign is a sheet; sheets link to each other with [[Name]]. Rolls and chat are seen by everyone at the table.`,
        });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: listed });
      case 'tools/call': {
        try {
          const result = await call(user, String(msg.params?.name ?? ''), (msg.params?.arguments ?? {}) as Args);
          return reply({ content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }) }] });
        } catch (e) {
          // What went wrong is for the assistant to read and act on, so it comes back as a result.
          if (e instanceof HttpError) return reply({ content: [{ type: 'text', text: e.message }], isError: true });
          app.log.error(e);
          return reply({ content: [{ type: 'text', text: 'Something went wrong on the server' }], isError: true });
        }
      }
      default: return fail(-32601, `Unknown method "${msg.method}"`);
    }
  }

  app.post('/mcp', async (req: FastifyRequest, res) => {
    const header = req.headers.authorization;
    const user = await auth.userForToken(header?.startsWith('Bearer ') ? header.slice(7) : undefined);
    if (!user) return res.status(401).header('WWW-Authenticate', 'Bearer').send({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Send an API key as "Authorization: Bearer <key>". Create one under Settings, API keys.' } });
    const body = req.body as any;
    if (Array.isArray(body)) {
      if (body.length > 50) return res.status(400).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Too many messages in one request' } });
      const out: object[] = [];
      for (const m of body) { const r = await answer(user, m); if (r) out.push(r); }
      return out.length ? out : res.status(202).send();
    }
    const out = await answer(user, body);
    return out ?? res.status(202).send();
  });
  // This server never starts a conversation, so there is no stream to open.
  app.get('/mcp', async (_req, res) => res.status(405).header('Allow', 'POST').send({ error: 'This endpoint answers POST requests only' }));
}
