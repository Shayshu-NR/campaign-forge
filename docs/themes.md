# Themes

Campaign Forge comes with three themes, and each person can upload their own. Choose one under
**your username → Appearance**. The choice is saved to your account, so it follows you to every
browser you sign in from, and it changes nothing for anyone else at the table.

| Theme | What it looks like |
| --- | --- |
| Medieval | The default: a manuscript on an oak table. Vellum, red ink, blackletter headings and a map drawn in sepia. |
| Candlelight | The same book read in a tavern at night: dark oak, candle gold and embers. |
| Light | A drafting table: graph paper and blueprint blue. |
| Dark | The drafting table with the lamp turned down. |

## Writing your own

A theme is a small JSON file. The quickest start is **Download "…" to edit** on the Appearance
page, which gives you the theme you are using with every value filled in. Change it in a text
editor and upload it. Uploading a theme with the same name replaces the earlier one; you can keep
up to 12.

```json
{
  "format": "campaign-forge-theme/v1",
  "name": "Feywild dusk",
  "base": "dark",
  "scheme": "dark",
  "pattern": "none",
  "fonts": { "display": "grenze", "body": "atkinson" },
  "colors": { "accent": "#c9a0ff", "highlight": "#7fffd4" }
}
```

Only `format` and `name` are required.

| Key | Values | Meaning |
| --- | --- | --- |
| `format` | `campaign-forge-theme/v1` | Marks the file as a theme. |
| `name` | up to 40 characters | Shown on the Appearance page. |
| `base` | `medieval`, `candlelight`, `light`, `dark` | Where everything you leave out comes from. Default `light`. |
| `scheme` | `light`, `dark` | Whether the theme is light or dark overall. Sets scrollbars, form controls and the script editor to match. |
| `pattern` | `grid`, `none`, `parchment` | `grid` draws graph paper behind the page. `parchment` gives it the look of a manuscript: mottled vellum, a dark band across the top, ruled frames around panels and a red mark before headings. |
| `fonts.display` | a font from the list below | Headings and names. |
| `fonts.body` | a font from the list below | Everything else. |
| `colors` | see below | Written as `#rrggbb` or `#rgb`. |

### Colours

| Name | Used for |
| --- | --- |
| `paper` | The page behind everything |
| `sheet` | Panels, forms and inputs |
| `ink` | Text and strong borders |
| `inkSoft` | Secondary text and labels |
| `rule` | Thin lines and input borders |
| `accent` | Links and main buttons |
| `onAccent` | Text on main buttons |
| `accentLine` | Link underlines and quiet accents |
| `highlight` | Keyboard focus, script names, notices |
| `danger` | Errors and destructive buttons |
| `success` | Confirmations |
| `onInk` | Text on a selected item (its background is `ink`) |
| `board` | The table around the map |
| `boardCell` | The map itself |
| `boardLine` | Grid lines on the map |
| `boardInk` | Token rings and names on the map |
| `wall` | Walls |
| `shadow` | Fog of war and darkness |
| `marker` | The ruler, selection and light rings |

Token and drawing colours belong to the campaign, not the theme, so everyone sees the same red
token whatever theme they use.

### Fonts

Themes choose from the fonts that ship with Campaign Forge: `bricolage`, `atkinson`, `grenze`
(blackletter, used for headings only; small labels fall back to the body font), `alegreya`,
`system-sans`, `system-serif`, `mono`.

### What a theme cannot do

A theme is data, not CSS. It cannot load fonts, images or stylesheets from another site, and it
cannot hide or move parts of the page. The server and the browser both check an uploaded file and
refuse anything that is not a colour or a listed font, with a message saying which value was wrong.

If two colours in your theme are too close to read comfortably (text on panels, button labels,
token names on the map), the Appearance page says which. The theme still works.

## For developers

The model, the built-in themes and the checks live in `packages/core/src/theme.ts`. The web app
applies a theme by setting CSS custom properties on `<html>` (`apps/web/src/Theme.tsx`);
`apps/web/src/styles.css` uses only those properties for colour. To add a built-in theme, add it
to `BUILT_IN_THEMES`; the tests check that it is complete and readable.

| Method | Path | Does |
| --- | --- | --- |
| `GET` | `/api/me/themes` | `{ active, uploaded }` for the signed-in account |
| `PUT` | `/api/me/themes/active` | Body `{ "id": "dark" }`. Switches theme |
| `POST` | `/api/me/themes` | Body is a theme file. Stores it and switches to it |
| `DELETE` | `/api/me/themes/:id` | Deletes an uploaded theme |
