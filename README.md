# Campaign Forge

A self-hosted virtual tabletop and campaign manager for people who would rather script their
game than click through it. It works with any game system: D&D, Pathfinder, or your own rules.

- **Quests and treasure**: a quest log everyone can see, with objectives, rewards that pay
  themselves out on completion, and a party treasury for shared coins and finds.
- **Characters that level up**: a guided builder and a level-up dialog driven by *paths*, sheets
  that say what each level gives (hit points, features, abilities, choices, subclasses). Pools such
  as spell slots are spent by abilities and come back with a short or long rest. Levels come at
  milestones or from experience. The D&D 5e classes, species and backgrounds ship ready to use in
  both the 2014 and the 2024 rules, and your own are a few lines of JSON.
- **Recaps that write themselves, and a channel that hears about it**: after a session, draft the
  recap from what the log recorded. Point a webhook at Discord or Slack and rolls, quests, recaps
  and a reminder the day before each session arrive there as readable messages.
- **Mods**: one file bundles house rules, commands, classes, items and pages, with settings the
  game master fills in and its own panels and buttons beside the map and on sheets. Install, update, switch off or remove it per campaign, or pack your own
  campaign's scripts and sheets into one to share. Scripts can step into rolls, initiative, moves,
  rests and level-ups as well as damage. See [docs/mods.md](docs/mods.md).
- **Maps from files and pictures**: import a Universal VTT file (.dd2vtt, .uvtt) for the picture,
  grid and walls in one go, or let the app find the walls in any map picture. Stairs carry tokens
  between the maps that make up one place's floors. Measure bursts, cones, lines and cubes and see
  who stands in them.
- **Tools for AI assistants**: an MCP endpoint lets an assistant read and run the campaign with
  one person's API key and exactly that person's permissions.
- **A screen for the table, and the players' view**: open the display on a television for the map
  and turn order as players may see them; a game master can switch to "View as a player" anywhere.
- **Encounters on the page**: list a fight's monsters in any page and bring them onto the map
  with one click. Each gets its own token and hit points, and initiative is rolled for everyone.
- **Attack rolls, saves and conditions**: an ability can roll to hit against armour, ask its
  targets for a saving throw, and deal half or nothing on a save. It can strike several times,
  run out until a rest, recharge on a die, and count as magical. Sheets carry conditions, which
  can end by themselves after a number of rounds; concentration is checked when its holder is hit.
  Encounters are rated by the 2014 and 2024 difficulty guidelines.
- **Tables to roll on**: head a table's first column with a die and the page gets a Roll button.
- **Maps seen from an angle**: a square grid can be drawn isometric, as diamonds with tokens
  standing on them, to sit over a picture drawn that way. Fog, walls and sight work as usual.
  `examples/campaigns/isometric-crypt.campaign.json` is a small one to import and try.
- **Whole campaigns in one file**: export a campaign with its pictures and sounds and import it
  on another server. Notes and sheets can show uploaded pictures.
- **Live table**: a shared square or hex map with tokens, walls that fill cells or run thin along
  their edges, fog of war, line of sight and light, drawing and measuring tools, an initiative
  tracker, dice that tumble across the map, and a dice and chat log, synced to everyone as it
  happens.
- **The party at a glance**: beside the map, a list of who is playing, who is connected right
  now, and each character's hit points, armour and level (read from the sheet fields `hp`,
  `hp_max`, `ac` and `level`). Click a character to read their sheet without leaving the table.
- **Music and ambience**: upload tracks, give each map its own ambience, and set volume, loop
  points, and fade in and out per track. Sound effects play over the music without interrupting
  it. Everyone hears the same thing, and scripts can change it, for example to boss music when
  someone steps into the boss room.
- **Maps you build and wire up**: make your own tiles (a colour or a picture, blocking sight,
  movement or both) and paint maps with them. Mark out areas that react when tokens walk in or
  out, or when someone clicks them: write in the log, change the music, lift the fog, swap tiles
  to open a door, or run a script.
- **A tutorial campaign**: "Start the tutorial" on your list of campaigns makes a small campaign
  to play through alone: a map with six stations that each show a feature, and guide pages for
  the rest.
- **Damage that works itself out**: deal damage or healing from the Initiative panel or from an
  ability, and it comes off the right sheet's hit points. Sheets carry items, and a script
  written for an item can change the hit before it lands: armour, wards, resistances, weapons.
- **Tokens that walk**: tokens travel smoothly to where they are moved, on every screen. Each
  token can glide, hop or blink at its own speed, and show its own picture or sprite strip for
  standing and for walking in each direction.
- **Abilities and animations**: give a sheet abilities, each a button. Clicking one can roll dice,
  ask you to aim on the map, and play an animation everyone sees, such as a fireball flying from
  your token to where it lands. Scripts can listen for an ability on one character and take it
  from there.
- **Roles and secrets**: game masters, players and spectators. Hidden tokens, GM-only sheets and
  secret fields are filtered on the server, so they never reach a player's browser. A hidden
  sheet can be shown to chosen players only: a handout, or a secret for one of them.
- **Sheets for anything**: characters, monsters, items, places and quests are free-form sheets.
  Templates give a kind of sheet typed fields, formulas (`floor((@str - 10) / 2)`) and roll
  buttons. Every sheet has notes that link to other sheets with `[[their name]]`.
- **Compendium**: installable rule packs. The D&D 5e SRD ships with the server in both editions:
  the 2014 rules (SRD 5.1) and the 2024 rules (SRD 5.2.1), under CC BY 4.0.
- **Scripting**: TypeScript that runs on the server in a WebAssembly sandbox and reacts to what
  happens at the table. Traps, monster behaviour, ongoing effects, map generation. Players can
  write scripts too; a game master approves each one and it runs with its author's permissions.
  The editor completes names, shows documentation and parameter hints, and checks types as you
  write.
- **Sessions and time**: plan sessions, collect answers, keep preparation notes, write recaps,
  and replay any session from the event log. An in-game calendar with your own months.
- **Undo, replay and simulation**: step back through changes, watch what happened, and play a
  fight a hundred times against your scripts before you run it.
- **Themes**: a manuscript look by default (Medieval), its night-time twin (Candlelight), and plain
  light and dark; or upload your own as a small JSON file of colours and
  fonts. Each person chooses for themselves. See [docs/themes.md](docs/themes.md).
- **Open at every edge**: an HTTP and WebSocket API with personal keys, signed outgoing
  webhooks, and a command line tool that keeps a campaign as a folder of files you can put in
  Git.

## Run it

With Docker:

```sh
docker compose up -d
```

Then open http://localhost:3000 and create the first account. The first account is the server's
administrator. Data lives in the `campaign-forge-data` volume: a SQLite file and uploaded images.

Without Docker (Node 22 and pnpm 10):

```sh
pnpm install
pnpm build      # builds the web client and the command line tool
pnpm start      # serves the app and API on http://localhost:3000
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | `3000`, `0.0.0.0` | Where to listen |
| `DATABASE_PATH` | `./data/campaign-forge.db` | SQLite database file (relative to `apps/server`) |
| `DATABASE_URL` | unset | A `postgres://` URL. When set, PostgreSQL is used instead of SQLite. |
| `ASSETS_DIR` | `./data/assets` | Where uploaded map backgrounds and token art are kept |
| `PACKS_DIR` | `packs` | Compendium packs installed at startup. Point it at an empty folder for none. |
| `ALLOW_REGISTRATION` | `true` | Set to `false` to stop new sign-ups. The first account can always be created. |
| `TRUST_PROXY` | `false` | Set to `true` behind a reverse proxy, so sign-in limits count the visitor's address rather than the proxy's |
| `WEBHOOK_ALLOW_PRIVATE` | `false` | Set to `true` to let webhooks call addresses on your own network |

Put it behind a reverse proxy with TLS before exposing it to the internet. The proxy must pass
WebSocket upgrades for `/api/`.

There is no email. When someone forgets their password, an administrator makes them a reset
link under **Account → Accounts on this server** and passes it on.

## A first script

In a campaign, open **Scripts**, start a new script and paste:

```ts
on('token.moved', (e) => {
  const { token } = e.payload;
  if (token.x !== 5 || token.y !== 4 || !token.entityId) return;
  const target = entities.get(token.entityId);
  const damage = roll('2d6', { label: 'Spike trap' }).total;
  entities.update(target.id, { data: { hp: (target.data.hp as number) - damage } });
  chat.send(`${target.name} steps on a pressure plate and takes ${damage} damage.`);
});
```

Anything with a sheet that moves onto cell 5,4 now takes damage. More in
[docs/scripting.md](docs/scripting.md) and [examples/scripts](examples/scripts).

## A campaign as files

```sh
pnpm cli login http://localhost:3000
pnpm cli pull "Lost Mine" lost-mine
cd lost-mine && git init          # sheets, maps, scripts and notes as JSON, TypeScript and Markdown
# ...edit...
pnpm cli push
```

A push sends only what you changed and tells you if someone changed the same thing at the table
in the meantime. See [docs/cli.md](docs/cli.md).

## Develop

```sh
pnpm dev        # API on :3000, web client with hot reload on :5173
pnpm test       # dice, grids, formulas, the API, permissions, the sandbox, sync
pnpm typecheck
```

Server tests run on SQLite by default. To run them on PostgreSQL, set `TEST_DATABASE_URL` and
run `pnpm --filter @campaign-forge/server test:postgres`.

| Path | What it is |
|---|---|
| `packages/core` | Shared types, the dice engine, grid geometry and vision, templates, the calendar, notes parsing, and the reducer that folds events into client state |
| `apps/server` | Fastify API, storage, the game engine, the script sandbox, webhooks, the simulator |
| `apps/web` | React client |
| `apps/cli` | The `campaign-forge` command line tool |
| `sdk/campaign-forge.d.ts` | Types for the script API, for writing scripts in your own editor |
| `examples/scripts` | Example scripts, type-checked and loaded by the test suite |
| `packs` | Compendium packs that ship with the server; `tools/build-srd-pack.mjs` rebuilds the SRD pack |
| `docs` | [Architecture](docs/architecture.md), [scripting](docs/scripting.md), [API](docs/api.md), [command line](docs/cli.md), [themes](docs/themes.md) |

## Status

Version 0.2. Everything on the original roadmap is built and tested; what could come next is
listed at the end of [docs/architecture.md](docs/architecture.md).

MIT licensed. The bundled SRD pack is CC BY 4.0; see [packs/NOTICE.md](packs/NOTICE.md).
