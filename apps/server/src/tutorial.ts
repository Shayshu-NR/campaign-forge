/**
 * The tutorial campaign: a small hall where every station shows one part of the system, with
 * guide pages that explain the rest. It is built as an ordinary export file, so it also tests
 * that everything the tutorial shows survives an export and import.
 */

// ---- sound -------------------------------------------------------------------------------
// The tutorial has to make noise without shipping audio files, so its few sounds are computed.

const RATE = 16000;

function wav(seconds: number, sample: (t: number) => number): Buffer {
  const n = Math.round(seconds * RATE);
  const out = Buffer.alloc(44 + n * 2);
  out.write('RIFF', 0, 'latin1');
  out.writeUInt32LE(36 + n * 2, 4);
  out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // one channel
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1');
  out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample(i / RATE))) * 32767), 44 + i * 2);
  return out;
}

const sine = (hz: number, t: number) => Math.sin(2 * Math.PI * hz * t);
/** A chord that swells and fades slowly. Every pitch fits the length a whole number of times, so it loops without a click. */
const drone = (seconds: number, pitches: number[]) => wav(seconds, (t) =>
  pitches.reduce((sum, hz, i) => sum + sine(hz, t) * (0.6 + 0.4 * sine((i + 1) / seconds, t)), 0) / pitches.length * 0.5);

export const TUTORIAL_SOUNDS: Record<string, () => Buffer> = {
  'Hall ambience': () => drone(8, [110, 165, 220.5]),
  'Shrine song': () => drone(8, [196, 247, 294, 392]),
  Chime: () => wav(1.4, (t) => (sine(880, t) + 0.5 * sine(1320, t) + 0.25 * sine(1760, t)) / 1.75 * Math.exp(-3.2 * t) * 0.7),
  Alarm: () => wav(1.2, (t) => sine(t % 0.4 < 0.2 ? 620 : 470, t) * Math.min(1, (1.2 - t) * 6) * 0.45),
};

// ---- the hall ----------------------------------------------------------------------------

const COLS = 28;
const ROWS = 14;
const key = (x: number, y: number) => `${x},${y}`;
const block = (x0: number, y0: number, x1: number, y1: number) => {
  const cells: string[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cells.push(key(x, y));
  return cells;
};

const DOOR = { x: 19, y: 6 };
const VAULT = block(20, 1, 26, 12);

function hall() {
  const tiles: Record<string, string> = {};
  for (let x = 0; x < COLS; x++) { tiles[key(x, 0)] = 'wall'; tiles[key(x, ROWS - 1)] = 'wall'; }
  for (let y = 0; y < ROWS; y++) { tiles[key(0, y)] = 'wall'; tiles[key(COLS - 1, y)] = 'wall'; tiles[key(DOOR.x, y)] = 'wall'; }
  tiles[key(DOOR.x, DOOR.y)] = 'door';
  for (const c of block(22, 9, 24, 10)) tiles[c] = 'water';
  // Everything is lit except the vault, which waits behind its door under fog.
  const revealed = block(0, 0, COLS - 1, ROWS - 1).filter((c) => !VAULT.includes(c));
  const say = (on: 'enter' | 'click', value: string, once = false) => ({ on, do: 'message', value, once });
  const label = (x: number, y: number, text: string) => ({ kind: 'text', points: [x, y], color: '#ffd166', text });
  return {
    id: 'hall', name: 'The training hall', cols: COLS, rows: ROWS, gridType: 'square', cellUnits: 5, unitName: 'ft',
    backgroundUrl: null, fogEnabled: true, vision: false, dark: false, gridShown: true, view: 'flat', ambienceTrackId: 'track-hall',
    revealed, walls: [], tiles,
    drawings: [
      label(1.2, 1.7, 'Drag Pip onto each numbered square, in order'),
      { kind: 'line', points: [5.2, 3.5, 7.8, 3.5], color: '#ffd166' },
    ],
    areas: [
      {
        id: 'area-start', name: '1. Start here', color: '#ffd166', cells: block(2, 2, 4, 4), shown: true, clickable: false, reach: 0, trips: 'anyone',
        actions: [say('enter', 'Step 1. {token} walked here rather than jumping: every token travels smoothly, on every screen. This square is an area, and areas can react to tokens. Open Sheets and read "Start here" for the full tour, then walk to square 2.')],
      },
      {
        id: 'area-shrine', name: '2. The shrine', color: '#7dffb0', cells: block(8, 2, 10, 4), shown: true, clickable: false, reach: 0, trips: 'anyone',
        actions: [
          { on: 'enter', do: 'music', value: 'Shrine song', once: false },
          { on: 'enter', do: 'animation', value: 'Healing light', once: false },
          say('enter', 'Step 2. The music changed and light rose around {token}. This area does both with no code: select the Areas tool and choose this area to see its list of actions. Turn sound on with the speaker control in the top bar if you hear nothing. Walk out and the hall\'s own ambience returns.'),
          { on: 'leave', do: 'ambience', value: '', once: false },
        ],
      },
      {
        id: 'area-range', name: '3. The range', color: '#ff7a1a', cells: block(2, 9, 4, 11), shown: true, clickable: false, reach: 0, trips: 'anyone',
        actions: [say('enter', 'Step 3. Open Sheets, choose Pip and press "Fire bolt", then click the training dummy. The ability plays an animation and rolls 2d6, and because its roll is set to damage, that comes off the dummy\'s hit points. The dummy\'s straw padding, an item with a script, takes 2 off each hit: the log shows the sum.')],
      },
      {
        id: 'area-plate', name: '4. The alarm plate', color: '#e5484d', cells: block(13, 8, 15, 10), shown: true, clickable: false, reach: 0, trips: 'anyone',
        actions: [],
      },
      {
        id: 'area-door', name: '5. The locked door', color: '#c9a36a', cells: [key(DOOR.x, DOOR.y)], shown: true, clickable: true, reach: 2, trips: 'anyone',
        actions: [
          { on: 'click', do: 'tile', value: 'Open door', once: true },
          { on: 'click', do: 'sound', value: 'Chime', once: true },
          say('click', 'Step 5. The door opens. It was a tile that blocks movement, and clicking this area swapped it for one that does not. A closed door stops players\' tokens; as game master you can put a token anywhere. Players must also have a token within 2 cells to click it. Walk through into the dark.', true),
        ],
      },
      {
        id: 'area-stairs', name: '7. The stairs', color: '#5ec8d8', cells: block(15, 2, 16, 3), shown: true, clickable: false, reach: 0, trips: 'anyone',
        actions: [
          say('enter', 'Step 7. {token} climbs to the gallery. A place with several floors is one map per floor, and this area\'s action "Take the token to another map" is the staircase. When a player\'s character takes it, the table follows.'),
          { on: 'enter', do: 'travel', value: 'The gallery at 2, 2', once: false },
        ],
      },
      {
        id: 'area-vault', name: '6. The vault', color: '#9b8cff', cells: VAULT, shown: false, clickable: false, reach: 0, trips: 'anyone',
        actions: [
          { on: 'enter', do: 'reveal', value: '', once: true },
          say('enter', 'Step 6. The fog lifts. This map uses fog of war: players see only what has been revealed, by you with the Reveal tool or by an area like this one. That is the tour of the map. The guide pages in Sheets cover everything else, and "!reset" puts the hall back as it was.', true),
        ],
      },
    ],
  };
}

/** The floor above the hall, reached by the stairs. */
function gallery() {
  const tiles: Record<string, string> = {};
  for (let x = 0; x < 12; x++) { tiles[key(x, 0)] = 'wall'; tiles[key(x, 7)] = 'wall'; }
  for (let y = 0; y < 8; y++) { tiles[key(0, y)] = 'wall'; tiles[key(11, y)] = 'wall'; }
  return {
    id: 'gallery', name: 'The gallery', parentId: 'hall', cols: 12, rows: 8, gridType: 'square', cellUnits: 5, unitName: 'ft',
    backgroundUrl: null, fogEnabled: false, vision: false, dark: false, gridShown: true, view: 'flat', ambienceTrackId: 'track-hall',
    revealed: [], walls: [], tiles,
    drawings: [
      { kind: 'text', points: [1.2, 1.6], color: '#ffd166', text: 'The gallery: try the Measure tool here' },
      { kind: 'text', points: [5.2, 4.4], color: '#ffd166', text: 'Pick "A cone" and drag from Pip across the motes' },
    ],
    areas: [
      {
        id: 'area-down', name: 'Stairs down', color: '#5ec8d8', cells: block(1, 5, 2, 6), shown: true, clickable: false, reach: 0, trips: 'anyone',
        actions: [{ on: 'enter', do: 'travel', value: 'The training hall at 14, 4', once: false }],
      },
    ],
  };
}

// ---- sheets ------------------------------------------------------------------------------

// "Start here" is a note, which the list of sheets shows above the guide's other pages.
const page = (name: string, body: string) => ({ id: `guide-${name}`, kind: name === 'Start here' ? 'note' : 'guide', name, visibility: 'party', data: {}, gmData: {}, body: body.trim() });

const GUIDE = [
  page('Start here', `
# Welcome to Campaign Forge

This campaign is a tutorial. Everything in it is ordinary campaign content, so you can open it, change it and break it to see how it was made. To get a fresh copy, start the tutorial again from your list of campaigns.

## The ten-minute tour

1. Open **Table**. You are looking at [[The training hall]] map.
2. Drag the token called **Pip** onto the square marked "1. Start here", then follow the numbers. Each square explains itself in the log on the right.
3. Come back here and read the pages below for the parts the hall does not show.

## The guide

| Page | What it covers |
|---|---|
| [[The table]] | Moving tokens, measuring, drawing, dice, the log |
| [[Building maps]] | Grids, backgrounds, tiles, walls, fog, sight, areas |
| [[Tokens and movement]] | Tokens, how they move, walking pictures |
| [[Sheets and templates]] | Characters, monsters, typed fields, formulas, notes |
| [[Abilities and animations]] | Buttons on a sheet that roll, animate and run scripts |
| [[Sound]] | Music, ambience and sound effects |
| [[Scripts]] | Automating the game in TypeScript |
| [[Combat]] | Initiative, damage and healing, items that change damage |
| [[Quests, levels and treasure]] | The quest log, levelling up, pools that rest back, shared loot |
| [[The compendium]] | Ready-made monsters, spells, items and rules |
| [[Sessions and time]] | Scheduling, recaps, the calendar, replay |
| [[People and settings]] | Inviting players, roles, themes, API keys, files |
| [[Mods]] | One-file bundles of house rules, with their own panels and buttons |
| [[Beyond the table]] | Discord and Slack, AI assistants, a screen for the room, phones |

## Who is who

- [[Pip]] is the hero, and yours: you are the owner of the sheet.
- [[Training dummy]] takes the hits at the range.
- [[Sentry]] guards the alarm plate.

Every page of the guide is a sheet with only notes on it. Names in double square brackets, like \`[[Pip]]\`, become links between sheets.
`),
  page('The training hall', `
# The training hall

One map, six stations. Each is an **area**: a set of cells that reacts when a token walks in or out, or when someone clicks it.

| Station | What it shows | How it is done |
|---|---|---|
| 1. Start here | Smooth movement, areas that write in the log | An area with a "Write in the log" action |
| 2. The shrine | Music that follows the party, animations | Area actions: play music, play an animation, and on leaving, go back to the map's ambience |
| 3. The range | Abilities, animations, dice, damage, items | Pip's "Fire bolt" ability, the dummy's "Straw padding" item, and the script "Tutorial: fire bolt" |
| 4. The alarm plate | Scripts reacting to the map, combat | The script "Tutorial: alarm plate" |
| 5. The locked door | Tiles that block the way, clickable areas, sound effects | Area actions: change this area's tiles, play a sound effect |
| 6. The vault | Fog of war | An area action that lifts the fog, once |

These areas react to any token, so the tour works when you are alone. In a real game you would usually leave an area reacting to the party only: tokens whose sheet is owned by a player. Then monsters can cross it without setting it off.

Type \`!reset\` in the log to shut the door, bring back the fog and send everyone to their places.
`),
  page('The table', `
# The table

The Table page is where the game is played. The map is in the middle; the party, initiative and the log are on the right.

## The map bar

- **Move**: drag a token. While you drag, a dashed marker shows where it will go; the token walks there when you let go. Players can move tokens of sheets they own.
- **Measure**: drag to measure a distance in the map's units.
- **Draw** and **Erase**: sketch lines, boxes, circles and text on the map. Everyone sees drawings.
- **Undo** and **Redo** (game masters): step back through changes to maps, tokens, sheets and combat.
- The **−** and **+** buttons zoom.

Game masters also get a **Build** button. It unfolds the tools for making a map (Reveal, Fog, Wall, Thin wall, Tiles and Areas, covered in [[Building maps]]) with the **Map settings** and **Add a map** buttons, and folds them away again when you are ready to play.

## The log and dice

Everything said and rolled appears in the log for everyone.

- Type a message and press Send.
- \`/r 2d6+3\` rolls dice. The buttons d4 to d100 roll one die. Dice tumble across the corner of the map; turn that off on your account page.
- \`!name\` runs a command that a script provides. Try \`!tour\` here.

## The party

The Party panel lists each player and their character, and who is connected. Select a character to read their sheet beside the map without leaving the table.

## Measuring an effect

The **Measure** tool measures more than a distance. Choose a burst, a cone, a line or a cube beside it, then drag from where the effect starts to how far it reaches. The cells it covers light up and the map names who stands in them. Take [[Pip]] up the stairs (square 7) and try a cone across the motes in the gallery. Only you see what you measure.

## Seeing what players see

**View as a player**, under **View** in the top bar, shows you the campaign as a player would get it: hidden sheets, tokens and rolls are left out, and nothing can be changed until you switch back. **Open the display**, in the same menu, opens only the map and the turn order in a new window, also as players see them, for a television or projector at the table. Both are covered in [[Beyond the table]].
`),
  page('Building maps', `
# Building maps

A campaign can hold many maps. Game masters choose which one to look at with the list in the map bar, and put one in front of the players with **Show this map to players**.

## Map settings

**Map settings** opens a window for the current map: its name, grid size, squares or hexes, whether it is seen from straight above or from an angle (isometric), what one cell measures, a background image (an address or an upload), its ambience, and what players can see. **Add a map** makes a new one.

## Tiles

Tiles are what maps are built from. Each tile has a colour or a picture, and can block sight, movement, or both. Make your tile set in **Settings, Map tiles**, or add the starter set there. Then choose the **Tiles** tool and drag to paint; hold Shift to fill a rectangle.

The hall's walls, its door and the pool in the vault are tiles. The **Wall** tool is a quicker way to draw plain walls.

## Fog and sight

Three switches in Map settings decide what players see:

- **Fog of war**: players see only cells you reveal, with the Reveal and Fog tools.
- **Line of sight**: players see only what their tokens can see. Walls and sight-blocking tiles get in the way.
- **Dark**: tokens also need light or darkvision. Set these on a token.

## Areas

Choose the **Areas** tool and drag to mark out cells, then give the area a name and a list of actions under the map. Each action happens when a token walks in, walks out, or when someone clicks the area. Without code an area can write in the log, tell the game master, play music or a sound, play an animation, lift fog, change its tiles, or run a script command. See [[The training hall]] for six examples, and [[Scripts]] for areas that need more than that.

## Maps from a file or a picture

- **Add a map** takes a Universal VTT file (.dd2vtt or .uvtt), which map makers such as Dungeondraft export. The picture, the grid and the walls arrive together.
- For any other picture, **Map settings** has "Walls from the picture": it walls off the cells that are mostly dark, which on most drawn maps is the rock and the walls. Check the result and tidy it with the Wall tools.

A wall is either a whole cell (the **Wall** tool) or a thin wall along the line between two cells (the **Thin wall** tool: drag along a grid line, and start on a wall that is there to take walls down). Both stop sight, and players' tokens cannot be moved past either. An imported file's walls become whichever fits.

## Floors

A tower or a ship is one map per floor. Mark the stairs on each as an area and give it the action "Take the token to another map", with the other map's name and, if you like, where to arrive: \`The gallery at 2, 2\`. Square 7 in [[The training hall]] is such a staircase, and the gallery has one leading back down.
`),
  page('Tokens and movement', `
# Tokens and movement

A token is a piece on a map. Add one with the form under the map, optionally linked to a sheet. Select a token to change its name, size, colour, picture, sight and light.

## How a token moves

Tokens travel to where they are moved, for everyone, whether they were dragged or moved by a script. Select a token and open **How … moves** to choose:

- **Movement**: glide, hop, blink (fade out and reappear) or instant.
- **Speed**, in cells a second.
- **Pictures** for standing still and for walking down, up, left and right. A picture can be a strip of equal frames side by side: say how many, and it plays as a walk cycle. If you give only left or only right, the other is mirrored.

In the hall, Pip glides, the sentry hops and the wisp in the vault blinks. Drag each to compare. Game masters can set this for any token; players for tokens of their own sheets.
`),
  page('Sheets and templates', `
# Sheets and templates

A sheet is anything worth writing down: a character, a monster, an item, a place, a page of notes. Sheets live on the **Sheets** page, grouped by kind.

## Who can see a sheet

Each sheet is for game masters only or for the whole party, and can have an owner. A hidden sheet can also be shown to chosen players: tick their names under **Also show it to**. They can read it but not change it. The owner can edit it and move its tokens. Game masters also get private fields and notes on every sheet that players never see.

## Templates

Campaign Forge does not assume a rule system. A **template** says what fields a kind of sheet has. Open **Sheet templates** on the Sheets page to edit them. A field can be a number, text, long text, a yes or no, a choice, a **formula** worked out from other fields, or a **dice** button.

This campaign's "character" template is small on purpose. Open [[Pip]]: "Attack bonus" is a formula (\`@level + 2\`) and "Sword" is a dice button that rolls \`1d20 + @attack\`. Change Pip's level and watch the bonus follow.

## Notes

Every sheet has notes written in Markdown: headings with \`#\`, **bold**, lists, links, and tables. Put a sheet's name in double square brackets to link to it. A sheet lists the other sheets that link to it.
`),
  page('Abilities and animations', `
# Abilities and animations

## Abilities

An ability is a button on a sheet. Add them in the **Abilities** section of any sheet. Each has a name, a description, and optionally:

- a **target**: none, or a place on the map that the person picks after pressing the button;
- an **animation** to play from the sheet's token to that place;
- **dice** to roll;
- what the roll **is**: only shown, damage to whoever stands on the target, or healing.

[[Pip]]'s "Fire bolt" plays the Fireball animation, rolls 2d6 and deals it as fire damage. "Second wind" has no target and heals Pip. Using an ability also tells every script that is listening, which is how one button can do anything else. How damage is worked out is on the [[Combat]] page.

## Animations

Animations are made in **Settings, Animations** from simple steps: a projectile, a beam, a burst, a ring or a glow, each with a colour, size and length. There are presets to start from, and an animation can play a sound effect. Abilities, areas and scripts can all play them.
`),
  page('Sound', `
# Sound

Sound plays for everyone at the table. Each person turns it on and sets their own volume with the speaker control in the top bar; browsers do not let a page make noise until you have clicked something.

## Music and ambience

Upload tracks in **Settings, Music and ambience**. Each track has a volume, a loop with adjustable start and end points, and a fade in and fade out. One piece of music plays at a time and changes cross-fade.

A map can have an **ambience**, set in Map settings, that starts when the map is put on the table. The hall hums; the shrine changes the music while the party stands in it.

## Sound effects

Sound effects are uploaded separately in Settings. They play once, over the music, and several can overlap. Play them from the speaker control, from an area, or from a script with \`audio.effect('Chime')\`.

The four sounds in this campaign were generated for the tutorial. Replace them with your own.
`),
  page('Scripts', `
# Scripts

Scripts automate the game. They are written in TypeScript on the **Scripts** page, and run on the server in a sandbox with time and memory limits.

## What a script can do

A script listens for things and acts through the same operations people use:

- \`on('token.moved', …)\` and other events: everything that happens in a campaign is an event.
- \`command('rest', …)\` adds a command people type in the log as \`!rest\`.
- \`ability('Fire bolt', …)\` runs when a sheet uses that ability.
- \`area('Boss room', { enter, leave, click })\` runs for an area on the map.
- \`damage((hit) => …, { item: 'Shield' })\` changes damage before it lands, for whoever has that item in use.

Inside, it can roll dice, write in the log, read and change sheets, move tokens, edit maps, tiles and fog, run combat, play audio and animations, move the clock, and keep values between runs with \`state\`.

## In this campaign

Open the Scripts page and read the three tutorial scripts; each is short and commented. Change one and save: it takes effect at once, and its output and errors show beside it.

## Good to know

- Players can write scripts too. Theirs run with a player's permissions and need a game master's approval.
- The editor on the Scripts page knows the whole script API. Type a name and a dot, such as \`tokens.\`, to see what it offers; press Ctrl+Space anywhere for a list; rest the pointer on a name to read about it. Inside \`on('\` it lists the events, and wavy lines mark what will not work.
- The file \`sdk/campaign-forge.d.ts\` in the project is the same description, for your own editor. \`docs/scripting.md\` is the full reference and \`examples/scripts\` has more to copy.
- **Webhooks** in Settings send events to another service, and the HTTP API can do everything the app can. See [[People and settings]].

## Changing an outcome before it happens

Besides reacting to events, a game master's script can step in while something is being settled. \`damage(...)\` changes a hit, as the [[Straw padding]] does. \`rule(...)\` does the same for a roll, a fight's initiative, a token's move, a rest and a level-up: it can change the number, send a move elsewhere, or cancel with a reason the person is shown.

\`\`\`ts
rule('roll', (r) => r.add(1, 'Bless'), { entity: 'Pip', label: 'attack' });
rule('move', (m) => { if (m.to.x === 9 && m.by.role !== 'gm') m.cancel('The portcullis is down'); });
\`\`\`

This campaign's mod uses one: see [[Mods]].
`),
  page('Combat', `
# Combat

Press **Set up combat** in the Initiative panel on the Table page, add who is fighting and their initiative, and start. The panel then shows whose turn it is; **Next turn** moves on and counts rounds. Combatants can be hidden from players until they act.

## Damage and healing

During a fight, each combatant with a sheet shows its hit points in the Initiative panel. Press **Hit** beside one, type an amount and an optional type, and choose **Damage** or **Heal**. The sheet is updated and the log says what happened. Players can do this for their own character; game masters for anyone. Abilities whose roll is set to damage or healing do the same without the typing.

Damage comes off temporary hit points first and stops at zero; healing stops at the maximum. Which fields those are is set in **Settings, Combat**, so this works for any rule system.

## Items that change damage

A sheet carries **items**: other sheets, listed in its Items section, each in use or put away. A script can change a hit before it lands, for whoever has an item in use:

\`damage((hit) => hit.reduce(2), { item: 'Straw padding' })\`

That line is in the script "Tutorial: fire bolt", and the [[Training dummy]] carries [[Straw padding]]. Hit the dummy with Fire bolt and the log shows the roll and what the padding took off. Armour, wards with charges, resistances and magic weapons are all written this way: see [[Scripts]].

Scripts can run combat as well: stepping on the alarm plate in the hall starts a fight between [[Pip]] and the [[Sentry]], and scripts hear about every turn as it starts.

**Simulate this fight** runs the fight many times in a copy of the campaign, scripts included, and reports how often each side wins. Nothing at the table changes.

## Conditions that end by themselves

Add a condition to a sheet and give it a number of rounds: it counts down as each round of a fight begins and removes itself, with a line in the log. [[Pip]] starts "steady" for three rounds, so start a fight and press Next a few times to watch it go. A sheet that is "concentrating" is told the save it needs whenever it takes damage, and loses concentration when it goes down.

## How hard is this fight?

An encounter block lists a fight's monsters, and a button brings them onto the map. When the monsters' sheets carry a challenge rating (\`cr\`) or experience (\`xp\`) and the players' characters a level, the block also rates the fight by the 2014 and the 2024 guidelines. This one pits three of the gallery's motes and the [[Sentry]] against [[Pip]]:

\`\`\`encounter
3 Mote
Sentry
\`\`\`
`),
  page('The compendium', `
# The compendium

The **Compendium** page is a library of ready-made monsters, spells, items and rules. Search it, read an entry, and press **Add to this campaign** to copy it into your sheets, where you can change it freely.

The server comes with the D&D 5e System Reference Document. Someone who runs the server can add or remove packs on the account page, and a pack is a plain JSON file, so you can write one for any system. Packs can bring sheet templates with them.

Scripts can search the compendium and add entries too, for example to spawn a monster by name.
`),
  page('Sessions and time', `
# Sessions and time

## Sessions

The **Sessions** page is for planning. Give a session a date, and players say whether they are coming. Game masters keep private preparation notes; the recap is for everyone. Start a session when you sit down and end it when you stop: what happened in between is kept with it.

## Replay

**Replay** steps through the campaign's history event by event and shows the table as it was at any point.

## The calendar

The campaign has its own clock, shown in the top bar. Game masters move it forward from there. Set up your world's months and weekdays in **Settings, Calendar**. Scripts hear when time passes, so a long rest can heal the party and torches can burn down.

## Recaps that write themselves

After a session ends, open it and press **Draft from what happened**. The draft is built from the log between the session's start and end: the fights and who hurt whom, quests, levels and loot, and the rolls worth remembering. Only what players saw goes in. Rewrite it into a story, save it, and **Post the recap** announces it, which is how it reaches a chat channel (see [[Beyond the table]]).

A planned session with a time also announces itself once in the day before it starts, with who has yet to answer.
`),
  page('People and settings', `
# People and settings

## People and roles

Invite people with the invite code in **Settings, People**. Each member is a game master, a player or a spectator:

- **Game masters** see and change everything.
- **Players** see what the party can see, edit their own sheets and move their own tokens.
- **Spectators** watch.

To try this, give the code to a friend, or sign in as a second account in a private browser window. Then make them the owner of a sheet.

## Settings

The list down the side of the Settings page jumps to each section: the campaign's details, music, sound effects, animations, map tiles, people, calendar, webhooks, API keys, and deleting the campaign.

## Themes

**Your account and theme**, under your name in the top bar, changes how the site looks for you alone. Medieval is the default, Candlelight is its dark twin, and Light and Dark are plain. You can also upload your own; \`docs/themes.md\` shows the format.

## Files, keys and the command line

- **Export to file** in Settings saves the whole campaign as JSON. **Import from file** on your list of campaigns makes a new campaign from one.
- An **API key** lets a program act as you. The HTTP API is described in \`docs/api.md\`.
- The command line tool pulls a campaign into a folder of files and pushes your edits back, so a campaign can be kept in Git. See \`docs/cli.md\`.

## More in Settings

**Mods** installs and removes one-file bundles of house rules: see [[Mods]]. **Webhooks** sends events elsewhere, including to Discord and Slack, and **API keys** are what an AI assistant or a script of your own signs in with: see [[Beyond the table]].
`),
  page('Quests, levels and treasure', `
# Quests, levels and treasure

## The quest log

**Quests** in the top bar lists what the party is doing. A quest is a sheet of kind "quest", so it has notes, can be linked with double brackets, and can be hidden until the party hears of it. This campaign has one: [[Finish the tour]].

- The game master adds objectives and ticks them off. Everyone sees the bar fill.
- A quest can promise experience, coins and anything else. **Complete and pay out** shares the experience between the players' characters and puts the coins in the treasury.
- The open quests also show beside the map.

## Levels

A character takes levels in **paths**. A path is a sheet that lists what each level gives: [[Mage]] is one. Open it to see its table, and **Edit the path** to see how it is written.

- **Make a character** on the Sheets page walks through choosing paths, setting scores and making the choices the paths offer.
- **Level up** on a character's sheet shows what the next level gives before you take it. It appears when the campaign allows another level.
- Under Settings, *Levels and coins*, the game master chooses whether levels come at milestones or from experience. This campaign uses milestones: on the Quests page, "The party reaches level 4" lets [[Pip]] level up.
- The same section copies the classes, species and backgrounds of a rules pack into the campaign.

## Pools and rests

[[Pip]] has a pool called *Second wind*. An ability can be set to spend from a pool, and stops working when the pool is empty. A short or long rest brings pools back, each at the rest it names. A long rest also restores hit points.

## Treasure

The **Party treasury** on the Quests page holds shared coins and finds. Anyone playing can add to it, share the coins out evenly, or hand a find to a character.

## From a script

Scripts can do all of it: \`quests.objective('Finish the tour', 'Walk the hall', true)\`, \`party.xp(300)\`, \`party.loot({ coins: { gp: 20 }, items: ['Brass key'] })\`, \`entities.levelUp(id, 'Mage')\`. They also hear \`quest.completed\`, \`entity.leveled\` and \`entity.rested\`.
`),
  page('Mods', `
# Mods

A mod is one file that changes how a campaign plays. It can carry scripts (house rules, commands), sheets (classes, items, monsters, pages), sheet templates, settings its author leaves for you to fill in, and **panels and buttons** that appear in the app. This campaign has one installed, called "Table tools". Open **Settings** and scroll to **Mods** to see it, change its settings, switch it off or remove it.

## What Table tools adds

- **A panel beside the map**, "Weather", which everyone sees. Its button "Look at the sky" says what the weather is. As game master you also have "Change the weather" under Shortcuts: it picks a new sky from the list in the mod's settings and rewrites the panel for everyone.
- **A button on every character sheet**, "Inspire". Press it on [[Pip]]: a panel appears on that sheet saying Pip is inspired, with a button to spend it. While inspired, Pip's next roll gets the bonus set in the mod's settings, and the log says why.
- **A rule**: the bonus above is a \`rule('roll', ...)\` in the mod's script, the same hook any script can use.

## How it is made

A mod file lists its panels and buttons. A button names a command from one of the mod's scripts; pressing it runs that command as whoever pressed it. On a sheet, the sheet's id is passed along. A script fills a panel with \`panels.set(id, { title, body, buttons })\`, for everyone or for one sheet. The text is Markdown, so it can link to sheets and hold tables.

\`\`\`json
{
  "panels": [{ "id": "weather", "title": "Weather", "body": "Clear skies.", "buttons": [{ "label": "Look at the sky", "command": "sky" }] }],
  "buttons": [{ "label": "Inspire", "command": "inspire", "where": "sheet", "kinds": ["character"] }]
}
\`\`\`

Open **Scripts** to read "Table tools: Weather" and "Table tools: Inspiration". To make a mod of your own, Settings, Mods, "Make a mod from this campaign" packs the scripts and sheets you tick into a file. A mod's scripts act with a game master's authority, so install only mods you trust or have read.
`),
  page('Beyond the table', `
# Beyond the table

## A screen for the room

**Open the display**, under **View** in the top bar, opens the map and the turn order with nothing else, showing only what players may see. Put that window on a television or a projector when you play in person. The last roll appears large at the bottom for a few seconds.

**View as a player**, in the same menu, switches your own view to what players get, anywhere in the app, so you can check that a secret is still a secret.

## Phones

Players can follow along on a phone: the page becomes one column, with the map on top and their character, the quests, the turn order and the log below it.

## Discord and Slack

In **Settings**, **Webhooks**, paste the address of a Discord or Slack webhook. Rolls, chat, quests, level-ups, a reminder the day before each planned session and the recaps you post arrive in that channel as ordinary messages. Choose "what players can see" for a channel players read.

## AI assistants

The server speaks the Model Context Protocol at \`/mcp\`, so an assistant such as Claude can read and run a campaign: look up sheets, roll, move tokens, tick quest objectives, and turn a session's log into a recap. It signs in with one of your **API keys** (Settings) and can do exactly what you can, no more. A player's assistant cannot read your notes.

## Your own tools

Everything the app does goes through an HTTP and WebSocket API that your own programs can use with the same keys. The command line tool pulls a campaign into files and pushes changes back.
`),
];

const CHARACTER_FIELDS = [
  { key: 'level', label: 'Level', type: 'number', group: 'Basics', default: 1 },
  { key: 'role', label: 'Calling', type: 'select', group: 'Basics', options: ['Fighter', 'Mage', 'Rogue', 'Healer'] },
  { key: 'hp', label: 'Hit points', type: 'number', group: 'Combat', default: 10 },
  { key: 'hp_max', label: 'Hit point maximum', type: 'number', group: 'Combat', default: 10 },
  { key: 'attack', label: 'Attack bonus', type: 'formula', group: 'Combat', formula: '@level + 2' },
  { key: 'sword', label: 'Sword', type: 'dice', group: 'Combat', formula: '1d20 + @attack' },
  { key: 'gear', label: 'Gear', type: 'longtext', group: 'Notes' },
];

const SHEETS = [
  {
    id: 'mage', kind: 'class', name: 'Mage', visibility: 'party', gmData: {},
    data: { path: { group: 'Calling', counts: true, follows: '', levels: [
      { level: 1, grants: [{ type: 'field', fields: 'hp_max, hp', op: 'add', value: '8', label: 'Hit points' }, { type: 'text', field: 'role', op: 'set', value: 'Mage' }, { type: 'feature', name: 'Spark', text: 'You can light a candle by looking at it.' }, { type: 'resource', name: 'Second wind', max: '1', per: 'short' }] },
      { level: 2, grants: [{ type: 'field', fields: 'hp_max, hp', op: 'add', value: '1d8', label: 'Hit points' }, { type: 'feature', name: 'Bookish', text: 'You read twice as fast as anyone you know.' }] },
      { level: 3, grants: [{ type: 'field', fields: 'hp_max, hp', op: 'add', value: '1d8', label: 'Hit points' }, { type: 'resource', name: 'Second wind', max: '2', per: 'short' }] },
      { level: 4, grants: [{ type: 'field', fields: 'hp_max, hp', op: 'add', value: '1d8', label: 'Hit points' }, { type: 'choice', name: 'A new trick', pick: 1, repeat: false, options: [
        { name: 'Frost', text: 'Cold instead of fire.', grants: [{ type: 'ability', ability: { name: 'Frost bolt', description: 'Whatever stands there takes the roll as cold damage.', target: 'cell', animation: '', roll: '2d6', effect: 'damage', damageType: 'cold' } }] },
        { name: 'Sturdy', text: 'Four more hit points.', grants: [{ type: 'field', fields: 'hp_max, hp', op: 'add', value: '4', label: 'Hit points' }] },
      ] }] },
    ] } },
    body: 'A **path**: what a mage gains level by level. [[Pip]] is three levels along it.\n\nThe table above is read from the path, and "Edit the path" shows how it is written. [[Quests, levels and treasure]] explains the rest.',
  },
  {
    id: 'quest-tour', kind: 'quest', name: 'Finish the tour', visibility: 'party', gmData: {},
    data: { status: 'open', giver: 'Pip', xp: 0, coins: { gp: 10 }, reward: 'The run of the hall', objectives: [
      { text: 'Walk the hall', done: false, optional: false }, { text: 'Read the guide', done: false, optional: false }, { text: 'Break something on purpose', done: false, optional: true },
    ] },
    body: 'A quest is a sheet like any other. See it in the log under **Quests**, and read [[Quests, levels and treasure]] for what the buttons there do.',
  },
  {
    id: 'treasury', kind: 'treasury', name: 'Party treasury', visibility: 'party', gmData: {},
    data: { gp: 12, sp: 30, loot: [{ name: 'Brass key', qty: 1, note: 'Found under the training dummy' }] },
    body: 'What the party holds in common. It is kept on the **Quests** page.',
  },
  {
    id: 'pip', kind: 'character', name: 'Pip', visibility: 'party', gmData: { secret: 'Afraid of geese.' },
    data: {
      level: 3, role: 'Mage', hp: 18, hp_max: 24, gp: 5,
      paths: [{ name: 'Mage', level: 3 }],
      resources: [{ name: 'Second wind', max: 2, spent: 0, per: 'short' }],
      // "steady" ends by itself after three rounds of a fight; see the Combat page.
      conditions: ['steady'], condition_rounds: { steady: 3 },
      features: [{ name: 'Spark', text: 'You can light a candle by looking at it.', source: 'Mage 1' }, { name: 'Bookish', text: 'You read twice as fast as anyone you know.', source: 'Mage 2' }], gear: '- A battered staff\n- **Three** fire bolt scrolls\n- A map of the hall',
      abilities: [
        { name: 'Fire bolt', description: 'Pick a place on the map. Whatever stands there takes the roll as fire damage.', target: 'cell', animation: 'Fireball', roll: '2d6', effect: 'damage', damageType: 'fire' },
        { name: 'Second wind', description: 'Catch your breath and heal. Spends from the pool of the same name, which a short rest refills.', target: 'none', animation: '', roll: '1d8 + 2', effect: 'heal', damageType: '', resource: 'Second wind', cost: 1 },
      ],
    },
    body: 'Pip is the tutorial\'s hero, here to be dragged around [[The training hall]].\n\nThe buttons under **Abilities** are explained in [[Abilities and animations]]. The fields above come from the "character" template: see [[Sheets and templates]].',
  },
  {
    id: 'dummy', kind: 'monster', name: 'Training dummy', visibility: 'party', gmData: {}, data: { hp: 30, hp_max: 30, items: [{ id: 'padding', equipped: true }] },
    body: 'Straw, sackcloth and patience. It carries [[Straw padding]], listed under Items above, which takes 2 off every hit. See [[Combat]].',
  },
  {
    id: 'padding', kind: 'item', name: 'Straw padding', visibility: 'party', gmData: {}, data: { soaks: 2 },
    body: 'An item is a sheet like any other. Whoever has this one in use takes 2 less from every hit, because the script "Tutorial: fire bolt" has a damage handler written for it. Untick "In use" on the [[Training dummy]] and hit it again to see the difference.',
  },
  {
    id: 'mote', kind: 'monster', name: 'Mote', visibility: 'party', gmData: {}, data: { hp: 4, hp_max: 4, cr: '1/4' },
    body: 'A speck of loose magic that drifts about [[The training hall]]\'s gallery. Its sheet carries a challenge rating (the "cr" field), which is how an encounter on a page can say how hard it is.',
  },
  {
    id: 'sentry', kind: 'monster', name: 'Sentry', visibility: 'gm', gmData: { tactics: 'Hops toward whoever trips the alarm.' }, data: { hp: 12, hp_max: 12, cr: 1 },
    body: 'Only game masters can see this sheet. It guards the alarm plate in [[The training hall]].',
  },
];

// ---- scripts -----------------------------------------------------------------------------

const SCRIPTS = [
  {
    name: 'Tutorial: fire bolt',
    source: `// "Fire bolt" on Pip's sheet is set to deal its roll as fire damage, so the server takes it off
// whoever stands where it lands. Nothing here does arithmetic on hit points.

// The dummy carries an item, "Straw padding". This runs for whoever has that item in use, before
// the hit lands, and takes 2 off it.
damage((hit) => hit.reduce(2), { item: 'Straw padding' });

// Afterwards, everyone hears what happened.
on('damage.dealt', (event) => {
  const { target, down, hpMax } = event.payload;
  if (target.name !== 'Training dummy' || !down) return;
  combat.heal(target.name, hpMax ?? 30);
  chat.send('The training dummy bursts into flames, and is quietly replaced with a new one.');
});

// "Second wind" is set to heal, so only the flourish is left to do here.
ability('Second wind', (event) => {
  if (event.payload.tokenId) animations.play('Healing light', { from: event.payload.tokenId });
});
`,
  },
  {
    name: 'Tutorial: alarm plate',
    source: `// Runs for an area on the map, by name. The area itself has no actions: everything it does is here.

area('4. The alarm plate', {
  enter: (event) => {
    const { token, mapId } = event.payload;
    // Only a token with an owned sheet sets it off, so the sentry can stand on its own plate.
    if (!token?.entityId || !entities.get(token.entityId).ownerId) return;
    audio.effect('Alarm');
    animations.play('Shockwave', { from: token.id });

    // The sentry comes running: tokens moved by a script travel like any other.
    const sentry = tokens.list(mapId).find((t) => t.label === 'Sentry');
    if (sentry) tokens.move(sentry.id, token.x + 2, token.y);

    // Start a fight, unless one is already running.
    if (!combat.get().active) {
      combat.start([
        { name: token.label, tokenId: token.id, entityId: token.entityId, initiative: roll('1d20', { label: \`\${token.label}: initiative\` }).total },
        ...(sentry ? [{ name: 'Sentry', tokenId: sentry.id, entityId: sentry.entityId, initiative: roll('1d20', { label: 'Sentry: initiative' }).total }] : []),
      ]);
    }
    chat.send('Step 4. An alarm! The sentry hops over and initiative is rolled: see the Initiative panel. All of that was a script reacting to this area. Press "End combat" when you are done, then click the door, which is square 5.');
  },
});
`,
  },
  {
    name: 'Tutorial: commands',
    source: `// Commands are typed in the log with an exclamation mark: !tour, !reset.

command('tour', () => {
  chat.send('The tour: 1. Start here. 2. The shrine. 3. The range. 4. The alarm plate. 5. The locked door. 6. The vault. 7. The stairs. Drag Pip onto each in turn, and read "Start here" in Sheets.');
});

// Where everyone stands at the start. state remembers values between runs; here it is not needed.
const places: Record<string, [number, number]> = { Pip: [2, 6], 'Training dummy': [10, 10], Sentry: [17, 11], Wisp: [23, 4] };

command('reset', (_args, ctx) => {
  if (ctx.role !== 'gm') return chat.send('Only a game master can reset the hall.');
  const map = maps.list().find((m) => m.name === 'The training hall');
  if (!map) return;
  if (combat.get().active) combat.end();
  for (const token of tokens.list()) {
    const place = places[token.label];
    if (!place) continue;
    if (token.mapId === map.id) tokens.move(token.id, place[0], place[1]);
    else {
      // It took the stairs. A token cannot be carried between maps by hand, so it is made again downstairs.
      tokens.remove(token.id);
      tokens.create({ mapId: map.id, entityId: token.entityId, label: token.label, x: place[0], y: place[1], color: token.color, motion: token.motion });
    }
  }
  if (maps.active()?.id !== map.id) campaign.setActiveMap(map.id);
  audio.ambience();
  // Shut the door, cover the vault, and let the once-only actions happen again.
  const door = maps.area(map.id, '5. The locked door');
  const vault = maps.area(map.id, '6. The vault');
  if (door) { maps.setTiles(map.id, door.cells, 'Wooden door'); maps.resetArea(map.id, door.name); }
  if (vault) { maps.hide(map.id, vault.cells); maps.resetArea(map.id, vault.name); }
  combat.heal('Training dummy', 1000);
  chat.send('The hall is as it was. Drag Pip onto square 1 to begin.');
});
`,
  },
];

/** The tutorial as an export file. Track files are made by the caller: see TUTORIAL_SOUNDS. */
export function tutorialCampaign() {
  const preset = (name: string, steps: unknown[]) => ({ name, steps, sound: '' });
  return {
    format: 'campaign-forge/v1',
    campaign: {
      name: 'Tutorial: the training hall', system: 'Any',
      description: 'A guided tour of Campaign Forge. Open the Table and drag Pip onto square 1, or read "Start here" in Sheets.',
      activeMapId: 'hall',
      // Pip is level 3, so the next milestone lets Pip level up.
      progression: { mode: 'milestone', partyLevel: 3, scores: { fields: '', array: '', roll: '' } },
    },
    sessions: [{
      title: 'Session zero: learn the table', scheduledAt: null, status: 'planned',
      recap: 'Recaps are for everyone. Write what happened after you play; Markdown works here too.',
      gmNotes: '## A checklist for the tour\n\n1. Walk Pip through the seven squares on the map.\n2. Use both abilities on Pip\'s sheet.\n3. Read one of the tutorial scripts and change a line.\n4. Add a monster from the Compendium and put its token on the map.\n5. Open Map settings and turn on line of sight.\n6. Invite a second account and make it the owner of a sheet.\n\nThese notes are only for game masters.',
    }],
    templates: [
      { kind: 'character', name: 'Character', fields: CHARACTER_FIELDS },
      { kind: 'monster', name: 'Monster', fields: [{ key: 'hp', label: 'Hit points', type: 'number', default: 10 }, { key: 'hp_max', label: 'Hit point maximum', type: 'number', default: 10 }] },
    ],
    animations: [
      preset('Fireball', [
        { type: 'projectile', color: '#ff7a1a', size: 0.6, duration: 0.55, at: 'to', trail: true, together: false },
        { type: 'burst', color: '#ff5a00', size: 3.5, duration: 0.6, at: 'to', trail: false, together: false },
        { type: 'ring', color: '#ffd166', size: 4, duration: 0.7, at: 'to', trail: false, together: true },
      ]),
      preset('Healing light', [
        { type: 'glow', color: '#7dffb0', size: 1.6, duration: 1.1, at: 'from', trail: false, together: false },
        { type: 'ring', color: '#d4ffe6', size: 1.8, duration: 0.9, at: 'from', trail: false, together: true },
      ]),
      preset('Shockwave', [
        { type: 'ring', color: '#e8eef4', size: 5, duration: 0.7, at: 'from', trail: false, together: false },
        { type: 'ring', color: '#e8eef4', size: 3.5, duration: 0.6, at: 'from', trail: false, together: true },
      ]),
    ],
    tiles: [
      { id: 'wall', name: 'Stone wall', color: '#6b6f76', blocksSight: true, blocksMove: true },
      { id: 'door', name: 'Wooden door', color: '#8a5a2b', blocksSight: true, blocksMove: true },
      { id: 'open', name: 'Open door', color: '#c9a36a', blocksSight: false, blocksMove: false },
      { id: 'water', name: 'Water', color: '#2f6f9f', blocksSight: false, blocksMove: false },
    ],
    tracks: [
      { id: 'track-hall', name: 'Hall ambience', kind: 'music', volume: 0.5, loop: true, fadeIn: 2, fadeOut: 2 },
      { id: 'track-shrine', name: 'Shrine song', kind: 'music', volume: 0.6, loop: true, fadeIn: 1.5, fadeOut: 3 },
      { id: 'track-chime', name: 'Chime', kind: 'effect', volume: 0.8, loop: false },
      { id: 'track-alarm', name: 'Alarm', kind: 'effect', volume: 0.7, loop: false },
    ] as Record<string, unknown>[],
    entities: [...GUIDE, ...SHEETS],
    maps: [hall(), gallery()],
    tokens: [
      { id: 't-pip', mapId: 'hall', entityId: 'pip', label: 'Pip', x: 2, y: 6, size: 1, color: '#3b82c4', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0 },
      { id: 't-dummy', mapId: 'hall', entityId: 'dummy', label: 'Training dummy', x: 10, y: 10, size: 1, color: '#b08d57', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0, motion: { style: 'none' } },
      { id: 't-sentry', mapId: 'hall', entityId: 'sentry', label: 'Sentry', x: 17, y: 11, size: 1, color: '#c0392b', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0, motion: { style: 'hop', speed: 5 } },
      { id: 't-mote-1', mapId: 'gallery', entityId: 'mote', label: 'Mote', x: 6, y: 2, size: 1, color: '#e9c46a', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0 },
      { id: 't-mote-2', mapId: 'gallery', entityId: 'mote', label: 'Mote', x: 7, y: 3, size: 1, color: '#e9c46a', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0 },
      { id: 't-mote-3', mapId: 'gallery', entityId: 'mote', label: 'Mote', x: 8, y: 5, size: 1, color: '#e9c46a', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0 },
      { id: 't-wisp', mapId: 'hall', entityId: null, label: 'Wisp', x: 23, y: 4, size: 1, color: '#9b8cff', hidden: false, imageUrl: null, sight: 0, light: 0, darkvision: 0, motion: { style: 'blink', speed: 4 } },
    ],
    scripts: SCRIPTS.map((s) => ({ ...s, enabled: true, runAs: 'gm', status: 'approved' })),
  };
}

/** The mod the tutorial installs: a panel beside the map, a button on character sheets, and a rule behind them. */
export function tutorialMod() {
  return {
    format: 'campaign-forge-mod', id: 'table-tools', name: 'Table tools', version: '1.0.0', author: 'Campaign Forge',
    description: 'Shows what a mod can add: a weather panel beside the map, an Inspire button on character sheets, and a rule that makes inspiration count.',
    settings: [
      { key: 'skies', label: 'Kinds of weather', type: 'text', default: 'Clear skies, Light rain, Thick fog, A howling gale', help: 'Separated by commas. "Change the weather" picks one of these.' },
      { key: 'bonus', label: 'Bonus an inspired character adds to its next roll', type: 'number', default: 2 },
    ],
    panels: [
      { id: 'weather', title: 'Weather', where: 'table', for: 'everyone', body: 'Clear skies.\n\nThis panel comes from the mod "Table tools". The page [[Mods]] explains how.', buttons: [{ label: 'Look at the sky', command: 'sky' }] },
      { id: 'inspiration', title: 'Inspiration', where: 'sheet', kinds: ['character'], for: 'everyone', body: '' },
    ],
    buttons: [
      { label: 'Change the weather', command: 'weather', where: 'table', for: 'gm' },
      { label: 'Inspire', command: 'inspire', where: 'sheet', kinds: ['character'], for: 'everyone' },
    ],
    scripts: [
      {
        name: 'Weather',
        source: `// The panel "weather" is declared in the mod file. This script decides what it says.
const skies = () => String(settings.get('skies') || 'Clear skies').split(',').map((s) => s.trim()).filter(Boolean);

command('weather', (_args, ctx) => {
  if (ctx.role !== 'gm') return chat.send('Only the game master changes the weather.');
  // Never the weather it already is.
  const now = state.get('sky') || skies()[0];
  const options = skies().filter((s) => s !== now);
  const sky = options[roll('1d' + Math.max(1, options.length), { silent: true }).total - 1] || skies()[0];
  state.set('sky', sky);
  panels.set('weather', { body: sky + '.\\n\\nThis panel comes from the mod "Table tools". The page [[Mods]] explains how.' });
  chat.send('The weather turns: ' + sky.toLowerCase() + '.');
});

command('sky', (_args, ctx) => {
  chat.send(ctx.user.name + ' looks up: ' + String(state.get('sky') || skies()[0]).toLowerCase() + '.');
});
`,
      },
      {
        name: 'Inspiration',
        source: `// The "Inspire" button sits on character sheets, so the sheet's id arrives as the last argument.
const inspired = () => state.get<string[]>('inspired') || [];

command('inspire', (args) => {
  const sheet = entities.get(args[args.length - 1]);
  if (!inspired().includes(sheet.id)) state.set('inspired', [...inspired(), sheet.id]);
  panels.set('inspiration', {
    body: '**' + sheet.name + ' is inspired.** The next roll made from this sheet gets +' + (Number(settings.get('bonus')) || 0) + '.',
    buttons: [{ label: 'Let it go', command: 'uninspire' }],
  }, { sheet: sheet.id });
  chat.send(sheet.name + ' is inspired.');
});

command('uninspire', (args) => {
  const id = args[args.length - 1];
  state.set('inspired', inspired().filter((x) => x !== id));
  panels.clear('inspiration', { sheet: id });
});

// A rule steps in before a roll is logged. Spending the inspiration is left to the event below,
// because a rule may only change the thing it was asked about.
rule('roll', (r) => {
  if (r.sheet && inspired().includes(r.sheet.id)) r.add(Number(settings.get('bonus')) || 0, 'Inspiration');
});

on('dice.rolled', (e) => {
  const spent = (e.payload.notes || []).some((n) => n.text === 'Inspiration');
  if (!spent) return;
  for (const id of inspired()) panels.clear('inspiration', { sheet: id });
  state.set('inspired', []);
});
`,
      },
    ],
  };
}
