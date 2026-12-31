import { AsyncLocalStorage } from 'node:async_hooks';
import { transformSync } from 'esbuild';
import { newQuickJSAsyncWASMModule, shouldInterruptAfterDeadline, type QuickJSAsyncWASMModule } from 'quickjs-emscripten';

/**
 * Campaign scripts run inside QuickJS compiled to WebAssembly. A script gets no Node APIs, no
 * network and no filesystem: its only way out is the single `__host(op, json)` function, which
 * the runner maps onto permission-checked engine commands. Every run has a time and memory limit.
 *
 * The host side is asynchronous (it talks to the database) but scripts are not: the asyncify build
 * of QuickJS suspends the whole VM while a host call is awaited, so `entities.get(id)` simply
 * returns a value. Only one VM can be suspended at a time in one copy of QuickJS, so runs are
 * queued one after another.
 *
 * Sometimes a script has to run while another is suspended: a script deals damage, and the
 * handlers that change damage must answer before that call returns. Such a run cannot wait in the
 * same queue, since the script at the head of it is waiting for the answer. So each level of
 * nesting has its own copy of QuickJS and its own queue, made the first time it is needed.
 */

interface Lane { quickjs: QuickJSAsyncWASMModule; queue: Promise<unknown> }
const lanes: Lane[] = [];
/** How many scripts deep the current host call is. Unset outside any script. */
const nesting = new AsyncLocalStorage<number>();
export const MAX_NESTING = 3;
async function lane(depth: number): Promise<Lane> {
  return (lanes[depth] ??= { quickjs: await newQuickJSAsyncWASMModule(), queue: Promise.resolve() });
}
export async function initSandbox() {
  await lane(0);
}

export const LIMITS = { timeoutMs: 1000, memoryBytes: 32 * 1024 * 1024, stackBytes: 512 * 1024 };

/** Builds the script-facing API on top of `__host`. Runs inside the sandbox. */
const PRELUDE = `
(() => {
  const subs = [], cmds = {}, filters = [], rules = [];
  const host = globalThis.__host;
  delete globalThis.__host;
  const call = (op, args) => {
    const r = JSON.parse(host(op, JSON.stringify(args === undefined ? null : args)));
    if (r.error) throw new Error(r.error);
    return r.value;
  };
  const text = (a) => a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? String(x) : JSON.stringify(x))).join(' ');
  const matches = (pattern, type) => pattern === '*' || pattern === type || (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)));
  const api = {
    on: (type, fn) => { subs.push([String(type), fn]); },
    command: (name, fn) => { cmds[String(name).toLowerCase()] = fn; },
    // damage(fn, { item: 'Ember ward' }): runs before a hit lands, and may change it.
    damage: (fn, options) => { if (typeof fn === 'function') filters.push([fn, options || {}]); },
    // rule('roll', (r) => r.add(1, 'Bless'), { entity: 'Vex' }): runs before something is settled, and may change or stop it.
    rule: (name, fn, options) => {
      if (!['roll', 'initiative', 'move', 'rest', 'levelup'].includes(String(name))) throw new Error('There is no rule "' + name + '". The rules are roll, initiative, move, rest and levelup.');
      if (typeof fn === 'function') rules.push([String(name), fn, options || {}]);
    },
    // area('Boss room', { enter(e) {}, leave(e) {}, click(e) {} }): runs when a token walks in or out of that area, or someone clicks it.
    area: (name, handlers) => {
      const wanted = String(name).toLowerCase();
      const types = { enter: 'area.entered', leave: 'area.left', click: 'area.clicked' };
      for (const key of Object.keys(types)) {
        const fn = handlers && handlers[key];
        if (typeof fn !== 'function') continue;
        subs.push([types[key], (e) => { const a = e.payload.area; if (a.name.toLowerCase() === wanted || a.id === name) fn(e); }]);
      }
    },
    // ability('Fireball', fn, { entity: 'Nyx' }): runs when that ability is used, by that sheet (name or id) or by anyone.
    ability: (name, fn, options) => {
      const wanted = String(name).toLowerCase();
      const who = options && options.entity ? String(options.entity).toLowerCase() : null;
      subs.push(['ability.used', (e) => {
        const p = e.payload;
        if (p.ability.name.toLowerCase() !== wanted) return;
        if (who && !(p.entity && (p.entity.id.toLowerCase() === who || p.entity.name.toLowerCase() === who))) return;
        fn(e);
      }]);
    },
    log: (...a) => call('log', text(a)),
    roll: (expr, opts) => call('roll', { expr, opts }),
    chat: { send: (t) => call('chat.send', { text: String(t) }), whisperGm: (t) => call('chat.send', { text: String(t), gmOnly: true }) },
    campaign: { get: () => call('campaign.get'), members: () => call('campaign.members'), setActiveMap: (id) => call('campaign.setActiveMap', { id }), me: () => call('me') },
    templates: { list: () => call('templates.list') },
    entities: {
      list: (kind) => call('entities.list', { kind }),
      get: (id) => call('entities.get', { id }),
      find: (name) => call('entities.list', {}).find((e) => e.name.toLowerCase() === String(name).toLowerCase()) || null,
      create: (input) => call('entities.create', input),
      update: (id, patch) => call('entities.update', { id, patch }),
      remove: (id) => call('entities.remove', { id }),
      use: (id, ability, options) => call('entities.use', { id, ability, options }),
      plan: (id, path, picks) => call('entities.plan', { id, path, picks }),
      levelUp: (id, path, options) => call('entities.levelUp', { id, path, options }),
      rest: (id, kind) => call('entities.rest', { id, kind: kind || 'long' }),
    },
    tiles: { list: () => call('tiles.list') },
    animations: {
      list: () => call('animations.list'),
      play: (animation, options) => call('animations.play', { animation, options }),
      length: (animation) => call('animations.length', { animation }),
    },
    compendium: {
      search: (query, options) => call('compendium.search', Object.assign({ query }, options || {})),
      get: (id) => call('compendium.get', { id }),
      find: (name, kind) => {
        const hit = call('compendium.search', { query: name, kind, limit: 20 }).find((e) => e.name.toLowerCase() === String(name).toLowerCase());
        return hit ? call('compendium.get', { id: hit.id }) : null;
      },
      add: (id, overrides) => call('compendium.add', { id, overrides }),
    },
    maps: {
      list: () => call('maps.list'),
      get: (id) => call('maps.get', { id }),
      active: () => call('maps.active'),
      create: (input) => call('maps.create', input),
      update: (id, patch) => call('maps.update', { id, patch }),
      reveal: (id, cells) => call('maps.cells', { id, layer: 'revealed', cells, on: true }),
      hide: (id, cells) => call('maps.cells', { id, layer: 'revealed', cells, on: false }),
      addWalls: (id, cells) => call('maps.cells', { id, layer: 'walls', cells, on: true }),
      removeWalls: (id, cells) => call('maps.cells', { id, layer: 'walls', cells, on: false }),
      addThinWalls: (id, edges) => call('maps.edges', { id, edges, on: true }),
      removeThinWalls: (id, edges) => call('maps.edges', { id, edges, on: false }),
      remove: (id) => call('maps.remove', { id }),
      setTiles: (id, cells, tile) => call('maps.tiles', { id, cells, tile: tile === undefined ? null : tile }),
      areas: (id) => call('maps.areas', { id }),
      area: (id, name) => call('maps.areas', { id }).find((a) => a.id === name || a.name.toLowerCase() === String(name).toLowerCase()) || null,
      addArea: (id, area) => call('maps.saveArea', { id, area }),
      updateArea: (id, ref, area) => call('maps.saveArea', { id, ref, area }),
      removeArea: (id, ref) => call('maps.removeArea', { id, ref }),
      resetArea: (id, ref) => call('maps.resetArea', { id, ref }),
      clickArea: (id, ref) => call('maps.clickArea', { id, ref }),
      draw: (id, drawing) => call('maps.draw', { id, drawing }),
      erase: (id, drawingId) => call('maps.erase', { id, drawingId }),
      distance: (id, from, to) => call('maps.distance', { id, from, to }),
      lineOfSight: (id, from, to) => call('maps.lineOfSight', { id, from, to }),
    },
    tokens: {
      list: (mapId) => call('tokens.list', { mapId }),
      get: (id) => call('tokens.get', { id }),
      at: (mapId, x, y) => call('tokens.list', { mapId }).filter((t) => x >= t.x && x < t.x + t.size && y >= t.y && y < t.y + t.size),
      create: (input) => call('tokens.create', input),
      update: (id, patch) => call('tokens.update', { id, patch }),
      move: (id, x, y) => call('tokens.update', { id, patch: { x, y } }),
      remove: (id) => call('tokens.remove', { id }),
    },
    calendar: {
      now: () => call('calendar.now'),
      advance: (amount) => call('calendar.advance', { amount }),
      set: (time) => call('calendar.set', { time }),
    },
    audio: {
      tracks: () => call('audio.tracks'),
      current: () => call('audio.current'),
      play: (track, options) => call('audio.play', { track, options }),
      effect: (track, options) => call('audio.effect', { track, options }),
      stop: (options) => call('audio.stop', { options }),
      ambience: (options) => call('audio.ambience', { options }),
    },
    sessions: {
      list: () => call('sessions.list'),
      current: () => call('sessions.list').find((s) => s.status === 'running') || null,
    },
    quests: {
      list: () => call('quests.list'),
      objective: (quest, objective, done) => call('quests.objective', { quest, objective, done: done !== false }),
      complete: (quest, options) => call('quests.status', { quest, status: 'done', reward: !(options && options.reward === false) }),
      fail: (quest) => call('quests.status', { quest, status: 'failed' }),
      reopen: (quest) => call('quests.status', { quest, status: 'open' }),
    },
    party: {
      rest: (kind) => call('party.rest', { kind: kind || 'long' }),
      xp: (amount, options) => call('party.xp', { amount, options }),
      milestone: (level) => call('party.milestone', { level }),
      progression: () => call('party.progression'),
      treasury: () => call('party.treasury'),
      loot: (loot) => call('party.loot', loot),
      split: () => call('party.split'),
      give: (item, to) => call('party.give', { item, to }),
    },
    tables: { roll: (sheet, index) => call('tables.roll', { sheet, index }) },
    encounter: {
      start: (monsters, options) => call('encounter.start', { monsters, options }),
      clear: () => call('encounter.clear'),
    },
    combat: {
      get: () => call('combat.get'),
      start: (combatants, options) => call('combat.start', { combatants, roll: !!(options && options.roll) }),
      update: (combatants) => call('combat.update', { combatants }),
      next: () => call('combat.next'),
      end: () => call('combat.end'),
      damage: (target, amount, options) => call('combat.damage', { target, amount, options, heal: false }),
      heal: (target, amount, options) => call('combat.damage', { target, amount, options, heal: true }),
      rules: () => call('combat.rules'),
    },
    state: { get: (key) => call('state.get', { key }), set: (key, value) => call('state.set', { key, value }) },
    // What the game master chose for this script's mod. Null in a script that is not part of one.
    settings: { get: (key) => call('settings.get', { key }) },
    // The panels this script's mod declared. Content is { title, body, buttons } or just Markdown text.
    panels: {
      set: (id, content, options) => call('panels.set', { id, content, sheet: options && options.sheet }),
      clear: (id, options) => call('panels.set', { id, content: null, sheet: options && options.sheet }),
    },
  };
  Object.assign(globalThis, api);
  globalThis.console = { log: api.log, info: api.log, warn: api.log, error: api.log };
  globalThis.__meta = () => JSON.stringify({ subscriptions: [...new Set(subs.map((s) => s[0]).concat(filters.length ? ['damage.incoming'] : [], rules.map((r) => 'rule.' + r[0])))], commands: Object.keys(cmds) });
  // Offers a hit to each damage handler it concerns, in the order they were written, and returns what is left of it.
  const filterHit = (hit) => {
    const lower = (v) => String(v).toLowerCase();
    const notes = [];
    let amount = Number(hit.amount) || 0;
    for (const [fn, o] of filters) {
      // A handler is for damage unless it says otherwise: { heal: true } for healing, { heal: 'both' } for either.
      if (o.heal === 'both' ? false : !!o.heal !== !!hit.heal) continue;
      const dealt = o.when === 'dealt';
      const who = dealt ? hit.source : hit.target;
      const items = (dealt ? hit.sourceItems : hit.items) || [];
      if (o.item && !items.some((name) => lower(name) === lower(o.item))) continue;
      if (o.entity && !(who && (who.id === o.entity || lower(who.name) === lower(o.entity)))) continue;
      if (o.type && lower(hit.type) !== lower(o.type)) continue;
      const label = (reason) => String(reason || o.item || '');
      const change = (to, reason) => {
        to = Number(to);
        if (!Number.isFinite(to)) throw new Error('A hit must come to a number');
        to = Math.max(0, to);
        if (to !== amount || reason) notes.push({ text: label(reason), from: amount, to });
        amount = to;
      };
      const seen = notes.length;
      const view = {
        target: hit.target, source: hit.source, type: hit.type, heal: !!hit.heal, ability: hit.ability, original: hit.original,
        items: hit.items, sourceItems: hit.sourceItems, magical: !!hit.magical,
        get amount() { return amount; },
        set amount(v) { change(v, ''); },
        reduce: (n, reason) => change(amount - Number(n), reason),
        add: (n, reason) => change(amount + Number(n), reason),
        multiply: (f, reason) => change(amount * Number(f), reason),
        set: (n, reason) => change(n, reason),
        cancel: (reason) => change(0, reason),
      };
      fn(view);
      // Several changes by one handler read better as one line in the log.
      if (notes.length - seen > 1) notes.splice(seen, notes.length - seen, { text: notes[notes.length - 1].text || notes[seen].text, from: notes[seen].from, to: amount });
    }
    return JSON.stringify({ amount, notes });
  };
  // Offers something about to happen to each rule written for it, and returns what they made of it.
  const applyRules = (name, p) => {
    const lower = (v) => String(v).toLowerCase();
    const notes = [];
    let value = typeof p.value === 'number' ? p.value : null, to = p.to || null, stopped = null;
    for (const [rule, fn, o] of rules) {
      if (rule !== name || stopped !== null) continue;
      if (o.item && !(p.items || []).some((n) => lower(n) === lower(o.item))) continue;
      if (o.entity && !(p.sheet && (p.sheet.id === o.entity || lower(p.sheet.name) === lower(o.entity)))) continue;
      if (o.label && !lower(p.label || '').includes(lower(o.label))) continue;
      const change = (next, reason) => {
        if (value === null) throw new Error('There is no number to change in a "' + name + '" rule');
        next = Number(next);
        if (!Number.isFinite(next)) throw new Error('A rule must leave a number');
        if (next !== value || reason) notes.push({ text: String(reason || o.item || ''), from: value, to: next });
        value = next;
      };
      fn({
        ...p,
        get value() { return value; },
        set value(v) { change(v, ''); },
        get to() { return to; },
        add: (n, reason) => change(value + Number(n), reason),
        set: (n, reason) => change(n, reason),
        multiply: (f, reason) => change(Math.floor(value * Number(f)), reason),
        redirect: (x, y) => {
          if (!to) throw new Error('Only a "move" rule can send something elsewhere');
          to = { x: Math.floor(Number(x)), y: Math.floor(Number(y)) };
        },
        cancel: (reason) => { stopped = String(reason || o.item || 'A rule of this campaign does not allow that').slice(0, 200); },
      });
    }
    return JSON.stringify({ value, to, stopped, notes });
  };
  globalThis.__dispatch = (kind, name, json) => {
    const p = JSON.parse(json);
    if (kind === 'command') {
      if (!cmds[name]) throw new Error('This script has no command "' + name + '"');
      cmds[name](p.args, p.ctx);
    } else if (kind === 'filter') {
      return name === 'damage' ? filterHit(p) : applyRules(name, p);
    } else {
      for (const [pattern, fn] of subs) if (matches(pattern, name)) fn(p);
    }
  };
})();
`;

/** TypeScript in, plain JavaScript out. Types are stripped, not checked. */
export function compile(source: string): string {
  // A bare "export {};" is how TypeScript files opt out of sharing a global scope; it is harmless, so drop it.
  const body = source.replace(/^\s*export\s*\{\s*\}\s*;?\s*$/gm, '');
  if (/^\s*(import|export)\s/m.test(body)) throw new Error('Scripts cannot use import or export. The campaign API is available as globals.');
  return transformSync(body, { loader: 'ts', target: 'es2020' }).code;
}

export interface Invocation {
  kind: 'event' | 'command' | 'filter';
  name: string;
  payload: unknown;
}

export interface RunResult {
  subscriptions: string[];
  commands: string[];
  error: string | null;
  /** What a filter run answered, as JSON. */
  output?: string;
}

/**
 * Evaluates a script in a fresh VM, then optionally dispatches one event or command to it.
 * With no invocation this only discovers what the script registers, and `host` is never called.
 */
export type Host = (op: string, args: any) => unknown | Promise<unknown>;

export function runScript(js: string, host: Host, invocation?: Invocation, timeoutMs = LIMITS.timeoutMs): Promise<RunResult> {
  const depth = nesting.getStore() ?? 0;
  if (depth >= MAX_NESTING) return Promise.resolve({ subscriptions: [], commands: [], error: `Scripts called each other more than ${MAX_NESTING} levels deep` });
  const run = lane(depth).then((l) => {
    const next = l.queue.then(() => runExclusive(l.quickjs, depth, js, host, invocation, timeoutMs));
    l.queue = next.catch(() => {});
    return next;
  });
  return run;
}

async function runExclusive(quickjs: QuickJSAsyncWASMModule, depth: number, js: string, host: Host, invocation: Invocation | undefined, timeoutMs: number): Promise<RunResult> {
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(LIMITS.memoryBytes);
  runtime.setMaxStackSize(LIMITS.stackBytes);
  // Time spent waiting on the database does not count against the script.
  let budget = timeoutMs;
  let resumedAt = Date.now();
  runtime.setInterruptHandler(() => Date.now() - resumedAt > budget);
  const vm = runtime.newContext();
  const result: RunResult = { subscriptions: [], commands: [], error: null };

  const evaluate = async (code: string, file: string): Promise<string | undefined> => {
    const r = await vm.evalCodeAsync(code, file);
    if (r.error) {
      const err = vm.dump(r.error);
      r.error.dispose();
      const message = typeof err === 'object' && err ? `${err.name ?? 'Error'}: ${err.message ?? ''}` : String(err);
      throw new Error(/interrupted/i.test(message) ? `Stopped after running longer than ${timeoutMs} ms` : message);
    }
    const value = vm.dump(r.value);
    r.value.dispose();
    return typeof value === 'string' ? value : undefined;
  };

  try {
    const hostFn = vm.newAsyncifiedFunction('__host', async (opHandle, argsHandle) => {
      let reply: string;
      budget -= Date.now() - resumedAt;
      try {
        // Anything the host starts from here knows it is one script deep, so a script it runs takes the next lane.
        const op = vm.getString(opHandle), args = JSON.parse(vm.getString(argsHandle));
        const value = await nesting.run(depth + 1, () => host(op, args));
        reply = JSON.stringify({ value: value === undefined ? null : value });
      } catch (err) {
        reply = JSON.stringify({ error: (err as Error).message || 'Host call failed' });
      }
      resumedAt = Date.now();
      return vm.newString(reply);
    });
    vm.setProp(vm.global, '__host', hostFn);
    hostFn.dispose();

    await evaluate(PRELUDE, 'prelude.js');
    await evaluate(js, 'script.ts');
    Object.assign(result, JSON.parse((await evaluate('__meta()', 'meta.js')) ?? '{}'));
    if (invocation) {
      result.output = await evaluate(
        `__dispatch(${JSON.stringify(invocation.kind)}, ${JSON.stringify(invocation.name)}, ${JSON.stringify(JSON.stringify(invocation.payload ?? null))})`,
        'dispatch.js',
      );
      runtime.executePendingJobs();
    }
  } catch (err) {
    result.error = (err as Error).message;
  } finally {
    vm.dispose();
    runtime.dispose();
  }
  return result;
}
