# Scripting

Scripts are TypeScript that runs on the server and reacts to what happens in a campaign. Write
them under **Scripts** in a campaign. A game master's script takes effect as soon as it is
saved. A player's script waits for a game master to approve it; see
[Scripts by players](#scripts-by-players).

The editor there knows the whole API described below. Type a name and a dot to see what it
offers, press Ctrl+Space for a list anywhere, and rest the pointer on a name for its
documentation. Inside a call it shows the parameters; inside `on('` it lists the events. Wavy
lines mark mistakes: red for code that will not run, yellow for a type that does not fit, which
still saves. It works from `sdk/campaign-forge.d.ts`, the same file your own editor can use.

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
- A run is stopped after 1 second of its own running time or 32 MB of memory.
- A game master's script acts with game master permissions and sees everything, including
  secret fields. A player's script acts as that player.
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
| `map.created`, `map.updated` | `{ map }` (includes fog, wall, tile and area changes) |
| `area.entered`, `area.left`, `area.clicked` | `{ area, mapId, token, party, by }`: a token walked into or out of an area, or someone clicked it |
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
| `template.saved`, `template.deleted` | `{ template }`, `{ id }` |
| `time.advanced` | `{ time, by, date }`: the clock moved `by` game minutes (negative when it went back) |
| `ability.used` | `{ entity, ability, mapId, tokenId, from, target, roll }`: someone used an ability on a sheet |
| `animation.played` | `{ animation, mapId, from, to, delay }`: an animation was drawn on a map |
| `audio.changed` | `{ audio, track }`: the table's music changed. `track` is `null` when it went quiet |
| `audio.effect` | `{ track, volume }`: a sound effect played over the music |
| `session.started`, `session.ended`, `session.saved` | `{ session }` |

Events about scripts themselves (`script.*`) and about undo (`history.*`) do not reach scripts.

## API

The full signatures are in [`sdk/campaign-forge.d.ts`](../sdk/campaign-forge.d.ts).

| Global | Functions |
|---|---|
| `roll(expr, options?)` | Rolls and logs. Options: `label`, `secret`, `silent`, `entityId`, `vars` |
| `chat` | `send(text)`, `whisperGm(text)` |
| `entities` | `list(kind?)`, `get(id)`, `find(name)`, `create(input)`, `update(id, patch)`, `remove(id)` |
| `maps` | `list()`, `get(id)`, `active()`, `create(input)`, `update(id, patch)`, `reveal(id, cells)`, `hide(id, cells)`, `addWalls(id, cells)`, `removeWalls(id, cells)`, `addThinWalls(id, edges)`, `removeThinWalls(id, edges)`, `draw(id, drawing)`, `erase(id, drawingId?)`, `distance(id, from, to)`, `lineOfSight(id, from, to)`, `setTiles(id, cells, tileName \| null)`, `areas(id)`, `area(id, name)`, `addArea(id, area)`, `updateArea(id, name, patch)`, `removeArea(id, name)`, `resetArea(id, name)`, `clickArea(id, name)`, `remove(id)` |
| `tiles` | `list()`: the campaign's tile set |
| `area(name, { enter?, leave?, click? })` | Runs a handler when a token walks into or out of the area with that name, or someone clicks it |
| `tokens` | `list(mapId?)`, `get(id)`, `at(mapId, x, y)`, `create(input)`, `update(id, patch)`, `move(id, x, y)`, `remove(id)` |
| `ability(name, handler, { entity? })` | Runs `handler` when that ability is used; with `entity`, only by that sheet |
| `combat` | `get()`, `start(combatants)`, `update(combatants)`, `next()`, `end()` |
| `campaign` | `get()`, `members()`, `setActiveMap(mapId)`, `me()`: who the script acts as |
| `calendar` | `now()`, `advance({ years?, days?, hours?, minutes? })`, `set(time)` |
| `audio` | `tracks()`, `current()`, `play(nameOrId, { volume?, fadeIn?, fadeOut?, restart? })`, `effect(nameOrId, { volume? })`: once, over the music, `stop({ fadeOut? })`, `ambience(options?)`: back to the map's own ambience |
| `animations` | `list()`, `play(name, { from?, to?, mapId?, delay? })`: `from` and `to` are a token id or `{ x, y }`, `length(name)`: seconds |
| `sessions` | `list()`, `current()`: the session being played, or `null` |
| `templates` | `list()` |
| `compendium` | `search(query, { kind?, pack?, limit? })`, `get(id)`, `find(name, kind?)`, `add(id, overrides?)`: copies an entry into the campaign as a sheet |
| `state` | `get(key)`, `set(key, value)`: JSON values kept per script |
| `log(...values)` | Writes to the script's output |

A token's `motion` sets how it travels when moved, for example
`tokens.update(id, { motion: { style: 'hop', speed: 4 } })`; see the API reference for its shape.
Moving a token from a script animates the same way as dragging it.

`entities.update` merges `data` and `gmData` key by key. Set a key to `null` to remove it. A
sheet's notes are its `body`, in Markdown, where `[[Sheet name]]` links to another sheet.
Cells are `[x, y]` pairs or `"x,y"` strings, counted from the top-left cell `0,0`. On hex maps
rows are offset: odd rows sit half a cell to the right. `maps.distance` counts cells the way
the grid does and also gives the distance in the map's units.

### Music

One track plays at a time for the whole table. `audio.play('Boss theme')` finds a track by name
(ignoring case) or id and fades to it. Playing the track that is already playing does nothing, so
it is safe to call from a handler that runs on every step:

```ts
on('token.moved', (event) => {
  const inLair = tokens.list(event.payload.token.mapId).some((t) => t.entityId && t.x >= 10 && t.y <= 4);
  if (inLair) audio.play('Boss theme', { fadeIn: 0.5, fadeOut: 4 });
  else audio.ambience({ fadeOut: 6 });
});
```

Sound effects are a second layer. `audio.effect('Trap click')` plays a track once over whatever
music is running and leaves the music alone; several effects can overlap. Unlike `audio.play`, it
plays every time it is called, so guard it yourself:

```ts
on('token.moved', (event) => {
  const { x, y } = event.payload.token;
  if (x === 4 && y === 4) audio.effect('Trap click', { volume: 0.7 });
});
```

`fadeIn` is how long the new track takes to arrive and `fadeOut` how long the old one takes to
leave, in seconds; both default to the tracks' own settings, as does `volume` (0 to 1). Loop
points belong to the track and are set in Settings. Changing the music needs game master
permissions, so a player's script can read `audio.current()` but not play anything.

### Areas and tiles

An area is a part of a map the game master marks out with the Areas tool. `area()` ties a script
to one by name:

```ts
area('Boss room', {
  enter: (event) => event.payload.party && audio.play('Boss theme'),
  leave: () => audio.ambience(),
});

area('Lever', {
  click: (event) => {
    const gate = maps.area(event.payload.mapId, 'Gate');
    // Clearing a tile that blocks movement is how a door opens.
    maps.setTiles(event.payload.mapId, gate.cells, null);
  },
});
```

The payload has the `area`, the `mapId`, the `token` that moved (for a click, the nearest token
of whoever clicked, or `null`), whether that token belongs to a player (`party`), and who did it
(`by`). Events are raised for every token, monsters included, so check `party` when it matters.

An area can also do simple things with no script at all: its own actions, set in the area editor,
can write in the log, play music or a sound, play an animation, lift the fog, swap its tiles, or
run one of your `command()`s. The script hears the event first, then the area's actions run.

Tiles come from the campaign's tile set (Settings). `maps.setTiles` takes a tile's name, so a
script can close a door again, flood a room, or collapse a tunnel.

An area's "Take the token to another map" action is how one place has several floors: make a map
per floor, mark the stairs on each as an area, and name the other floor (`Upper floor at 8, 2`).
A token that steps on it arrives there, and when it is a player's character the table follows.

### Abilities and animations

A sheet's abilities are buttons on it. Clicking one raises `ability.used`, after the person has
picked a place on the map if the ability is aimed. `ability()` listens for one by name, and its
`entity` option ties the script to one character:

```ts
ability('Fireball', (event) => {
  const { tokenId, target } = event.payload;
  // From the character's token to the place they clicked.
  animations.play('Fireball', { from: tokenId, to: target });
  // A second effect, timed to the moment the first one lands.
  animations.play('Shockwave', { from: target, delay: animations.length('Fireball') - 0.6 });
}, { entity: 'Nyx' });
```

The payload carries the sheet (`entity`), the `ability` as written on the sheet, the sheet's
token on the map on the table (`tokenId`, and its cell in `from`), the `target` cell if there is
one, and the `roll` if the ability has dice. `entities.use(id, 'Fireball', { target })` uses an
ability from a script, with the same result as the button.

An ability can also name an animation on the sheet itself, and then it plays with no script at
all. Use a script when you want more: several effects, damage, saving throws, music. If you do
both, both play.

Game masters make animations in Settings; `animations.play` needs one by name and at least one of
`from` and `to`, each a token id or a cell (fractions allowed). Anyone who can write in the
campaign can play one, so a player's script can too. When a sheet only game masters can see uses
an ability, players' scripts and browsers get the event without `entity`.

### Damage

Damage and healing go through one path, whoever causes them: the Initiative panel, an ability
whose roll is set to damage or healing, or a script. The server describes the hit, offers it to
every damage handler, rounds what is left down, and takes it off the target's hit points.
Temporary hit points go first, and healing stops at the maximum. Which sheet fields those are is
set per campaign in Settings, Combat (`combat.rules()` reads them).

```ts
// Runs before a hit lands on anyone who has this item in use.
damage((hit) => hit.reduce(3), { item: 'Dwarven plate' });

// For one sheet, and one type of damage.
damage((hit) => hit.multiply(0.5, 'fire resistance'), { entity: 'Nyx', type: 'fire' });

// From the other side: what this item's bearer deals.
damage((hit) => hit.add(2), { item: 'Flametongue', when: 'dealt' });
```

A sheet carries items in its Items section: each is another sheet, in use or put away. `item`
matches the item's name against the target's items in use (or the source's, with
`when: 'dealt'`). With no options a handler sees every hit.

The handler gets the hit: `target`, `source`, `type`, `ability`, `original`, `items`, and
`amount`, which it may change with `reduce`, `add`, `multiply`, `set`, `cancel`, or by assigning
to it. Each takes an optional reason for the log, which otherwise names the item. Handlers run
in the order written, scripts in order of name, each seeing what the one before left. Handlers
are for damage unless you pass `heal: true` (healing only) or `heal: 'both'`.

Three things to know:

- A handler may read and change sheets, to use up a charge for example. It may not deal damage
  or healing: use `on('damage.dealt', ...)` to hit back once the hit has landed.
- Only game masters' scripts can have damage handlers.
- A handler that throws is logged and skipped; the hit carries on unchanged.

`combat.damage(target, amount, { type, source })` and `combat.heal(target, amount)` deal a hit
from a script, to a sheet by name or id, and return what happened. `damage.dealt` is the event
afterwards, with `amount`, `original`, `notes`, `hpBefore`, `hpAfter` and `down`.

### Rules

Damage is not the only thing a script can change before it happens. `rule(name, handler, options)`
steps into a roll, a fight's initiative, a token's move, a rest or a level-up. Like damage
handlers, rules belong to game master scripts, run in order of script name, and cannot trigger
each other.

```ts
// +1 to Vex's attack rolls while she carries the charm.
rule('roll', (r) => r.add(1, 'Lucky charm'), { item: 'Lucky charm', label: 'attack' });

// The first in the order always acts on at least 10.
rule('initiative', (i) => { if (i.value < 10) i.set(10, 'Alert'); }, { entity: 'Vex' });

// A slide: stepping on column 5 carries you one further. Players cannot pass the portcullis.
rule('move', (m) => {
  if (m.to.x === 5) m.redirect(6, m.to.y);
  if (m.to.x === 9 && m.by.role !== 'gm') m.cancel('The portcullis is down');
});

rule('rest', (r) => { if (r.kind === 'long' && combat.get().active) r.cancel('Not in a fight'); });
rule('levelup', (l) => { if (l.path === 'Wizard' && !l.items.includes('Spellbook')) l.cancel('A wizard needs a spellbook'); });
```

| Rule | The handler is given | It can |
|---|---|---|
| `roll` | `value` (the total), `expr`, `label`, `text`, `secret`, `sheet`, `items` | `add(n, why)`, `set(n, why)`, `multiply(f, why)`, `cancel(why)` |
| `initiative` | `value`, `name`, `rolled`, `sheet`, `items` | the same |
| `move` | `to`, `from`, `token`, `map`, `sheet`, `items` | `redirect(x, y)`, `cancel(why)` |
| `rest` | `kind` (`short` or `long`), `sheet`, `items` | `cancel(why)` |
| `levelup` | `path`, `level`, `characterLevel`, `creating`, `sheet`, `items` | `cancel(why)` |

Every handler also gets `by`: `{ id, name, role }` of whoever is doing it. `sheet` is
`{ id, name, kind, ownerId }` or null, and `items` the names of what that sheet has in use.
Options narrow when a rule runs: `{ entity }` (a sheet's name or id), `{ item }` (in use by the
sheet) and `{ label }` (text the roll's label contains).

A cancelled action fails with the reason given, shown to whoever tried. Changes to a roll are added
to its text and listed in its `notes`. Silent rolls a script makes for itself are not offered to
rules.

A script that is part of a [mod](mods.md) reads the game master's choices with
`settings.get("key")`.

### Attacks, saves and conditions

An ability that deals damage can ask for more than a roll:

- `attack: "+5"` rolls a d20 plus 5 against the armour field of each target (set in Settings,
  Combat; `ac` unless changed). A natural 20 always hits and rolls the dice twice, a natural 1
  always misses, and a target with no armour number is simply hit.
- `save: "dex_mod"` has each target roll a d20 plus that field of its own sheet against
  `saveDc`. A save halves the damage, or avoids it when `saveHalf` is false.

- `times: 2` strikes twice when used once, each strike with its own rolls: a creature's
  multiattack.
- `uses: 3` can be used three times, then refuses until the sheet's `uses_spent` field is
  cleared: `entities.update(id, { data: { uses_spent: {} } })` is a rest. `recharge: 5` instead
  rolls a d6 at the start of each of the sheet's turns and comes back on a 5 or 6.
- `magical: true` marks the damage as magical. A damage handler reads `hit.magical`, which is how
  "resistant to weapons that are not magical" is told apart from a spell.

Whoever uses an ability can ask for advantage or disadvantage on its attack roll, from the
choice beside the buttons or with `entities.use(id, name, { target, advantage: 'advantage' })`.

A sheet's `conditions` field is a list of words such as "prone" or "poisoned". It shows on the
sheet and next to the name in the initiative order, and scripts read and write it like any
other field: `entities.update(id, { data: { conditions: ['prone'] } })`.

Conditions can be timed. A sheet's `condition_rounds` field maps a condition to the rounds it has
left (`{ "poisoned": 3 }`). At the start of each round of a fight the numbers count down for every
sheet in the initiative order, and a condition that runs out is removed, with a line in the log and
a `condition.ended` event (`{ entity, conditions }`). A sheet with the condition `concentrating`
that takes damage is told the save it needs (10, or half the damage if more) and a
`concentration.tested` event (`{ entity, damage, dc }`) fires, so a script can roll it; going down
ends the concentration.

### Encounters

```ts
command('ambush', () => {
  const made = encounter.start([{ name: 'Goblin', count: 4 }, { name: 'Goblin Boss' }], { at: { x: 12, y: 6 } });
  if (made.missing.length) chat.whisperGm(`No sheet called ${made.missing.join(', ')}.`);
});
command('calm', () => encounter.clear());
```

`encounter.start` copies each named sheet once per monster, so "Goblin #1" and "Goblin #2" have
their own hit points and conditions, puts a token for each on the map around `at`, and adds
them and the party's tokens to the fight with rolled initiative. A sheet's `size` ("Large",
"Huge") or `token_size` decides how many cells its token covers. `encounter.clear` removes every
copy and ends the fight.

The same thing can be written into any page, with no script. A fenced block marked `encounter`
becomes a list with a "Bring them onto the map" button for the game master:

````
```encounter
4 Goblin
1 Goblin Boss
at 12, 6
```
````

For a game master, an encounter block also says how hard the fight looks, by the 2014 and the 2024
D&D guidelines, when the monsters' sheets carry `xp` or `cr` and the players' characters a `level`.
`encounterDifficulty` and `monsterXp` are exported from `@campaign-forge/core`.

### Tables to roll on

A table in any sheet's notes whose first column is headed by a die can be rolled on. The first
column holds a number or a range:

```
| d6  | On the road         |
|-----|---------------------|
| 1-2 | Nothing but fog     |
| 3-5 | [[Cloud of Teeth]]  |
| 6   | A werewolf, hunting |
```

The page shows a Roll button over it. `tables.roll('Road Encounters')` does the same from a
script and returns `{ total, text }`; a second argument picks the page's second or third table.
A page only the game master can see rolls in secret.

### Paths and levels

A path is a sheet (a class, a species, a background, anything) whose `data.path` says what each
level gives. The sheet's page shows it as a table and edits it as JSON:

```json
{
  "group": "Class",
  "counts": true,
  "follows": "",
  "levels": [
    { "level": 1, "grants": [
      { "type": "field", "fields": "hp_max, hp", "op": "add", "value": "10 + floor((@con - 10) / 2)", "label": "Hit points" },
      { "type": "resource", "name": "Second Wind", "max": "1", "per": "short" },
      { "type": "ability", "ability": { "name": "Second Wind", "roll": "1d10 + @level", "effect": "heal", "resource": "Second Wind" } },
      { "type": "choice", "name": "Fighting style", "pick": 1, "options": [
        { "name": "Defence", "text": "+1 armour", "grants": [{ "type": "field", "fields": "ac", "value": "1" }] },
        { "name": "Archery", "grants": [{ "type": "feature", "name": "Archery", "text": "+2 to hit with bows." }] }
      ] }
    ] },
    { "level": 3, "grants": [{ "type": "choice", "name": "Subclass", "pick": 1, "options": [{ "name": "Champion", "grants": [{ "type": "path", "name": "Champion" }] }] }] }
  ]
}
```

| Grant | Gives |
|---|---|
| `field` | Changes number fields. `op` is `add` (default), `set` or `max`; `value` is a formula that may roll dice and use the sheet's numbers as `@name`, plus `@level` (of this path) and `@character_level` |
| `text` | Sets a text field, or with `op: "append"` (default) adds to a comma-separated list |
| `feature` | A named note under Features |
| `ability` | A button on the sheet, with any of an ability's settings |
| `resource` | A pool (`max` is a formula) that a `short` or `long` rest refills, or that `never` refills |
| `path` | Starts another path at this level. A path with `follows` set keeps pace with the one it names, as a subclass does |
| `choice` | `pick` of the `options`, each with its own grants; `repeat: true` lets one be taken more than once |

`group` is how the character builder sorts paths (one of each), and `counts: false` marks a path
whose levels do not add to the character's level. An ability with `resource` set spends `cost`
(default 1) from that pool each use and is refused when the pool is short.

```ts
entities.plan(id, 'Fighter');                      // what the next level gives, and choices still open
entities.levelUp(id, 'Fighter', { picks: { 'Fighter@1/Fighting style': ['Defence'] }, dice: 'roll' });
entities.rest(id, 'short');
party.rest('long');  party.xp(300);  party.milestone();  party.progression();
on('entity.leveled', (e) => chat.send(`${e.payload.entity.name} is now level ${e.payload.characterLevel}`));
```

### Quests and treasure

```ts
quests.list();                                     // the quest sheets: status and objectives are in each one's data
quests.objective('Clear the mill', 'Find the miller', true);
quests.complete('Clear the mill');                 // pays its experience and coins; fail() and reopen() too
party.loot({ coins: { gp: 40 }, items: ['Silver key'] });
party.split();  party.give('Silver key', characterId);  party.treasury();
on('quest.completed', (e) => audio.effect('Fanfare'));
```

Scripts hear `quest.updated`, `quest.completed`, `quest.failed`, `quest.reopened`, `xp.awarded`,
`entity.leveled`, `entity.rested`, `treasury.changed` and `treasury.split`.

### Maps seen from an angle

A map with `view: "iso"` is still a square grid: `x` and `y`, distances, walls, areas and sight
are exactly what they are on a flat map, so scripts need no changes. Only the drawing differs.
Cell 0,0 is at the top middle of the screen; `x` runs down and to the right, `y` down and to the
left. A background picture is stretched over a box `cols + rows` units wide and half that tall,
where a cell is a diamond 2 units wide and 1 tall.

A token's walking pictures (`motion.sprites`) are used by direction on screen: `down` when it
moves towards the viewer and right (`x` growing), `left` towards the viewer and left (`y`
growing), `up` away and left, `right` away and right. Each is drawn twice as wide as a cell, with
the feet about a sixth of the way up from the bottom of the frame.

## Scripts by players

Players can write scripts too. They are for a player's own corner of the game: a command that
rolls their attack and subtracts the spell slot, a reminder at the start of their turn.

- A new script, and every change to its code, waits until a game master approves it. The game
  master sees who wrote it and reads the code first.
- Once approved it acts as its author, whoever sets it off. It can read what the author can
  see, change what the author could change by hand, and hears events as the author would: no
  hidden sheets, no secret rolls, no `gmData`.
- `campaign.me()` returns `{ role, userId }` for the author, for scripts shared between tables.

```ts
// A player's script: "!sneak" rolls stealth with their own sheet.
command('sneak', () => {
  const mine = entities.list().find((e) => e.ownerId === campaign.me().userId);
  if (mine) roll('1d20+@dex_mod', { entityId: mine.id, label: `${mine.name} sneaks` });
});
```

## Trying a fight before you run it

Set up combat, then open **Simulate this fight** under the initiative list. The server copies
the campaign, plays the fight the number of times you ask with your game master scripts running,
and reports how often each side wins and who survives. Nothing in the real campaign changes.

By default the simulator adds [`auto-battle.ts`](../examples/scripts/auto-battle.ts), which
makes each creature attack a random enemy using `hp`, `ac` and `attacks` (or `attack_bonus` and
`damage`) from its sheet. Sides come from a sheet's `side` field; without one, players' sheets
and `character` sheets are the party and everything else is a monster. To test your own
tactics, install your own version of that script and pass `autoBattle: false` to
`POST /simulate`.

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
| [`long-rest.ts`](../examples/scripts/long-rest.ts) | Game time: resting, healing and torches burning down |
| [`boss-music.ts`](../examples/scripts/boss-music.ts) | Music that changes when the party walks into a room |
| [`dungeon-gate.ts`](../examples/scripts/dungeon-gate.ts) | Map areas: a lever that opens and shuts a gate by swapping tiles, and a trapped pressure plate |
| [`ember-ward.ts`](../examples/scripts/ember-ward.ts) | Items that change damage: a ward with charges, armour, resistance, a weapon that adds to what its bearer deals, and thorns that hit back |
| [`fireball.ts`](../examples/scripts/fireball.ts) | An ability on one character: an animation from their token to where they aim, then damage and saves |
| [`auto-battle.ts`](../examples/scripts/auto-battle.ts) | A whole fight played by script; what the simulator uses |
