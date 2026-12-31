import { describe, expect, it } from 'vitest';
import { BUILT_IN_THEMES, contrast, parseTheme, readThemeState, THEME_COLORS, THEME_FORMAT, themeById, themeFile, themeVariables, themeWarnings } from './theme.js';

describe('themes', () => {
  it('ships light, dark and medieval, all complete and readable', () => {
    expect(BUILT_IN_THEMES.map((t) => t.id)).toEqual(['medieval', 'candlelight', 'light', 'dark']);
    for (const theme of BUILT_IN_THEMES) {
      expect(Object.keys(theme.colors).sort()).toEqual(Object.keys(THEME_COLORS).sort());
      expect(themeWarnings(theme)).toEqual([]);
      // A built-in theme survives being downloaded and uploaded again.
      expect(parseTheme(themeFile(theme))).toMatchObject({ colors: theme.colors, fonts: theme.fonts, scheme: theme.scheme, pattern: theme.pattern });
    }
  });

  it('reads a small file by filling the rest from its base', () => {
    const theme = parseTheme({ format: THEME_FORMAT, name: 'Feywild Dusk', base: 'dark', colors: { accent: '#C9F', highlight: '#7FFFD4' }, fonts: { display: 'grenze' } });
    expect(theme).toMatchObject({ id: 'custom-feywild-dusk', name: 'Feywild Dusk', scheme: 'dark', fonts: { display: 'grenze', body: 'atkinson' } });
    expect(theme.colors.accent).toBe('#c9f');
    expect(theme.colors.paper).toBe(themeById({ active: 'dark', uploaded: [] }).colors.paper);
    expect(themeVariables(theme)).toMatchObject({ '--accent': '#c9f', '--ink-soft': theme.colors.inkSoft, '--board-cell': theme.colors.boardCell });
    expect(themeVariables(theme)['--display']).toContain('Grenze Gotisch');
  });

  it('accepts colours and listed fonts, and nothing that could carry CSS', () => {
    const file = (extra: object) => ({ format: THEME_FORMAT, name: 'Bad', ...extra });
    expect(() => parseTheme(file({ colors: { paper: 'url(https://example.com/x.png)' } }))).toThrow(/written like #1c3a5e/);
    expect(() => parseTheme(file({ colors: { paper: '#fff; background: url(//example.com)' } }))).toThrow(/written like/);
    expect(() => parseTheme(file({ colors: { paper: 'red' } }))).toThrow(/written like/);
    expect(() => parseTheme(file({ colors: { background: '#fff' } }))).toThrow(/no colour called "background"/);
    expect(() => parseTheme(file({ fonts: { body: "x'; } body { display: none" } }))).toThrow(/fonts\.body/);
    expect(() => parseTheme(file({ scheme: 'sepia' }))).toThrow(/scheme/);
    expect(() => parseTheme(file({ base: 'neon' }))).toThrow(/base/);
    expect(() => parseTheme({ name: 'No format' })).toThrow(/not a theme file/);
    expect(() => parseTheme(file({ name: '' }))).toThrow(/name/);
    expect(() => parseTheme('nope')).toThrow(/JSON object/);
    // Every value that reaches the page is a hex colour or one of our own font stacks.
    for (const [key, value] of Object.entries(themeVariables(parseTheme(file({ name: '"><script>' }))))) {
      if (!['--display', '--display-small', '--body', '--display-tracking', '--font-scale'].includes(key)) expect(value).toMatch(/^#[0-9a-f]{3,6}$/);
    }
  });

  it('warns about unreadable combinations without refusing them', () => {
    expect(contrast('#000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#777', '#777777')).toBe(1);
    const theme = parseTheme({ format: THEME_FORMAT, name: 'Fog', colors: { ink: '#f0f0f0', sheet: '#ffffff' } });
    expect(themeWarnings(theme).join(' ')).toMatch(/Text on panels may be hard to read/);
  });

  it('drops stored themes it no longer understands', () => {
    const good = parseTheme({ format: THEME_FORMAT, name: 'Mine' });
    const state = readThemeState({ active: 'custom-mine', uploaded: [good, { ...good, name: 'Broken', colors: { paper: 'javascript:1' } }, 7] });
    expect(state.uploaded.map((t) => t.id)).toEqual(['custom-mine']);
    expect(state.active).toBe('custom-mine');
    expect(readThemeState({ active: 'custom-gone', uploaded: [] }).active).toBe('medieval');
    expect(readThemeState('{').active).toBe('medieval');
  });
});
