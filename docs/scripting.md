# Scripting

Scripts are TypeScript that runs on the server and reacts to what happens in a campaign. Game
masters write them under **Scripts** in a campaign. They take effect as soon as they are saved.

```ts
// React to an event.
on('turn.started', (e) => {
  if (e.payload.combatant) chat.send(`${e.payload.combatant.name} is up.`);
});

// Provide a chat command. Anyone who can write in the log can type "!heal Nyx 5".
command('heal', (args, ctx) => {
  if (ctx.role !== 'gm') return;
  const target = entities.find(args[0] ?? '');
  if (!target) return chat.whisperGm(`No sheet is called "${args[0]}".`);
  const hp = (target.data.hp as number) + Number(args[1] ?? 1);
  entities.update(target.id, { data: { hp } });
});
```

## Rules of the sandbox

- The API is a set of globals. There is no `import`, `require`, `fetch`, timer, or filesystem.
- Calls are synchronous: `entities.get(id)` returns the entity directly. Do not use `await`.
- The top level of a script may only call `on(...)` and `command(...)`. Everything else belongs
  inside handlers.
- Each handler run starts from a clean slate. Keep anything you need between runs in `state`.
- A run is stopped after 1 second or 32 MB of memory.
- Scripts act with game master permissions and see everything, including secret fields.
- Events caused by a script trigger scripts too, up to 8 levels deep. A script that reacts to its
  own events must have a condition that eventually stops it.
- Types are stripped, not checked, when you save. For checking and completion, write scripts in
  your own editor against [`sdk/campaign-forge.d.ts`](../sdk/campaign-forge.d.ts), as the files in
  [`examples/scripts`](../examples/scripts) do.

Errors and `log(...)` output appear under the editor. A script that fails to compile or load is
marked with an error and does not run until it is fixed.

## Events

`on(type, handler)` accepts an exact type, a prefix such as `'token.*'`, or `'*'`. The handler
receives `{ seq, type, payload, actor, ts }`; `actor.type` is `'user'`, `'script'` or `'system'`.

| Event | Payload |
|---|---|
| `entity.created`, `entity.updated` | `{ entity }` |
| `entity.deleted` | `{ id }` |
| `map.created`, `map.updated` | `{ map }` (includes fog and wall changes) |
| `map.deleted` | `{ id }` |
| `token.created` | `{ token }` |
| `token.moved` | `{ token, from: { x, y } }`, when only the position changed |
| `token.updated` | `{ token }`, plus `from` if it also moved |
| `token.deleted` | `{ id }` |
| `combat.started`, `combat.updated`, `combat.ended` | `{ combat }` |
| `round.started` | `{ combat, round }` |
| `turn.started` | `{ combat, round, combatant }` |
| `chat.message` | `{ text }` |
| `dice.rolled` | the roll result, plus `label` and `secret` |
| `campaign.updated` | `{ campaign }` |
| `member.joined`, `member.updated` | `{ members }` |

## API

The full signatures are in [`sdk/campaign-forge.d.ts`](../sdk/campaign-forge.d.ts).

| Global | Functions |
|---|---|
| `roll(expr, options?)` | Rolls and logs. Options: `label`, `secret`, `silent`, `entityId`, `vars` |
| `chat` | `send(text)`, `whisperGm(text)` |
| `entities` | `list(kind?)`, `get(id)`, `find(name)`, `create(input)`, `update(id, patch)`, `remove(id)` |
| `maps` | `list()`, `get(id)`, `active()`, `create(input)`, `update(id, patch)`, `reveal(id, cells)`, `hide(id, cells)`, `addWalls(id, cells)`, `removeWalls(id, cells)`, `remove(id)` |
| `tokens` | `list(mapId?)`, `get(id)`, `at(mapId, x, y)`, `create(input)`, `update(id, patch)`, `move(id, x, y)`, `remove(id)` |
| `combat` | `get()`, `start(combatants)`, `update(combatants)`, `next()`, `end()` |
| `campaign` | `get()`, `members()`, `setActiveMap(mapId)` |
| `state` | `get(key)`, `set(key, value)`: JSON values kept per script |
| `log(...values)` | Writes to the script's output |

`entities.update` merges `data` and `gmData` key by key. Set a key to `null` to remove it.
Cells are `[x, y]` pairs or `"x,y"` strings, counted from the top-left cell `0,0`.

## Dice expressions

| Expression | Meaning |
|---|---|
| `2d6+3` | Dice with `+ - * /` and parentheses |
| `4d6kh3`, `2d20kl1` | Keep highest or lowest; also `dh` and `dl` to drop |
| `3d6!` | Exploding dice |
| `4dF`, `d%` | Fate dice, percentile dice |
| `1d20+@str` | Variables: number fields of the sheet given as `entityId`, or `vars` |
| `max(1d8, 3)` | Functions: `min`, `max`, `floor`, `ceil`, `round`, `abs` |

## Examples

| File | Shows |
|---|---|
| [`pressure-plates.ts`](../examples/scripts/pressure-plates.ts) | Traps placed with a command and sprung by movement |
| [`ongoing-effects.ts`](../examples/scripts/ongoing-effects.ts) | Effects with a duration, applied at the start of a turn |
| [`cave-generator.ts`](../examples/scripts/cave-generator.ts) | Procedural map generation |
| [`monster-chase.ts`](../examples/scripts/monster-chase.ts) | Enemy movement each round |
