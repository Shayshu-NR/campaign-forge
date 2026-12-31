# The command line tool

`campaign-forge` copies a campaign into a folder of plain files, and sends your edits back. The
folder is ordinary JSON, TypeScript and Markdown, so you can keep it in Git, review changes as
diffs, and prepare a campaign in your editor.

Only game masters can pull and push.

## Install

```sh
pnpm install && pnpm build                  # in the Campaign Forge repository
pnpm cli help                               # run it from the repository
```

The build produces one file with no dependencies, `apps/cli/dist/campaign-forge.mjs`. Copy it
anywhere on your `PATH` as `campaign-forge` to use it outside the repository. It needs Node 22.

## Commands

| Command | Does |
|---|---|
| `campaign-forge login <server>` | Signs in and remembers the server. Asks for your username and password. |
| `campaign-forge list` | Shows the campaigns you belong to, with their ids |
| `campaign-forge pull <campaign> [dir]` | Copies a campaign, by name or id, into a new folder |
| `campaign-forge pull` | Refreshes the current folder from the server |
| `campaign-forge status` | Shows what you have changed since the last pull |
| `campaign-forge push` | Sends your changes |

| Option | Meaning |
|---|---|
| `--server <url>` | Which server, when you are signed in to more than one |
| `--username <name>` | For `login`. The password is asked for, or read from `CAMPAIGN_FORGE_PASSWORD`. |
| `--dry-run` | For `push`: say what would happen and whether anything clashes, change nothing |
| `--force` | For `pull`: discard changes in the folder. For `push`: where the server also changed, take the folder's version. |
| `--dir <path>` | Work on another folder instead of the current one |

Sign-in tokens are kept in `~/.config/campaign-forge/credentials.json`, readable only by you. To
use an API key instead (for example in CI), set `CAMPAIGN_FORGE_TOKEN`, and `CAMPAIGN_FORGE_SERVER`
if you have not logged in. Exit codes: 0 for success, 1 for an error, 2 when a push or pull was
stopped by a clash.

## The folder

```
campaign.json                    name, system, calendar, game time, the map on the table
entities/<kind>/<name>.json      a sheet: fields (data), secrets (gmData), owner, visibility
entities/<kind>/<name>.md        its notes
maps/<name>.json                 a map: size, grid, walls, tiles, areas, fog, drawings, and its tokens
scripts/<name>.ts                a game master script
scripts/<name>.json              its name and whether it is on
scripts/tsconfig.json            yours to edit: makes editors check scripts against the script API
templates/<kind>.json            the typed fields of every sheet of that kind
sessions/<name>.json             a session: title, time, preparation notes
sessions/<name>.md               its recap
.campaign-forge/config.json      which server and campaign this folder belongs to (commit it)
.campaign-forge/base.json        this machine's copy of the last pull (ignored by Git)
```

File names come from the names of things and are only for people: what a file is, is decided by
the `id` inside it. Rename a sheet on the server and its file is renamed on the next pull.

**To add something**, create a file without an `id`. A sheet needs only a name:

```json
{ "name": "Sildar Hallwinter", "visibility": "party", "data": { "hp": 27, "ac": 16 } }
```

A script needs only its `.ts` file. If new things must refer to each other before they exist on
the server (a token on a new map, standing for a new sheet), give them any `id` of your own,
such as `"id": "sildar"`, and use it in `entityId`. The push replaces it with a real id
everywhere.

**To delete something**, delete its files.

Players' scripts, uploaded images, the event log and combat in progress are not part of the
folder. Image addresses in maps and tokens are, so pictures keep working.

## How a push decides what to do

The tool compares the folder with its copy of the last pull and sends only the differences, each
with the version it started from. The server then compares that starting version with what it
holds now, field by field:

- You changed a sheet's `str`; at the table its `hp` dropped. Both stand.
- You changed `hp` and so did the table. That is a clash. Nothing at all is applied, and the
  tool lists every clash.

After a clash you can run `campaign-forge push --force` to keep your version, or look at the
other side first: commit your work, run `campaign-forge pull --force` to take the server's
version, compare the two with `git diff HEAD`, and restore what you want with `git checkout -p HEAD`.

If the server refuses a single change (a formula that does not parse, an owner who is not a
member), the rest is applied, the refused files are left as you wrote them, and the tool says
what to fix.

A push is one step in the campaign's undo history as far as sheets, maps and tokens go, so a
game master can take it back from the table.

## A fresh clone

A folder cloned from Git has no `.campaign-forge/base.json`, because that file is one machine's
memory. Run `campaign-forge pull` once. If the files in Git differ from the server, the pull
stops and shows the differences; add `--force` to take the server's version.
