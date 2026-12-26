import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type App, type AppOptions } from '../src/app.js';
import { testDatabase } from './database.js';

export type Client = { token: string; id: string; call: (method: string, url: string, body?: unknown) => Promise<{ status: number; body: any }> };

/** Starts a fresh server on a fresh database for every test in the file. */
export function useServer(options: Partial<AppOptions> = {}) {
  const assetsDir = mkdtempSync(join(tmpdir(), 'cf-assets-'));
  const server = {} as App & { app: FastifyInstance };
  let cleanup = async () => {};
  afterAll(() => rmSync(assetsDir, { recursive: true, force: true }));
  beforeEach(async () => {
    const db = await testDatabase();
    cleanup = db.cleanup;
    Object.assign(server, await buildApp({ database: db.url, assetsDir, ...options }));
  });
  afterEach(async () => {
    await server.app.close();
    await cleanup();
  });

  async function signUp(username: string): Promise<Client> {
    const res = await server.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'correct horse' } });
    const { token, user } = res.json();
    return {
      token, id: user.id,
      call: async (method, url, body) => {
        const r = await server.app.inject({ method: method as any, url, payload: body as any, headers: { authorization: `Bearer ${token}` } });
        return { status: r.statusCode, body: r.json() };
      },
    };
  }

  /** A campaign with a game master, one player and a 10 x 10 map. */
  async function table() {
    const gm = await signUp('gamemaster');
    const player = await signUp('player');
    const campaign = (await gm.call('POST', '/api/campaigns', { name: 'Lost Mine', system: 'D&D 5e' })).body;
    const base = `/api/campaigns/${campaign.id}`;
    expect((await player.call('POST', '/api/campaigns/join', { code: campaign.inviteCode })).status).toBe(200);
    const map = (await gm.call('POST', `${base}/maps`, { name: 'Cave', cols: 10, rows: 10 })).body;
    return { gm, player, base, map, campaign };
  }

  return { server, signUp, table };
}
