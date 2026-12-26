# Campaign Forge

A self-hosted virtual tabletop and campaign manager for people who would rather script their
game than click through it. It works with any game system: D&D, Pathfinder, or your own rules.

- **Live table**: a shared grid map with tokens, walls and fog of war, an initiative tracker, and
  a dice and chat log, synced to everyone in real time.
- **Roles and secrets**: game masters, players and spectators. Hidden tokens, GM-only sheets and
  secret fields are filtered on the server, so they never reach a player's browser.
- **System-agnostic sheets**: characters, monsters, items, places and quests are free-form
  sheets. Number fields work as dice variables (`1d20+@str`).
- **Scripting**: TypeScript that runs on the server in a WebAssembly sandbox and reacts to what
  happens at the table. Traps, monster behaviour, ongoing effects, map generation.
- **API**: everything the app does goes through a documented HTTP and WebSocket API with
  personal API keys.
- **Campaign as a file**: export a whole campaign to JSON, keep it in Git, import it elsewhere.

## Run it

With Docker:

```sh
docker compose up -d
```

Then open http://localhost:3000 and create the first account. Data lives in the
`campaign-forge-data` volume as a single SQLite file.

Without Docker (Node 22 and pnpm 10):

```sh
pnpm install
pnpm build      # builds the web client
pnpm start      # serves the app and API on http://localhost:3000
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `DATABASE_PATH` | `./data/campaign-forge.db` | SQLite database file |
| `DATABASE_URL` | unset | A `postgres://` URL. When set, PostgreSQL is used instead of SQLite. |
| `ALLOW_REGISTRATION` | `true` | Set to `false` to stop new sign-ups. The first account can always be created. |

Put it behind a reverse proxy with TLS before exposing it to the internet. The proxy must pass
WebSocket upgrades for `/api/`.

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

## Develop

```sh
pnpm dev        # API on :3000, web client with hot reload on :5173
pnpm test       # dice engine, state reducer, API, permissions and sandbox tests
pnpm typecheck
```

| Path | What it is |
|---|---|
| `packages/core` | Shared types, the dice engine, and the reducer that folds events into client state |
| `apps/server` | Fastify API, SQLite storage, the game engine, and the script sandbox |
| `apps/web` | React client |
| `sdk/campaign-forge.d.ts` | Types for the script API, for writing scripts in your own editor |
| `examples/scripts` | Example scripts, type-checked and loaded by the test suite |
| `docs` | [Architecture](docs/architecture.md), [scripting](docs/scripting.md), [API](docs/api.md) |

## Status

Version 0.1. The core loop works and is tested; see the roadmap in
[docs/architecture.md](docs/architecture.md) for what is not built yet.

MIT licensed.
