# Architecture

## From tabletop to requirements

| At the table | In the system | Status |
|---|---|---|
| A game master, players, onlookers | Accounts, campaigns, invite codes, roles (`gm`, `player`, `spectator`) | Built |
| GM notes, hidden monsters, unexplored map | Visibility decided per entity, field, token and map cell, enforced on the server | Built |
| Character sheets, NPCs, monsters, items, places, quests | Entities: free-form sheets with a `kind`, an owner, public `data` and secret `gmData` | Built |
| Maps: world, region, dungeon, room | Grid maps that nest through `parentId`; one map is "on the table" at a time | Built |
| Miniatures | Tokens on a map, optionally linked to a sheet, optionally hidden | Built |
| Fog of war, walls | Per-cell `revealed` and `walls` layers; players cannot move through walls | Built |
| Initiative, rounds, turns | Combat state with ordered combatants; `turn.started` and `round.started` events | Built |
| Dice | Dice expression engine, rolled on the server, logged for everyone | Built |
| Table talk | Chat log, secret rolls, `!commands` handled by scripts | Built |
| Traps, auras, monster behaviour, durations | Scripts reacting to events, with their own persistent state | Built |
| Session prep in advance | Campaign export and import as JSON | Built |
| Rulebooks | Compendium of spells, items and monsters; sheet templates with derived fields | Planned |
| Line of sight, lighting | Vision computed from walls and light sources | Planned |
| Sessions, scheduling, recaps | Session records and an in-game calendar | Planned |

Game rules are deliberately not built into the server. A sheet is a bag of fields, initiative is
a number, and anything rule-specific (how damage works, what a condition does) lives in scripts.
That is what makes the platform system-agnostic.

## How a change flows

```
browser / API client / script
        │  command (HTTP request or sandbox host call)
        ▼
   Engine  ── checks the actor's role, validates, writes SQLite
        │  emit(type, payload, visibility)
        ▼
   events table (append-only, one sequence per server)
        ├──► WebSocket listeners: each member receives their own redacted view
        └──► script queue: enabled scripts subscribed to the event type run in the sandbox
                    │ host calls go back into the Engine as the script, one level deeper
                    ▼
               more events (bounded: 8 levels deep, 500 events per cascade)
```

Three properties follow from this shape:

1. **One code path.** The web client, API keys and scripts all call the same `Engine` methods, so
   a permission rule cannot be bypassed by picking a different entrance.
2. **Redaction happens once.** Every event is stored with a full payload and, where needed, a
   public payload. `viewFor(event, role, userId)` in `apps/server/src/engine.ts` is the only
   function that decides what a member sees, for live updates and for the events API alike. When
   something becomes invisible to players they receive `{ id, removed: true }`, so clients never
   keep stale secrets.
3. **Clients are reducers.** A client loads a snapshot and folds events into it with `applyEvent`
   from `packages/core`. The reducer is the same for every role because the payloads are already
   filtered.

## What players can see

| Thing | Players see it when |
|---|---|
| Entity | `visibility` is `party`. `gmData` is always removed. |
| Map | It is the active map. |
| Walls | Fog is off, or the wall's cell is revealed. |
| Token | It is on the active map, not hidden, and (with fog on) standing on a revealed cell. |
| Combatant | It is not marked hidden. A hidden combatant's turn shows as nobody's turn. |
| Roll or message | It is not secret, or they made it. |
| Scripts and script errors | Never. |

Players can edit sheets they own, move tokens linked to sheets they own, roll, chat, and end
their own turn. Spectators can only watch.

## The script sandbox

Scripts are compiled from TypeScript with esbuild (types are stripped, not checked) and run in
QuickJS compiled to WebAssembly, one fresh VM per invocation. The VM has no Node APIs, network,
filesystem, timers or module loader. Its single bridge to the host is one function taking an
operation name and JSON; `ScriptRunner.host` in `apps/server/src/scripts.ts` is the complete list
of operations. Limits per invocation: 1 second, 32 MB of memory, 512 KB of stack.

Scripts run with game master authority, which is why only game masters can install them.

Because SQLite access through better-sqlite3 is synchronous, the script API is synchronous too:
`entities.get(id)` returns the entity, not a promise.

## Storage

One SQLite file in WAL mode. Tables hold current state (entities, maps, tokens, combat) next to
the append-only `events` log. The log is the source for live updates, catch-up after a
reconnect, the events API and script triggers. State is not yet rebuilt from the log; undo and
replay are planned on top of it.

Passwords are hashed with scrypt. Session tokens and API keys are random 256-bit values stored
only as SHA-256 hashes.

## Roadmap

Not built yet, roughly in the order I would take them:

- Rate limiting for sign-in, password change and reset
- Image upload for map backgrounds and token art (today: a URL)
- Line of sight and dynamic lighting from walls; hex grids; measuring and drawing tools
- Sheet templates with typed fields and derived formulas; an importable rules compendium
- Player-written scripts that a game master approves, running with the player's permissions
- Outgoing webhooks, a CLI, and Git sync for campaigns as code
- An encounter simulator that runs a fight many times against the scripts
- Undo and session replay from the event log
- Sessions, scheduling, an in-game calendar, and linked wiki-style notes
- PostgreSQL as an alternative to SQLite for larger installs
