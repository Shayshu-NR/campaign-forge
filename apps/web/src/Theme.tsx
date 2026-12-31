import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react';
import {
  BUILT_IN_THEMES, DEFAULT_THEME, parseTheme, THEME_FORMAT, themeById, themeFile, themeVariables, themeWarnings, type Theme, type ThemeState,
} from '@campaign-forge/core';
import { api } from './api';
import { useAction } from './App';

const CACHE = 'campaign-forge-theme';
let current: Theme = DEFAULT_THEME;
const listeners = new Set<() => void>();

/** Puts a theme on the page, and remembers it in this browser so the next visit starts in it. */
export function applyTheme(theme: Theme) {
  current = theme;
  const root = document.documentElement;
  for (const [name, value] of Object.entries(themeVariables(theme))) root.style.setProperty(name, value);
  root.style.colorScheme = theme.scheme;
  root.dataset.pattern = theme.pattern;
  root.dataset.scheme = theme.scheme;
  root.dataset.theme = theme.id;
  try {
    localStorage.setItem(CACHE, JSON.stringify(themeFile(theme)));
  } catch { /* private browsing: the theme still applies for this visit */ }
  listeners.forEach((fn) => fn());
}

/** Applies the theme this browser used last. The account's choice replaces it once the person is signed in. */
export function bootTheme() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE) ?? 'null');
    if (!cached) return applyTheme(DEFAULT_THEME);
    // The cache is read back through the same checks as an upload, so nothing unchecked reaches the page.
    const theme = parseTheme({ ...cached, format: THEME_FORMAT });
    applyTheme(BUILT_IN_THEMES.find((t) => t.name === theme.name && JSON.stringify(t.colors) === JSON.stringify(theme.colors)) ?? theme);
  } catch { /* a cache we cannot read is the same as none */ }
}

/** Fetches the signed-in person's theme and applies it. */
export async function loadAccountTheme(): Promise<ThemeState | null> {
  try {
    const state = await api<ThemeState>('GET', '/me/themes');
    applyTheme(themeById(state));
    return state;
  } catch {
    return null;
  }
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
/** The theme on the page right now, for the few components that cannot be styled with CSS alone. */
export const useTheme = () => useSyncExternalStore(subscribe, () => current);

function download(theme: Theme) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`${JSON.stringify(themeFile(theme), null, 2)}\n`], { type: 'application/json' }));
  a.download = `${theme.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.theme.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

const DESCRIPTIONS: Record<string, string> = {
  light: 'Graph paper and blueprint blue.',
  dark: 'The same table with the lamp turned down.',
  medieval: 'Vellum, red ink and a map in sepia.',
};

function ThemeCard({ theme, active, busy, onChoose }: { theme: Theme; active: boolean; busy: boolean; onChoose: () => void }) {
  return (
    <button type="button" className="theme-card" aria-pressed={active} disabled={busy} onClick={onChoose}>
      <span className="theme-preview" style={themeVariables(theme) as CSSProperties} aria-hidden="true">
        <span className="theme-preview-sheet">
          <span className="theme-preview-title">{theme.name}</span>
          <span className="theme-preview-text">{DESCRIPTIONS[theme.id] ?? 'A theme you uploaded.'}</span>
          <span className="theme-preview-button">Roll</span>
        </span>
        <span className="theme-preview-map" />
      </span>
      <span className="theme-card-name">{theme.name}{active && <span className="tag">in use</span>}</span>
    </button>
  );
}

const EXAMPLE = `{
  "format": "${THEME_FORMAT}",
  "name": "Feywild dusk",
  "base": "dark",
  "fonts": { "display": "grenze" },
  "colors": { "accent": "#c9a0ff", "highlight": "#7fffd4" }
}`;

/** Choose a theme, or upload one. The choice is saved to the account. */
export function Appearance() {
  const [state, setState] = useState<ThemeState | null>(null);
  const { error, busy, run } = useAction();
  useEffect(() => void loadAccountTheme().then(setState), []);
  const update = (next: ThemeState) => {
    setState(next);
    applyTheme(themeById(next));
  };
  const upload = (file: File | undefined) => file && run(async () => {
    if (file.size > 100_000) throw new Error('That file is too large to be a theme.');
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      throw new Error('That file is not JSON. A theme is a small JSON file; download one below to see the shape.');
    }
    update(await api('POST', '/me/themes', json));
  });
  if (!state) return <section><h2>Appearance</h2><p className="muted">Loading your themes…</p></section>;
  const active = themeById(state);
  const warnings = themeWarnings(active);

  return (
    <section>
      <h2>Appearance</h2>
      <p className="muted">How Campaign Forge looks for you, on every browser you sign in from. It does not change what anyone else sees.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="theme-list">
        {[...BUILT_IN_THEMES, ...state.uploaded].map((theme) => (
          <li key={theme.id} className="theme-item">
            <ThemeCard theme={theme} active={theme.id === state.active} busy={busy} onChoose={() => run(async () => update(await api('PUT', '/me/themes/active', { id: theme.id })))} />
            {theme.id.startsWith('custom-') && (
              <div className="row">
                <span className="muted">Uploaded by you</span>
                <button type="button" className="link" disabled={busy} onClick={() => confirm(`Delete your theme "${theme.name}"?`) && run(async () => update(await api('DELETE', `/me/themes/${theme.id}`)))}>Delete</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {warnings.length > 0 && (
        <div className="notice" role="status">
          <p>This theme works, but some of its colours are close together:</p>
          <ul className="theme-warnings">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
      <h3>Your own theme</h3>
      <p className="muted">
        A theme is a small JSON file of colours and font choices. Download the theme you are using, change it in any text editor, and upload
        it. Uploading a theme with the same name replaces the earlier one.
      </p>
      <div className="row">
        <label className="file-button">Upload a theme
          <input type="file" accept=".json,application/json" disabled={busy} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        <button type="button" onClick={() => download(active)}>Download “{active.name}” to edit</button>
      </div>
      <details>
        <summary>What a theme file can hold</summary>
        <div className="stack">
          <p>Only <code>format</code> and <code>name</code> are required. Everything left out comes from <code>base</code>: light, dark or medieval.</p>
          <pre className="theme-format">{EXAMPLE}</pre>
          <p>
            Colours are written as <code>#rrggbb</code>. Fonts are chosen from the ones that come with Campaign Forge:
            bricolage, atkinson, grenze, alegreya, system-sans, system-serif, mono. A theme cannot load images, fonts or styles from
            elsewhere. The full list of colours is in <code>docs/themes.md</code>, and in any theme you download.
          </p>
        </div>
      </details>
    </section>
  );
}
