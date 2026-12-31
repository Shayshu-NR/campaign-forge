/**
 * Themes: how the app looks. A theme is a set of named colours, a pair of fonts chosen from the
 * ones the app ships, and a page pattern. It is data, never CSS: an uploaded theme can change
 * colours and pick fonts, and nothing else, so it cannot load anything from elsewhere or hide
 * parts of the page.
 */
export const THEME_FORMAT = 'campaign-forge-theme/v1';

export const THEME_COLORS = {
  paper: 'The page behind everything',
  sheet: 'Panels, forms and inputs',
  ink: 'Text and strong borders',
  inkSoft: 'Secondary text and labels',
  rule: 'Thin lines and input borders',
  accent: 'Links and main buttons',
  onAccent: 'Text on main buttons',
  accentLine: 'Link underlines and quiet accents',
  highlight: 'Keyboard focus, script names, notices',
  danger: 'Errors and destructive buttons',
  success: 'Confirmations',
  onInk: 'Text on a selected item',
  board: 'The table around the map',
  boardCell: 'The map itself',
  boardLine: 'Grid lines on the map',
  boardInk: 'Token rings and names on the map',
  wall: 'Walls',
  shadow: 'Fog of war and darkness',
  marker: 'The ruler, selection and light rings',
} as const;
export type ThemeColor = keyof typeof THEME_COLORS;

/** The fonts that ship with the app. A theme picks from these by name. */
export const THEME_FONTS = {
  bricolage: { label: 'Bricolage Grotesque', stack: "'Bricolage Grotesque Variable', 'Atkinson Hyperlegible', system-ui, sans-serif", scale: 1, tracking: '-0.01em' },
  atkinson: { label: 'Atkinson Hyperlegible', stack: "'Atkinson Hyperlegible', system-ui, sans-serif", scale: 1, tracking: '0' },
  // Blackletter is for headings. At the size of a token's name it stops being readable, so small display text falls back to the body font.
  grenze: { label: 'Grenze Gotisch', stack: "'Grenze Gotisch Variable', 'Alegreya Variable', Georgia, serif", scale: 1.08, tracking: '0.01em', headingsOnly: true },
  alegreya: { label: 'Alegreya', stack: "'Alegreya Variable', Georgia, 'Times New Roman', serif", scale: 1.08, tracking: '0' },
  'system-sans': { label: 'Your system’s sans-serif', stack: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif', scale: 1, tracking: '0' },
  'system-serif': { label: 'Your system’s serif', stack: "Georgia, 'Times New Roman', serif", scale: 1.04, tracking: '0' },
  mono: { label: 'Monospace', stack: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace", scale: 0.95, tracking: '0' },
} as const;
export type ThemeFont = keyof typeof THEME_FONTS;

export interface Theme {
  /** "medieval", "candlelight", "light", "dark", or "custom-<name>" for an uploaded theme. */
  id: string;
  name: string;
  /** Whether the theme is light or dark overall: sets scrollbars, form controls and the code editor to match. */
  scheme: 'light' | 'dark';
  /**
   * "grid" draws graph paper on the page; "none" leaves it plain; "parchment" gives the page the
   * grain of vellum, a dark band across the top and ruled frames around panels, like a manuscript.
   */
  pattern: 'grid' | 'none' | 'parchment';
  fonts: { display: ThemeFont; body: ThemeFont };
  colors: Record<ThemeColor, string>;
}

const LIGHT: Theme = {
  id: 'light', name: 'Light', scheme: 'light', pattern: 'grid', fonts: { display: 'bricolage', body: 'atkinson' },
  colors: {
    paper: '#edf1f4', sheet: '#fbfcfd', ink: '#17263a', inkSoft: '#55657a', rule: '#c3cfdb',
    accent: '#1c3a5e', onAccent: '#ffffff', accentLine: '#5d83ad', highlight: '#a8701a', danger: '#b3364a', success: '#2f7556', onInk: '#ffffff',
    board: '#12263f', boardCell: '#1c3a5e', boardLine: '#5d83ad', boardInk: '#ffffff', wall: '#e8eef4', shadow: '#0b1a2c', marker: '#ffd166',
  },
};

/** The drafting table after dark: the same blueprint, with the lamp turned down. */
const DARK: Theme = {
  id: 'dark', name: 'Dark', scheme: 'dark', pattern: 'grid', fonts: { display: 'bricolage', body: 'atkinson' },
  colors: {
    paper: '#0e1620', sheet: '#17212e', ink: '#e4ebf3', inkSoft: '#97a7bb', rule: '#2a394c',
    accent: '#7db4f0', onAccent: '#0b1622', accentLine: '#47709f', highlight: '#e3ae4a', danger: '#f28a9a', success: '#66cfa3', onInk: '#0e1620',
    board: '#080e15', boardCell: '#132740', boardLine: '#3f6694', boardInk: '#ffffff', wall: '#dfe8f1', shadow: '#04080d', marker: '#ffd166',
  },
};

/** A rubricated manuscript: vellum, iron-gall ink, red headings, gold leaf, and a map drawn in sepia. */
const MEDIEVAL: Theme = {
  id: 'medieval', name: 'Medieval', scheme: 'light', pattern: 'parchment', fonts: { display: 'grenze', body: 'alegreya' },
  colors: {
    paper: '#d8c598', sheet: '#f4ead0', ink: '#2a1a10', inkSoft: '#65503a', rule: '#bda475',
    accent: '#8a1c13', onAccent: '#fbf1d6', accentLine: '#b08947', highlight: '#a87a0c', danger: '#b3261e', success: '#3d6a2e', onInk: '#f4ead0',
    board: '#241a12', boardCell: '#e6d7ad', boardLine: '#927a55', boardInk: '#2a1a10', wall: '#3b2a1c', shadow: '#1a130c', marker: '#a3180f',
  },
};

/** The same book read in a tavern at night: smoke-dark oak, candle gold, embers, and a map inked on dark hide. */
const CANDLELIGHT: Theme = {
  id: 'candlelight', name: 'Candlelight', scheme: 'dark', pattern: 'parchment', fonts: { display: 'grenze', body: 'alegreya' },
  colors: {
    paper: '#17110c', sheet: '#241a12', ink: '#f0e2c2', inkSoft: '#b5a17e', rule: '#4b3927',
    accent: '#e2ab3f', onAccent: '#1b1209', accentLine: '#8a6a2c', highlight: '#ea8040', danger: '#f28f7d', success: '#a0c67f', onInk: '#17110c',
    board: '#0d0906', boardCell: '#30251a', boardLine: '#6e5838', boardInk: '#f0e2c2', wall: '#d8c598', shadow: '#050302', marker: '#ffcf5c',
  },
};

export const BUILT_IN_THEMES: Theme[] = [MEDIEVAL, CANDLELIGHT, LIGHT, DARK];
/** What a new account sees: the app is for fantasy games, and looks it until someone chooses otherwise. */
export const DEFAULT_THEME = MEDIEVAL;
export const MAX_UPLOADED_THEMES = 12;

/** What an account remembers: which theme is on, and the ones this person uploaded. */
export interface ThemeState { active: string; uploaded: Theme[] }

export const themeById = (state: ThemeState, id = state.active): Theme =>
  BUILT_IN_THEMES.find((t) => t.id === id) ?? state.uploaded.find((t) => t.id === id) ?? DEFAULT_THEME;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'theme';

/**
 * Reads a theme file. Anything it leaves out comes from the theme named in "base" (default
 * "light"), so a file can be as small as a name and two colours. Throws with a message for the
 * person who wrote the file.
 */
export function parseTheme(input: unknown): Theme {
  const f = input as Record<string, any>;
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error('A theme file is a JSON object');
  if (f.format !== THEME_FORMAT) throw new Error(`This is not a theme file. It needs "format": "${THEME_FORMAT}"`);
  if (typeof f.name !== 'string' || !f.name.trim() || f.name.length > 40) throw new Error('A theme needs a "name" of up to 40 characters');
  const base = BUILT_IN_THEMES.find((t) => t.id === (f.base ?? 'light'));
  if (!base) throw new Error(`"base" must be one of: ${BUILT_IN_THEMES.map((t) => t.id).join(', ')}`);
  const oneOf = <T extends string>(value: unknown, name: string, allowed: readonly T[], fallback: T): T => {
    if (value === undefined) return fallback;
    if (!allowed.includes(value as T)) throw new Error(`"${name}" must be one of: ${allowed.join(', ')}`);
    return value as T;
  };

  const given = f.colors ?? {};
  if (typeof given !== 'object' || Array.isArray(given)) throw new Error('"colors" must be an object of colour names and values');
  const known = Object.keys(THEME_COLORS) as ThemeColor[];
  const colors = { ...base.colors };
  for (const [key, value] of Object.entries(given)) {
    if (!known.includes(key as ThemeColor)) throw new Error(`There is no colour called "${key}". The colours are: ${known.join(', ')}`);
    if (typeof value !== 'string' || !HEX.test(value)) throw new Error(`The colour "${key}" must be written like #1c3a5e or #fff`);
    colors[key as ThemeColor] = value.toLowerCase();
  }
  const fonts = f.fonts ?? {};
  if (typeof fonts !== 'object' || Array.isArray(fonts)) throw new Error('"fonts" must be an object with "display" and "body"');
  const fontIds = Object.keys(THEME_FONTS) as ThemeFont[];
  const name = f.name.trim();
  return {
    id: `custom-${slug(name)}`, name,
    scheme: oneOf(f.scheme, 'scheme', ['light', 'dark'] as const, base.scheme),
    pattern: oneOf(f.pattern, 'pattern', ['grid', 'none', 'parchment'] as const, base.pattern),
    fonts: { display: oneOf(fonts.display, 'fonts.display', fontIds, base.fonts.display), body: oneOf(fonts.body, 'fonts.body', fontIds, base.fonts.body) },
    colors,
  };
}

/** A theme as a file someone can edit and upload. */
export function themeFile(theme: Theme) {
  return { format: THEME_FORMAT, name: theme.name, scheme: theme.scheme, pattern: theme.pattern, fonts: theme.fonts, colors: theme.colors };
}

/** Cleans a stored theme state: unknown or broken themes are dropped rather than trusted. */
export function readThemeState(raw: unknown): ThemeState {
  const state: ThemeState = { active: DEFAULT_THEME.id, uploaded: [] };
  const r = raw as Record<string, any> | null;
  if (!r || typeof r !== 'object') return state;
  for (const t of Array.isArray(r.uploaded) ? r.uploaded.slice(0, MAX_UPLOADED_THEMES) : []) {
    try {
      state.uploaded.push(parseTheme({ ...themeFile(t), format: THEME_FORMAT }));
    } catch { /* not a theme any more */ }
  }
  if (typeof r.active === 'string' && themeById(state, r.active).id === r.active) state.active = r.active;
  return state;
}

const channel = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
function luminance(hex: string): number {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio between two colours, from 1 (the same) to 21 (black on white). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Pairs of colours that will be hard to read. A theme with warnings still works. */
export function themeWarnings(theme: Theme): string[] {
  const c = theme.colors;
  const pairs: [ThemeColor, ThemeColor, number, string][] = [
    ['ink', 'sheet', 4.5, 'Text on panels'], ['ink', 'paper', 4.5, 'Text on the page'], ['inkSoft', 'sheet', 3, 'Labels on panels'],
    ['onAccent', 'accent', 4.5, 'Text on main buttons'], ['accent', 'sheet', 3, 'Links on panels'], ['onInk', 'ink', 4.5, 'Text on a selected item'],
    ['danger', 'sheet', 3, 'Error messages'], ['boardInk', 'boardCell', 3, 'Token names on the map'], ['boardLine', 'boardCell', 1.3, 'Grid lines on the map'],
    ['wall', 'boardCell', 2, 'Walls on the map'], ['marker', 'boardCell', 2, 'The ruler on the map'],
  ];
  return pairs.filter(([a, b, min]) => contrast(c[a], c[b]) < min)
    .map(([a, b, , what]) => `${what} may be hard to read: "${a}" (${c[a]}) is close to "${b}" (${c[b]}).`);
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

/** The CSS custom properties that put a theme on the page. Values are colours and font stacks from the lists above, nothing else. */
export function themeVariables(theme: Theme): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const key of Object.keys(THEME_COLORS) as ThemeColor[]) vars[`--${kebab(key)}`] = theme.colors[key];
  const display = THEME_FONTS[theme.fonts.display], body = THEME_FONTS[theme.fonts.body];
  vars['--display'] = display.stack;
  vars['--display-tracking'] = display.tracking;
  vars['--display-small'] = 'headingsOnly' in display ? body.stack : display.stack;
  vars['--body'] = body.stack;
  vars['--font-scale'] = String(body.scale);
  return vars;
}
