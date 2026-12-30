# Mods

A mod is one JSON file that changes how a campaign plays. It can carry:

- **scripts**: house rules, chat commands and reactions to events, written against the
  [scripting API](scripting.md);
- **sheets**: anything a campaign holds, such as classes and other level tables, items, monsters,
  quests, tables to roll on and pages of rules;
- **templates**: the fields a kind of sheet has, with formulas;
- **settings**: questions its author leaves for the game master, which the scripts read;
- **panels and buttons**: its own pieces of the app, beside the map or on sheets.

A game master installs it under Settings, Mods, fills in its settings there, and can switch it off
or remove it again. Installing a file whose `id` is already installed updates that mod in place.

A mod's scripts act with a game master's authority inside the one campaign it is installed in. They
run in the same sandbox as any script: no network, no files, limited time and memory. Install mods
you trust or have read.

## The file

```json
{
  "format": "campaign-forge-mod",
  "id": "gritty-rests",
  "name": "Gritty rests",
  "version": "1.0.0",
  "description": "A long rest needs a safe place.",
  "author": "You",
  "requires": [],
  "settings": [
    { "key": "safeAreas", "label": "Areas where the party can sleep", "type": "text", "default": "Inn, Camp", "help": "Separated by commas." },
    { "key": "fumbles", "label": "Announce fumbles", "type": "boolean", "default": true },
    { "key": "luck", "label": "Bonus to luck rolls", "type": "number", "default": 0 },
    { "key": "tone", "label": "Tone", "type": "choice", "options": ["grim", "silly"] }
  ],
  "scripts": [{ "name": "Rests", "source": "rule('rest', (r) => { … });" }],
  "sheets": [{ "name": "Fumbles", "kind": "note", "visibility": "party", "body": "| d6 | Fumble |\n|---|---|\n…" }],
  "templates": [{ "kind": "item", "name": "Item", "fields": [{ "key": "weight", "label": "Weight", "type": "number" }] }],
  "panels": [{ "id": "weather", "title": "Weather", "where": "table", "for": "everyone", "body": "Clear skies.", "buttons": [{ "label": "Look at the sky", "command": "sky" }] }],
  "buttons": [{ "label": "Inspire", "command": "inspire", "where": "sheet", "kinds": ["character"], "for": "everyone" }]
}
```

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and hyphens. It never changes between versions: it is how an update finds what it replaces. |
| `version` | Any text; shown to the game master. |
| `requires` | Ids of mods that must be installed first. A mod others build on cannot be removed before them. |
| `settings` | Up to 40. `type` is `number`, `text`, `boolean` or `choice` (with `options`). A script reads one with `settings.get("key")`. |
| `scripts` | Up to 40. Each appears among the campaign's scripts as "Mod name: script name". |
| `sheets` | Each has `name`, and optionally `kind` (default `note`), `data`, `body` and `visibility` (`party` unless `gm`). |
| `templates` | One per kind of sheet. A campaign has one template per kind, so a mod's template takes the place of the one there. |

| `panels` | Up to 12. See below. |
| `buttons` | Up to 24 loose buttons. See below. |

The whole file may be up to 2 MB.

## Panels and buttons

A mod adds to the app in two places: beside the map (`"where": "table"`, the default) and on
sheets (`"where": "sheet"`, optionally only for some `kinds` of sheet). Each panel and button is
`"for": "everyone"` (the default) or `"gm"`.

A **button** has a `label` and a `command`: the name of a chat command one of the mod's scripts
provides, with optional fixed `args` and a `confirm` question asked first. Pressing it runs the
command as the person who pressed it, exactly as if they had typed it, but without the line in the
log. A button on a sheet adds that sheet's id as the last argument. Table buttons are gathered
under "Shortcuts" beside the map; sheet buttons sit at the top of the sheet.

A **panel** has an `id`, a `title`, a `body` in Markdown and its own `buttons`. Scripts of the mod
rewrite it while the game runs:

```ts
// For everyone who can see the panel.
panels.set('weather', { body: 'Rain. Ranged attacks are at a disadvantage.', buttons: [{ label: 'Take cover', command: 'cover' }] });
// As it should read on one sheet. Other sheets keep the panel's general text.
panels.set('inspiration', { title: 'Inspired', body: '**Pip is inspired.**' }, { sheet: pipId });
panels.clear('inspiration', { sheet: pipId });   // back to the general text
```

Content is `{ title?, body?, buttons? }`, or just the Markdown. Only what is given changes. A
panel with no text and no buttons is not drawn, which is how a sheet panel stays out of the way
until there is something to say. Panel text is Markdown, never HTML or code, so a mod cannot run
anything in a player's browser; `[[links]]` to sheets and tables work as on any page.

People are only shown what is meant for them: a game master's panels and buttons are not sent to
players, the commands behind buttons never are, and what a panel says on one sheet goes only to
those who can see that sheet. The tutorial campaign installs a mod, "Table tools", that uses all
of this.

## What installing, updating and removing do

- **Install** adds the scripts, templates and sheets. A sheet is skipped if the campaign already has
  one of the same kind and name: the table's own version wins.
- **Update** (installing a file with the same `id`) rewrites the mod's scripts, removes scripts the
  new version dropped, replaces its templates, and adds sheets that are new. Sheets it added before
  are left alone, since the table may have changed them. Settings already filled in are kept.
- **Switch off** disables the mod's scripts. Its sheets stay.
- **Remove** deletes its scripts, and its sheets too if you say so. Templates stay, because sheets
  rely on them.

## Where a mod can step in

Scripts can react to every event after it happens (`on("dice.rolled", …)`), add chat commands, and
wire up map areas. To change an outcome before it is settled, they use these:

| Hook | Runs before | A handler can |
|---|---|---|
| `damage(fn, options)` | a hit or healing lands | `reduce`, `add`, `multiply`, `set`, `cancel` |
| `rule("roll", fn, options)` | a roll is logged | `add`, `set`, `multiply` its total, or `cancel` it |
| `rule("initiative", fn, options)` | a fight's order is set | `add` to or `set` a combatant's initiative |
| `rule("move", fn)` | a token moves | `redirect(x, y)` it, or `cancel(reason)` |
| `rule("rest", fn)` | a sheet rests | `cancel(reason)` |
| `rule("levelup", fn)` | a sheet gains a level | `cancel(reason)` |

`cancel("why")` stops the thing and shows the reason to whoever tried it. Each change to a number
is noted in the result with the reason given, so the table sees why a roll came out as it did.
[Scripting](scripting.md#rules) has the details of each.

## Making one

Settings, Mods, "Make a mod from this campaign" packs the scripts, kinds of sheet and templates you
tick into a file. Add a `settings` list by hand if the scripts should be adjustable, and replace
the constants in the scripts with `settings.get("key")`.

`examples/mods/gritty-rests.json` is a small complete mod: two rules, a reaction, a table to roll
on and three settings.

## API

| Method and path | Does |
|---|---|
| `GET /api/campaigns/:cid/mods` | Installed mods with their settings and what each brought |
| `POST /api/campaigns/:cid/mods` | Install or update from a mod file (the request body) |
| `PATCH /api/campaigns/:cid/mods/:id` | `{ values?: { key: value }, enabled? }` |
| `DELETE /api/campaigns/:cid/mods/:id?sheets=true` | Remove; with `sheets=true`, the sheets it added too |
| `GET /api/campaigns/:cid/mods/ui` | The panels and buttons of enabled mods, as the caller should see them. Any member. An empty `mod.ui` event says when to ask again. |
| `POST /api/campaigns/:cid/mods/:id/press` | Press a button: `{ index }` for a loose one, `{ panel, index }` for a panel's, with `sheetId` on a sheet. Players and game masters. |
| `POST /api/campaigns/:cid/mods/build` | `{ id, name, version?, description?, scripts: [ids], kinds: ["item"], sheets: [ids], templates: [ids], settings? }` → a mod file |

The others are for game masters.
