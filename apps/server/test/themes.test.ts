import { describe, expect, it } from 'vitest';
import { MAX_UPLOADED_THEMES, THEME_FORMAT } from '@campaign-forge/core';
import { useServer } from './helpers.js';

const { server, signUp } = useServer();
const file = (name: string, extra: object = {}) => ({ format: THEME_FORMAT, name, base: 'dark', colors: { accent: '#cc99ff' }, ...extra });

describe('themes', () => {
  it('start on the manuscript look and remember the choice with the account', async () => {
    const riley = await signUp('riley');
    expect((await riley.call('GET', '/api/me/themes')).body).toEqual({ active: 'medieval', uploaded: [] });
    expect((await riley.call('PUT', '/api/me/themes/active', { id: 'dark' })).body.active).toBe('dark');
    expect((await riley.call('PUT', '/api/me/themes/active', { id: 'neon' })).status).toBe(400);
    // Another browser signing in to the same account sees it; another account does not.
    const again = await server.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'riley', password: 'correct horse' } });
    const themes = await server.app.inject({ method: 'GET', url: '/api/me/themes', headers: { authorization: `Bearer ${again.json().token}` } });
    expect(themes.json().active).toBe('dark');
    expect((await (await signUp('morgan')).call('GET', '/api/me/themes')).body.active).toBe('medieval');
    expect((await server.app.inject({ method: 'GET', url: '/api/me/themes' })).statusCode).toBe(401);
  });

  it('accept an uploaded theme, switch to it, and replace it by name', async () => {
    const riley = await signUp('riley');
    const first = (await riley.call('POST', '/api/me/themes', file('Feywild Dusk'))).body;
    expect(first.active).toBe('custom-feywild-dusk');
    expect(first.uploaded).toMatchObject([{ id: 'custom-feywild-dusk', name: 'Feywild Dusk', scheme: 'dark', colors: { accent: '#cc99ff' } }]);
    const second = (await riley.call('POST', '/api/me/themes', file('Feywild Dusk', { colors: { accent: '#00ffaa' } }))).body;
    expect(second.uploaded).toHaveLength(1);
    expect(second.uploaded[0].colors.accent).toBe('#00ffaa');

    expect((await riley.call('DELETE', '/api/me/themes/custom-feywild-dusk')).body).toEqual({ active: 'medieval', uploaded: [] });
    expect((await riley.call('DELETE', '/api/me/themes/light')).status).toBe(404);
  });

  it('refuse files that are not themes, with a reason', async () => {
    const riley = await signUp('riley');
    const bad = await riley.call('POST', '/api/me/themes', file('Sneaky', { colors: { paper: 'url(https://example.com/pixel.png)' } }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/written like #1c3a5e/);
    expect((await riley.call('POST', '/api/me/themes', { name: 'No format' })).status).toBe(400);
    expect((await riley.call('GET', '/api/me/themes')).body.uploaded).toEqual([]);

    for (let i = 0; i < MAX_UPLOADED_THEMES; i++) expect((await riley.call('POST', '/api/me/themes', file(`Theme ${i}`))).status).toBe(200);
    const full = await riley.call('POST', '/api/me/themes', file('One too many'));
    expect(full.status).toBe(400);
    expect(full.body.error).toMatch(/Delete one first/);
  });
});
