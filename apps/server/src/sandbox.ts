import { transformSync } from 'esbuild';
import { newQuickJSAsyncWASMModule, shouldInterruptAfterDeadline, type QuickJSAsyncWASMModule } from 'quickjs-emscripten';

/**
 * Campaign scripts run inside QuickJS compiled to WebAssembly. A script gets no Node APIs, no
 * network and no filesystem: its only way out is the single `__host(op, json)` function, which
 * the runner maps onto permission-checked engine commands. Every run has a time and memory limit.
 *
 * The host side is asynchronous (it talks to the database) but scripts are not: the asyncify build
 * of QuickJS suspends the whole VM while a host call is awaited, so `entities.get(id)` simply
 * returns a value. Only one VM can be suspended at a time, so runs are queued one after another.
 */

let quickjs: QuickJSAsyncWASMModule | null = null;
let queue: Promise<unknown> = Promise.resolve();
export async function initSandbox() {
  quickjs ??= await newQuickJSAsyncWASMModule();
}

export const LIMITS = { timeoutMs: 1000, memoryBytes: 32 * 1024 * 1024, stackBytes: 512 * 1024 };

/** Builds the script-facing API on top of `__host`. Runs inside the sandbox. */
const PRELUDE = `
(() => {
  const subs = [], cmds = {};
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
    combat: {
      get: () => call('combat.get'),
      start: (combatants) => call('combat.start', { combatants }),
      update: (combatants) => call('combat.update', { combatants }),
      next: () => call('combat.next'),
      end: () => call('combat.end'),
    },
    state: { get: (key) => call('state.get', { key }), set: (key, value) => call('state.set', { key, value }) },
  };
  Object.assign(globalThis, api);
  globalThis.console = { log: api.log, info: api.log, warn: api.log, error: api.log };
  globalThis.__meta = () => JSON.stringify({ subscriptions: [...new Set(subs.map((s) => s[0]))], commands: Object.keys(cmds) });
  globalThis.__dispatch = (kind, name, json) => {
    const p = JSON.parse(json);
    if (kind === 'command') {
      if (!cmds[name]) throw new Error('This script has no command "' + name + '"');
      cmds[name](p.args, p.ctx);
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
  kind: 'event' | 'command';
  name: string;
  payload: unknown;
}

export interface RunResult {
  subscriptions: string[];
  commands: string[];
  error: string | null;
}

/**
 * Evaluates a script in a fresh VM, then optionally dispatches one event or command to it.
 * With no invocation this only discovers what the script registers, and `host` is never called.
 */
export type Host = (op: string, args: any) => unknown | Promise<unknown>;

export function runScript(js: string, host: Host, invocation?: Invocation, timeoutMs = LIMITS.timeoutMs): Promise<RunResult> {
  const run = queue.then(() => runExclusive(js, host, invocation, timeoutMs));
  queue = run.catch(() => {});
  return run;
}

async function runExclusive(js: string, host: Host, invocation: Invocation | undefined, timeoutMs: number): Promise<RunResult> {
  if (!quickjs) throw new Error('initSandbox() has not been called');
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
        const value = await host(vm.getString(opHandle), JSON.parse(vm.getString(argsHandle)));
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
      await evaluate(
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
