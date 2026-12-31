# Architecture

## From tabletop to requirements

| At the table | In the system |
|---|---|
| A game master, players, onlookers | Accounts, campaigns, invite codes, roles (`gm`, `player`, `spectator`) |
| GM notes, hidden monsters, unexplored map | Visibility decided per sheet, field, token and map cell, enforced on the server |
| Character sheets, NPCs, monsters, items, places, quests | Entities ("sheets"): a `kind`, an owner, public `data`, secret `gmData`, and a `body` of notes |
| The rulebook's character sheet | Templates: typed fields, formulas and roll buttons for every sheet of a kind |
| Rulebooks | Compendium packs, searchable, copied into the campaign as sheets. The 5e SRD ships with the server. |
| A campaign binder | Notes in Markdown on every sheet, linked with `[[Sheet name]]`, with backlinks |
| Maps: world, region, dungeon, room | Square or hex grid maps that nest through `parentId`; one map is "on the table" at a time |
| Miniatures | Tokens on a map, optionally linked to a sheet, hidden, or carrying art |
| Fog of war, walls, torches | `revealed` and `walls` layers per cell; optional line of sight from the party's tokens, with light and darkvision on dark maps |
| Rulers and scribbles | Measuring in the map's units; drawings stored on the map |
| Initiative, rounds, turns | Combat state with ordered combatants; `turn.started` and `round.started` events |
| Dice | Dice expression engine, rolled on the server, logged for everyone |
| Table talk | Chat log, secret rolls, `!commands` handled by scripts |
| Traps, auras, monster behaviour, durations | Scripts reacting to events, with their own persistent state |
| "Wait, take that back" | Undo and redo of changes to sheets, maps, tokens, combat and the clock |
| "What happened last time?" | Sessions with recaps, and replay of any stretch of the event log |
| Scheduling | Sessions with a date, answers from each member, and preparation notes |
| Days passing, rests, travel | A clock in game minutes read through a calendar with your own months and weekdays |
| "Is this fight too hard?" | The encounter simulator: the current fight, played many times on a scratch copy |
| Session prep in advance | Export and import as one file; or a folder of files through the command line tool |
| The group's chat server, a stream overlay | Signed outgoing webhooks; the HTTP and WebSocket API |

Game rules are deliberately not built into the server. A sheet is a bag of fields, initiative is
a number, and anything rule-specific (how damage works, what a condition does) lives in
templates, packs and scripts. That is what makes the platform system-agnostic.

## How a change flows

```
browser / API client / command line tool / script
        │  command (HTTP request or sandbox host call)
        ▼
   Engine  ── takes the campaign's lock, checks the actor's role, validates,
        │     notes the rows it is about to change (the undo journal), writes the database
        │  emit(type, payload, visibility)
        ▼
   events table (append-only, one sequence per server)
        ├──► WebSocket listeners: each member receives their own redacted view
        ├──► webhooks: matching events are signed and posted, in order, with retries
        └──► script queue: enabled scripts subscribed to the event type run in the sandbox
                    │ host calls go back into the Engine as the script's actor, one level deeper
                    ▼
               more events (bounded: 8 levels deep, 500 events per cascade)
```

Four properties follow from this shape:

1. **One code path.** The web client, API keys, the command line tool and scripts all call the
   same `Engine` methods, so a permission rule cannot be bypassed by picking a different entrance.
2. **Redaction happens once.** Every event is stored with a full payload and, where needed, a
   public payload and an audience. `viewFor(event, role, userId)` in `apps/server/src/engine.ts`
   is the only function that decides what a member sees: for live updates, the events API,
   player scripts and webhooks alike. When something becomes invisible to players they receive
   `{ id, removed: true }`, so clients never keep stale secrets.
3. **Clients are reducers.** A client loads a snapshot and folds events into it with `applyEvent`
   from `packages/core`. The reducer is the same for every role because the payloads are already
   filtered. Replay is the same reducer run over the stored log from an empty table.
4. **One thing at a time per campaign.** Every command runs under a per-campaign lock, and
   script reactions drain in order after it. Two requests can never interleave halfway.

## What players can see

| Thing | Players see it when |
|---|---|
| Sheet | `visibility` is `party`, or a game master has shown it to them by name. `gmData` is always removed. Notes and backlinks follow the sheet. |
| Map | It is the active map. |
| Walls | Fog is off, or the wall's cell has been revealed or explored. A thin wall shows when a cell beside it does. |
| Token | It is on the active map, not hidden, and on a cell the party can see: revealed (fog), or in line of sight (vision). |
| What the party sees | With vision on: every cell in line of sight of a token whose sheet a player owns. Vision is shared by the party. On a dark map a cell must also be lit by a token's light, or be within the viewer's darkvision. Seen cells stay explored. |
| Combatant | It is not marked hidden. A hidden combatant's turn shows as nobody's turn. |
| Roll or message | It is not secret, or they made it. |
| Session | Always, without its preparation notes. |
| Scripts | Their own. Game masters' scripts and script errors, never. |
| Undo history, replay, webhooks, sync | Never. |

Players can edit sheets they own (including notes), move tokens linked to sheets they own (not
through walls), draw
on the map, roll, chat, answer session invitations, end their own turn, and write scripts.
Spectators can only watch.

## The script sandbox

Scripts are compiled from TypeScript with esbuild (types are stripped, not checked) and run in
QuickJS compiled to WebAssembly, one fresh VM per invocation. The VM has no Node APIs, network,
filesystem, timers or module loader. Its single bridge to the host is one function taking an
operation name and JSON; `ScriptRunner.host` in `apps/server/src/scripts.ts` is the complete list
of operations. Limits per invocation: 1 second of its own running time, 32 MB of memory, 512 KB
of stack.

The script API is synchronous (`entities.get(id)` returns the entity, not a promise) even though
storage is asynchronous: the VM is suspended while the host waits for the database.

A script acts as someone:

- A **game master's script** acts with game master authority and sees everything.
- A **player's script** does nothing until a game master approves it. Then it acts as its
  author: every host call is checked against the author's role and ownership, and every event it
  hears has been through `viewFor` for that author. Approval covers one exact source text; when
  the author changes the code, it waits for approval again. Whoever types a script's `!command`,
  the script still acts as its author.

## Undo, replay and simulation

Undo is not built by reversing events. Before a command changes a row, the engine snapshots that
row into a journal; when the command finishes, the journal is stored as one history step. Undo
restores the rows and announces it with a `history.undone` event, so every client refetches.
Because the journal is per command, a script cascade set off by one click, or a whole push from
the command line tool, is undone as one step. The last 100 steps are kept.

Replay folds the event log, as a game master would have seen it, into a snapshot up to the
starting point and hands the client the events after it. A session remembers its first and last
event, which is all "watch the replay" needs.

The simulator exports the campaign, imports it into a throwaway in-memory database, and runs the
fight there with the campaign's own game master scripts plus a simple attack script, as many
times as asked. Nothing it does can reach the real campaign.

## Storage

SQLite (one file, WAL mode) by default, or PostgreSQL when `DATABASE_URL` is set. Both sit
behind one small asynchronous interface in `apps/server/src/db.ts`, with one list of numbered
migrations written in the SQL both understand. The test suite runs against either.

Tables hold current state (sheets, maps, tokens, combat, sessions) next to the append-only
`events` log, the undo `history`, and webhook delivery records. Uploaded images are files under
`ASSETS_DIR`, served from unguessable addresses.

Passwords are hashed with scrypt. Session tokens, API keys and password reset links are random
values stored only as SHA-256 hashes. Sign-in attempts are limited per account and per address.

## Webhooks

A webhook names event types (`dice.rolled`, `token.*`, `*`), an address, and a view: what
players see, or everything. Deliveries for one webhook go out one at a time in event order, are
signed with HMAC-SHA256 over the body, and are retried twice. By default the server refuses to
call loopback, private and link-local addresses, checked after DNS resolution, so a webhook
cannot be used to reach into the host's own network.

## What could come next

The original roadmap is done. Ideas that have come up while building it:

- Email, for password resets and session reminders
- Calendar feeds (iCal) for sessions
- Per-token vision for each player, instead of vision shared by the party
- Packs for more game systems, and a pack format for sheet templates and scripts together
- Importers for characters from other tabletops
