# HTTP and WebSocket API

Everything the web client does goes through this API, so anything you can do in the app you can
automate.

## Authentication

Create a key under **Settings → API keys** in any campaign, then send it with every request:

```sh
curl -H "Authorization: Bearer cf_..." http://localhost:3000/api/campaigns
```

A key acts as you, with your role in each campaign. Errors come back as
`{ "error": "message" }` with a 4xx status. A campaign you are not a member of answers 404.

## Endpoints

All paths start with `/api`. `:cid` is a campaign id. Request and response bodies are JSON.

| Method and path | Does | Who |
|---|---|---|
| `POST /auth/register`, `POST /auth/login` | `{ username, password }` → `{ user, token }` | Anyone |
| `POST /auth/logout` | Revokes the session token used | Signed in |
| `GET /me` | The current user | Signed in |
| `GET /tokens`, `POST /tokens`, `DELETE /tokens/:id` | List, create (`{ label }`), revoke API keys | Signed in |
| `GET /campaigns`, `POST /campaigns` | List yours; create (`{ name, system?, description? }`) | Signed in |
| `POST /campaigns/join` | `{ code }` joins as a player | Signed in |
| `POST /campaigns/import` | Body is an export file; creates a new campaign | Signed in |
| `GET /campaigns/:cid` | Snapshot: campaign, members, entities, maps, tokens, combat, log, `lastSeq` | Member |
| `PATCH /campaigns/:cid` | `{ name?, system?, description?, activeMapId? }` | GM |
| `DELETE /campaigns/:cid` | Deletes the campaign | GM |
| `GET /campaigns/:cid/export` | The campaign as a file | GM |
| `POST /campaigns/:cid/invite` | Replaces the invite code | GM |
| `PATCH`, `DELETE /campaigns/:cid/members/:userId` | Change role (`{ role }`) or remove | GM |
| `GET /campaigns/:cid/events?after=<seq>&limit=<n>` | Events after a sequence number, filtered for you | Member |
| `GET`, `POST /campaigns/:cid/entities` | List (`?kind=`), create | Member; players create sheets they own |
| `GET`, `PATCH`, `DELETE /campaigns/:cid/entities/:id` | Read, merge-update, delete | Owner or GM to write |
| `GET`, `POST /campaigns/:cid/maps` | List, create (`{ name, cols, rows, parentId?, backgroundUrl?, fogEnabled? }`) | GM to write |
| `GET`, `PATCH`, `DELETE /campaigns/:cid/maps/:id` | Read, update, delete | GM to write |
| `POST /campaigns/:cid/maps/:id/cells` | `{ layer: "revealed" \| "walls", cells: [[x, y], ...], on: true \| false }` | GM |
| `GET`, `POST /campaigns/:cid/tokens` | List (`?mapId=`), create | GM to create |
| `PATCH`, `DELETE /campaigns/:cid/tokens/:id` | Update or delete. Players may send only `{ x, y }` for tokens of sheets they own | See left |
| `GET /campaigns/:cid/combat` | Current combat | Member |
| `POST /campaigns/:cid/combat/start` | `{ combatants: [{ name, initiative, tokenId?, entityId?, hidden? }] }` | GM |
| `PUT /campaigns/:cid/combat` | Replace the combatant list | GM |
| `POST /campaigns/:cid/combat/next` | Advance the turn | GM, or the player whose turn it is |
| `POST /campaigns/:cid/combat/end` | End combat | GM |
| `POST /campaigns/:cid/roll` | `{ expr, label?, secret?, entityId?, vars? }` → roll result | GM, player |
| `POST /campaigns/:cid/chat` | `{ text }`; text starting with `!` runs a script command | GM, player |
| `GET`, `POST /campaigns/:cid/scripts` | List, create (`{ name, source, enabled? }`) | GM |
| `GET`, `PATCH`, `DELETE /campaigns/:cid/scripts/:id` | Read, update, delete | GM |
| `GET /campaigns/:cid/scripts/:id/logs` | Last 100 log lines | GM |
| `POST /campaigns/:cid/scripts/:id/run` | `{ command, args? }` runs one of the script's commands | GM |

`PATCH` on an entity merges `data` and `gmData` key by key; a `null` value removes the key.

## Live events

Connect a WebSocket to `/api/campaigns/:cid/ws` and send `{"token": "cf_..."}` as the first
message. The server answers `{"type": "ready"}` and then sends one JSON message per event:

```json
{ "seq": 42, "campaignId": "…", "type": "token.moved",
  "payload": { "token": { "id": "…", "x": 5, "y": 4 }, "from": { "x": 4, "y": 4 } },
  "actor": { "type": "user", "id": "…", "name": "riley" }, "ts": 1798312308000 }
```

Event types and payloads are listed in [scripting.md](scripting.md#events). Payloads are
filtered for your role. A payload of `{ "id": "…", "removed": true }` means the thing is no
longer visible to you.

To avoid missing anything: fetch the snapshot, connect, and after `ready` request
`/events?after=<lastSeq>`. Ignore any event whose `seq` you have already applied.

## Polling example

```ts
let after = 0;
for (;;) {
  const res = await fetch(`${base}/api/campaigns/${cid}/events?after=${after}`, { headers });
  for (const event of await res.json()) {
    after = event.seq;
    if (event.type === 'dice.rolled' && event.payload.total === 20) console.log('Natural 20!');
  }
  await new Promise((r) => setTimeout(r, 2000));
}
```
