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

All paths start with `/api`. `:cid` is a campaign id. Request and response bodies are JSON
unless noted. "GM" means a game master of the campaign; "admin" means a server administrator
(the first account, and anyone they promote).

### Accounts

| Method and path | Does | Who |
|---|---|---|
| `POST /auth/register`, `POST /auth/login` | `{ username, password }` → `{ user, token }`. Repeated failures are answered with 429 for a while. | Anyone |
| `POST /auth/logout` | Revokes the token used | Signed in |
| `POST /auth/password` | `{ current, next }`. Signs out every other browser; API keys keep working. | Signed in |
| `POST /auth/reset` | `{ token, password }`, with the token from a reset link | Anyone |
| `GET /me` | The current user | Signed in |
| `GET /tokens`, `POST /tokens`, `DELETE /tokens/:id` | List, create (`{ label }`), revoke API keys | Signed in |
| `GET /me/themes`, `POST /me/themes`, `PUT /me/themes/active`, `DELETE /me/themes/:id` | Your theme choice and uploaded themes. See [themes](themes.md). | Signed in |
| `GET /admin/users` | Everyone with an account | Admin |
| `PATCH /admin/users/:id` | `{ isAdmin }` | Admin |
| `POST /admin/users/:id/reset` | → `{ token, expiresAt }`: a reset link, good for 24 hours, at `/#/reset/<token>` | Admin |

### Campaigns and people

| Method and path | Does | Who |
|---|---|---|
| `GET /campaigns`, `POST /campaigns` | List yours; create (`{ name, system?, description? }`) | Signed in |
| `POST /campaigns/join` | `{ code }` joins as a player | Signed in |
| `POST /campaigns/import` | Body is an export file; creates a new campaign | Signed in |
| `GET /campaigns/:cid/commands` | The `!commands` that enabled scripts provide: `[{ name, script }]` | Member |
| `POST /campaigns/tutorial` | Creates the tutorial campaign, with you as its game master | Signed in |
| `GET /campaigns/:cid` | Snapshot: campaign, members, sheets, templates, sessions, maps, tokens, combat, log, `lastSeq` | Member |
| `PATCH /campaigns/:cid` | `{ name?, system?, description?, activeMapId?, calendar?, combatRules? }`. `combatRules` is `{ hp, hpMax, tempHp }`: the sheet fields that damage and healing change | GM |
| `DELETE /campaigns/:cid` | Deletes the campaign | GM |
| `GET /campaigns/:cid/export` | The campaign as one file | GM |
| `POST /campaigns/:cid/invite` | Replaces the invite code | GM |
| `GET /campaigns/:cid/members` | Who is in the campaign | Member |
| `PATCH`, `DELETE /campaigns/:cid/members/:userId` | Change role (`{ role }`) or remove | GM |
| `GET /campaigns/:cid/events?after=<seq>&limit=<n>` | Events after a sequence number, filtered for you | Member |

### Sheets, templates and the compendium

| Method and path | Does | Who |
|---|---|---|
| `GET`, `POST /campaigns/:cid/entities` | List (`?kind=`); create (`{ name, kind?, data?, gmData?, body?, visibility?, sharedWith?, ownerId? }`). `sharedWith` lists players (ids or usernames) who can read a `gm` sheet all the same, without its `gmData`; only game masters set or see it | Member; players create sheets they own |
| `GET`, `PATCH`, `DELETE /campaigns/:cid/entities/:id` | Read, merge-update, delete | Owner or GM to write |
| `GET /campaigns/:cid/templates` | The templates, one per kind of sheet | Member |
| `POST /campaigns/:cid/templates`, `PUT …/templates/:id` | `{ kind, name, fields: [{ key, label, type, group?, default?, options?, formula? }] }`. Types: `number`, `text`, `longtext`, `boolean`, `select`, `formula`, `dice`. | GM |
| `DELETE /campaigns/:cid/templates/:id` | Removes the template; sheets keep their data | GM |
| `GET /packs` | Installed compendium packs | Signed in |
| `GET /packs/entries?q=&kind=&pack=&limit=&offset=` | Search entries | Signed in |
| `GET /packs/entries/:id` | One entry with its data | Signed in |
| `POST /packs`, `DELETE /packs/:id` | Install a pack file (`"format": "campaign-forge-pack/v1"`), remove a pack | Admin |
| `POST /campaigns/:cid/compendium/:entryId` | Copies an entry into the campaign as a sheet. Body may override `{ name?, visibility?, ownerId?, data? }`. | GM, player |

| `POST /campaigns/:cid/entities/:id/use` | `{ ability, target?: { x, y }, tokenId? }`. Uses one of the sheet's abilities: rolls its dice, raises `ability.used`, and plays its animation. If the ability's `effect` is `damage` or `heal`, the roll is applied to whoever stands on the target, and the result lists the `hits`. | GM, the sheet's owner |
| `POST /campaigns/:cid/damage` | `{ target or combatantId, amount, type?, heal? }`. Deals damage or healing to a sheet. Scripts with damage handlers may change the amount first. Returns `{ amount, original, notes, hpBefore, hpAfter, down, text }` and raises `damage.dealt` | GM; players for their own sheets |

A sheet's abilities are the `abilities` list in its `data`:
`[{ name, description?, target: "none" | "cell", animation?, roll? }]`. An ability aimed at a
`cell` needs `target`; `animation` is the name of an animation, played from the sheet's token on
the map on the table to the target.

`PATCH` on a sheet merges `data` and `gmData` key by key; a `null` value removes the key.
Formula fields are worked out by the server after every change and stored in `data`.

### Characters, levels and rests

A **path** is a sheet whose `data.path` lists what each level gives (see [scripting.md](scripting.md#paths-and-levels)
for the format). A character's `data.paths` records the levels it has taken.

| Method and path | Does | Who |
|---|---|---|
| `POST /campaigns/:cid/characters` | Make a character from paths: `{ name, data?, paths: [{ path, picks? }], dice? }`. Fails, creating nothing, if a choice is unanswered | Member; players own what they make |
| `POST /campaigns/:cid/entities/:id/level/plan` | What the next level of `{ path, picks? }` would give, and the choices still `open`. Changes nothing | Member |
| `POST /campaigns/:cid/entities/:id/level` | Take that level: `{ path, picks?, dice? }` with `dice` `average`, `roll` or (GM) `max` | Owner when the campaign allows another level; GM always |
| `POST /campaigns/:cid/rest` | `{ kind: 'short' or 'long', entityId? }`. Without a sheet, the whole party rests | Owner for one sheet; GM for the party |
| `POST /campaigns/:cid/xp` | `{ amount, split?, to? }`: experience for the party's characters, shared out or each | GM |
| `POST /campaigns/:cid/milestone` | Raise the party's level by one, or to `{ level }` | GM |
| `POST /campaigns/:cid/compendium/packs/:packId/paths` | Copy a pack's classes, species and backgrounds into the campaign | GM |

`picks` maps a choice's id (`Fighter@1/Skills`, as the plan lists them) to the names chosen.
`PATCH /campaigns/:cid` accepts `progression`: `{ mode: 'milestone' or 'xp', thresholds, partyLevel, coins, longRestHeals, scores: { fields, array, roll } }`.

### Quests and treasure

A quest is a sheet of kind `quest` with `data.status` (`open`, `done`, `failed`), `objectives`
(`[{ text, done, optional }]`), `giver`, `xp`, `coins` and `reward`. Create and edit one like any sheet.

| Method and path | Does | Who |
|---|---|---|
| `POST /campaigns/:cid/quests/:id/objective` | `{ index or text, done }` | GM |
| `POST /campaigns/:cid/quests/:id/status` | `{ status, reward? }`. Completing pays the experience to the party and the coins to the treasury unless `reward` is false | GM |
| `GET /campaigns/:cid/treasury` | The party's treasury sheet, made on first use | Member |
| `POST /campaigns/:cid/treasury/loot` | `{ coins?: { gp: 20 }, items?: ['Brass key'], note? }`. Negative coins spend | GM or player |
| `POST /campaigns/:cid/treasury/split` | Share the coins evenly between the players' characters | GM or player |
| `POST /campaigns/:cid/treasury/give` | `{ item, to }`: hand a find to a sheet | GM or player |

### Maps, tokens and images

| Method and path | Does | Who |
|---|---|---|
| `GET`, `POST /campaigns/:cid/maps` | List; create (`{ name, cols, rows, gridType?: "square" \| "hex", cellUnits?, unitName?, parentId?, backgroundUrl?, ambienceTrackId?, fogEnabled?, vision?, dark? }`) | GM to write |
| | Maps also take `view: "flat" \| "iso"` and `gridShown`. `iso` draws a square grid as seen from an angle, with tokens standing on it; distances, walls and sight are unchanged. `gridShown: false` hides the grid's lines over a picture that was not drawn to one. | |
| `GET`, `PATCH`, `DELETE /campaigns/:cid/maps/:id` | Read, update, delete | GM to write |
| `POST /campaigns/:cid/maps/:id/edges` | `{ edges: ["3,4,n", "3,4,w"], on: true \| false }`: thin walls along cell edges, on square grids. `x,y,n` is the top edge of cell x,y and `x,y,w` its left edge. They block sight, and players' tokens cannot be moved past them. | GM |
| `POST /campaigns/:cid/maps/:id/cells` | `{ layer: "revealed" \| "walls", cells: [[x, y], ...], on: true \| false }` | GM |
| `POST /campaigns/:cid/maps/:id/tiles` | `{ tile, cells }`. Paints a tile (its id or name) onto cells; `tile: null` clears them. | GM |
| `GET`, `POST /campaigns/:cid/maps/:id/areas`, `PATCH`, `DELETE …/areas/:area` | An area: `{ name, color?, cells, shown?, clickable?, reach?, trips?: "party" \| "anyone", actions? }`. `:area` is an id or a name. | GM |
| `POST …/areas/:area/click` | Clicks an area. Players need it to be shown and clickable, and a token of theirs within `reach` cells when `reach` is above 0. | GM, player |
| `POST …/areas/:area/reset` | Lets its once-only actions happen again | GM |
| `GET`, `POST /campaigns/:cid/tiles`, `PATCH`, `DELETE …/tiles/:id` | The tile set: `{ name, color?, assetId?, blocksSight?, blocksMove? }`. `assetId` is an uploaded image. Deleting a tile clears it from every map. | GM to write |
| `POST /campaigns/:cid/tiles/starter` | Adds a starter set (stone wall, doors, window, water, lava, pit, rubble), skipping names already taken | GM |
| `POST /campaigns/:cid/maps/:id/drawings` | `{ kind: "freehand" \| "line" \| "rect" \| "circle" \| "text", points: [x, y, ...], color?, text? }`, in cell units | GM, player |
| `DELETE …/maps/:id/drawings/:did`, `DELETE …/maps/:id/drawings` | Erase one drawing, or all of yours (all of them, for a GM) | GM, player |
| `GET`, `POST /campaigns/:cid/tokens` | List (`?mapId=`); create (`{ mapId, label, x, y, entityId?, size?, color?, hidden?, imageUrl?, sight?, light?, darkvision?, motion? }`) | GM to create |
| `PATCH`, `DELETE /campaigns/:cid/tokens/:id` | Update or delete. Players may send only `{ x, y }` and `motion` for tokens of sheets they own. | See left |
| `POST /campaigns/:cid/assets` | Upload an image or audio file. The body is the file itself, with an `image/*` or `audio/*` `Content-Type`. Images: PNG, JPEG, GIF or WebP, up to 8 MB. Audio: MP3, OGG, WAV, FLAC, M4A or AAC, up to 25 MB. The type is decided from the file's contents. → `{ id, url }` | GM, player (audio: GM) |
| `GET /campaigns/:cid/assets`, `DELETE …/assets/:id` | List, delete uploads | Member; GM to delete |
| `GET /assets/:id` | The file. No sign-in: the address is the secret. | Anyone with the address |

A token's `motion` is how it travels when moved: `{ style, speed, sprites }`. `style` is `slide`
(the default), `hop`, `blink` or `none`; `speed` is in cells per second (default 6). `sprites` may
hold a picture for `idle`, `down`, `up`, `left` and `right`, each `{ url, frames?, fps? }`: an
uploaded image, optionally a strip of `frames` equal frames side by side played at `fps`. A
missing `left` or `right` mirrors the other. The server stores this; the browsers do the moving,
so a move is still one `token.moved` event.

A map's `tiles` is an object from `"x,y"` to a tile id. A tile that blocks sight behaves like a
wall for vision; one that blocks movement stops players moving a token onto it. Players cannot
move a token through a wall of either kind; game masters can put tokens anywhere. Players are only sent the tiles and walls in cells they have uncovered.

An area's `actions` are `[{ on: "enter" | "leave" | "click", do, value?, once? }]`, run in order
with game master authority. `do` is one of `message` and `whisper` (text for the log, or for the
game master only; `{token}` and `{area}` are filled in), `music`, `sound`, `animation` and `tile`
(a name; an empty `tile` clears the area's cells), `ambience`, `reveal` (lifts the fog from the
area) `page` (the name of a sheet: the area's name on the map becomes a link that opens it) and `command` (a script command with its arguments). Every trigger also raises
`area.entered`, `area.left` or `area.clicked` with `{ area, mapId, token, party, by }`. Enter and
leave actions run for players' tokens only unless `trips` is `"anyone"`; the events are raised
for every token. Players are sent only the areas marked `shown`, without their actions, and only
those areas' events. A token counts as being in the cell at its top-left corner.

### Music and ambience

One piece of music or ambience plays at a time, for everyone in the campaign, and sound effects
play once over it. A track is an uploaded audio file plus how it plays. Its `kind` (`music` or
`effect`) decides where it is listed and its starting settings: music loops and fades by default,
an effect does neither.

| Method and path | Does | Who |
|---|---|---|
| `GET /campaigns/:cid/tracks` | The tracks. Game masters get all of them; everyone else only the one that is playing. | Member |
| `POST /campaigns/:cid/tracks` | `{ assetId, name, kind?: "music" \| "effect", volume?, loop?, loopStart?, loopEnd?, fadeIn?, fadeOut? }`. `assetId` is an audio upload. | GM |
| `PATCH`, `DELETE /campaigns/:cid/tracks/:id` | Change a track's settings; delete it and its file | GM |
| `GET /campaigns/:cid/audio` | What is playing: `{ trackId, startedAt, volume, fadeIn, fadeOut, track }` | Member |
| `POST /campaigns/:cid/audio/play` | `{ track, volume?, fadeIn?, fadeOut?, restart? }`. `track` is a name or id. Does nothing if that track is already playing, unless `restart`. | GM |
| `POST /campaigns/:cid/audio/effect` | `{ track, volume? }`. Plays the track once for everyone, over the music and without changing it. Any number can overlap. | GM |
| `POST /campaigns/:cid/audio/stop` | `{ fadeOut? }`. Stops the music; effects already playing finish by themselves. | GM |
| `POST /campaigns/:cid/audio/ambience` | Back to the ambience of the map on the table, or quiet if it has none | GM |

Track settings: `volume` is 0 to 1. `loop` (default true) repeats the track; `loopStart` and
`loopEnd` are seconds into the file, and what comes before `loopStart` plays once as an intro
(`loopEnd: null` means the end of the file). `fadeIn` and `fadeOut` are seconds, up to 60. The
options on `play` override the track's own settings for that play: `fadeIn` for the new track,
`fadeOut` for whatever it replaces.

A sound effect is sent to everyone connected as an `audio.effect` event (`{ track, volume }`) and
is not stored as state, so someone who connects afterwards does not hear it.

A map's `ambienceTrackId` starts that track when the map is put on the table. A map without one
is quiet. Exports carry tracks' settings but not the audio files, which stay on the server.

### Animations

An animation is a list of up to 8 steps drawn on the map between a start and a target. Each step
is `{ type, color, size, duration, at, trail, together }`: `type` is `projectile`, `beam`,
`burst`, `ring` or `glow`; `size` is in cells and `duration` in seconds; `at` (`from` or `to`)
places a burst, ring or glow; `together` starts the step with the one before it instead of after.

| Request | What it does | Who |
| --- | --- | --- |
| `GET /campaigns/:cid/animations` | The campaign's animations | Member |
| `POST /campaigns/:cid/animations`, `PATCH …/animations/:id` | `{ name, steps, sound? }`. Names are unique. `sound` is the name of a sound effect track to play with it. | GM |
| `DELETE /campaigns/:cid/animations/:id` | Removes it | GM |
| `POST /campaigns/:cid/animations/play` | `{ animation, from?, to?, mapId?, delay? }`. `from` and `to` are each a token id or a cell `{ x, y }`; give at least one. Plays on the map on the table unless `mapId` is given. | GM, player |

Playing one sends everyone an `animation.played` event, with the points worked out in cells. Like
a sound effect it is not stored as state, so nobody who connects afterwards sees it, and it is
not shown in Replay.

### Play

| Method and path | Does | Who |
|---|---|---|
| `GET /campaigns/:cid/combat` | Current combat | Member |
| `POST /campaigns/:cid/combat/start` | `{ combatants: [{ name, initiative, tokenId?, entityId?, hidden? }], roll? }`. With `roll`, every combatant with a sheet rolls a d20 plus the campaign's initiative field. | GM |
| `PUT /campaigns/:cid/combat` | Replace the combatant list | GM |
| `POST /campaigns/:cid/combat/next` | Advance the turn | GM, or the player whose turn it is |
| `POST /campaigns/:cid/combat/end` | End combat | GM |
| `POST /campaigns/:cid/entities/:id/tables/:n/roll` | Rolls on the sheet's nth table (from 0) whose first column is headed by a die → `{ total, text }` | GM, player who can see the sheet |
| `POST /campaigns/:cid/encounter` | `{ monsters: [{ name, count? }], mapId?, at?: { x, y }, fight? }` → `{ created, missing, combat }`. Copies each named sheet ("Skeleton #1", "Skeleton #2"…), so every monster has its own hit points, puts their tokens on the map around `at`, and adds them and the party's tokens to the fight with rolled initiative. `fight: false` only places them. | GM |
| `DELETE /campaigns/:cid/encounter` | Removes every copy an encounter made, with its tokens, and ends the fight → `{ removed }` | GM |
| `POST /campaigns/:cid/roll` | `{ expr, label?, secret?, entityId?, vars? }` → roll result | GM, player |
| `POST /campaigns/:cid/chat` | `{ text }`; text starting with `!` runs a script command | GM, player |
| `POST /campaigns/:cid/simulate` | `{ runs?: 1–200, maxRounds?, rerollInitiative?, autoBattle? }` → win rates, survival and one fight's log. Plays the current combat on a scratch copy. | GM |
| `GET /campaigns/:cid/history` | `{ undo, redo }`: the steps that Undo and Redo would take | GM |
| `POST /campaigns/:cid/undo`, `POST …/redo` | Take back, or put back, the last change | GM |
| `GET /campaigns/:cid/replay?from=<seq>&to=<seq>` | `{ start, events }`: the table before `from`, and what happened after | GM |

### Time and sessions

| Method and path | Does | Who |
|---|---|---|
| `GET /campaigns/:cid/time` | The game date: `{ time, year, month, monthName, day, weekday, hour, minute, text }` | Member |
| `POST /campaigns/:cid/time` | Move the clock by `{ years?, days?, hours?, minutes? }`, or set `{ time }` in minutes since the start of year 1 | GM |
| `GET`, `POST /campaigns/:cid/sessions` | List; plan one (`{ title, scheduledAt?, gmNotes?, recap? }`; times are ISO strings or milliseconds) | GM to write |
| `PATCH`, `DELETE /campaigns/:cid/sessions/:id` | Update, delete | GM |
| `POST /campaigns/:cid/sessions/:id/rsvp` | `{ answer: "yes" \| "no" \| "maybe" \| null }` for yourself | Member |
| `POST …/sessions/:id/start`, `POST …/sessions/:id/end` | Start and end play. `end` accepts `{ recap? }`. The session records its first and last event for replay. | GM |
| `POST …/sessions/:id/recap/draft` | A draft recap in Markdown, built from what the log recorded between the session's start and end: fights and who hurt whom, quests, levels and experience, notable rolls. Only what players saw goes in. → `{ recap }`. Nothing is saved. | GM |
| `POST …/sessions/:id/recap/post` | Announces the saved recap as a `session.recap` event, which webhooks pass on | GM |

A planned session with a time sends one `session.reminder` event in the 24 hours before it
starts, saying when it is and who has yet to answer. Moving the session sends another.

`GET /campaigns/:cid?as=player` (and the same on `/events` and in the first WebSocket message,
`{ token, as: "player" }`) gives a game master the campaign as a spectator sees it: hidden sheets,
tokens and rolls left out. It is how "View as a player" and the display screen (`#/c/:id/display`)
work. For anyone else it changes nothing.

### Scripts

| Method and path | Does | Who |
|---|---|---|
| `GET`, `POST /campaigns/:cid/scripts` | List the scripts you may see; create (`{ name, source, enabled? }`). A player's script starts as `pending`. | GM, player |
| `GET`, `PATCH`, `DELETE /campaigns/:cid/scripts/:id` | Read, update, delete | GM, or the script's author |
| `POST /campaigns/:cid/scripts/:id/review` | `{ status: "approved" \| "rejected", note? }` | GM |
| `GET /campaigns/:cid/scripts/:id/logs` | Last 100 log lines | GM, or the author |
| `POST /campaigns/:cid/scripts/:id/run` | `{ command, args? }` runs one of the script's commands | GM, or the author |

### Webhooks and sync

| Method and path | Does | Who |
|---|---|---|
| `GET`, `POST /campaigns/:cid/webhooks` | List; create (`{ name, url, events?: ["dice.rolled", "token.*"], view?: "gm" \| "player" }`). The answer to a create is the only time the `secret` is shown. | GM |
| `PATCH`, `DELETE /campaigns/:cid/webhooks/:id` | Update (`enabled`, `name`, `url`, `events`, `view`), delete | GM |
| `POST /campaigns/:cid/webhooks/:id/test` | Sends a `webhook.test` event now → `{ ok, status, error }` | GM |
| `GET /campaigns/:cid/webhooks/:id/deliveries` | Recent deliveries and their outcomes | GM |
| `GET /campaigns/:cid/sync` | The campaign as one document with ids, for the [command line tool](cli.md) | GM |
| `POST /campaigns/:cid/sync` | `{ format, changes: [{ type, id, base, next }], force?, dryRun? }` → what was created, updated and deleted, and any conflicts | GM |

A webhook whose address is a Discord webhook (`https://discord.com/api/webhooks/…`) or a Slack
incoming webhook (`https://hooks.slack.com/…`) is sent a readable line in the shape that service
expects, instead of signed JSON: chat, open rolls, damage, fights starting and ending, quests,
levels, session reminders and recaps. Events with nothing to say to a channel are skipped. Choose
which events it gets as for any webhook, and use the player view so nothing hidden is posted.

### Tools for AI assistants

`POST /mcp` speaks the Model Context Protocol (streamable HTTP, no sessions), so an assistant such
as Claude can read and run a campaign. It signs in with a personal API key as a bearer token and
can do exactly what that key's owner can: a player's assistant cannot read the game master's notes.

| Tool | Does |
|---|---|
| `list_campaigns`, `campaign_overview` | Where to start: campaigns, then party, quests, fight, map and sessions |
| `search_sheets`, `read_sheet`, `create_sheet`, `update_sheet` | Sheets by id or exact name |
| `roll_dice`, `send_chat`, `recent_events` | Play in the log, and read what happened |
| `map_state`, `move_token`, `deal_damage` | The map on the table |
| `set_quest_objective`, `set_quest_status`, `add_loot`, `level_up_plan` | Quests, treasure and levels |
| `list_sessions`, `draft_recap`, `save_recap` | Turn the log's facts into a recap |
| `search_compendium`, `read_compendium_entry`, `add_from_compendium` | Installed rules content |

With Claude Code: `claude mcp add --transport http campaign-forge https://your.server/mcp --header "Authorization: Bearer <key>"`.

### Campaign files with their pictures

`GET /campaigns/:cid/export?files=1` adds every uploaded picture and sound the campaign uses to
the file, as `files: [{ id, mime, data }]` with `data` in base64. `POST /campaigns/import`
uploads them again and points the campaign at the new copies, so one file carries a whole
campaign to another server. Without `?files=1` the export is text only.

Using an ability takes `advantage: "advantage" | "disadvantage"` in its request to roll the
attack twice and keep the higher or lower d20.

## Receiving webhooks

Each delivery is a `POST` with the event as its JSON body (the same shape as a live event,
below) and these headers:

| Header | Value |
|---|---|
| `X-Campaign-Forge-Event` | The event type |
| `X-Campaign-Forge-Delivery` | An id that stays the same across retries of one delivery |
| `X-Campaign-Forge-Signature` | `sha256=` and the HMAC-SHA256 of the raw body, keyed with the webhook's secret |

Check the signature before trusting a delivery:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function genuine(rawBody: string, header: string, secret: string) {
  const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return header.length === expected.length && timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}
```

Answer with any 2xx status within 8 seconds. Anything else is retried twice, then recorded
as failed. Deliveries for one webhook arrive in the order things happened.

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

The socket also carries `{ "type": "presence", "online": ["<user id>", …] }` whenever someone
connects to or leaves the campaign. It lists who has the campaign open right now, has no `seq`,
and is not part of the campaign's history.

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
