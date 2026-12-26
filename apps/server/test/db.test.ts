import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';

it('upgrades a 0.1 SQLite database in place', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-'));
  const file = join(dir, 'old.db');
  // The users table exactly as 0.1 created it, with one account and no schema_version table.
  const old = new Database(file);
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  old.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run('u1', 'Morgan', await hashPassword('correct horse'), 1);
  old.close();

  const { app } = await buildApp({ database: file, assetsDir: dir });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'morgan', password: 'correct horse' } });
  expect(login.statusCode).toBe(200);
  expect(login.json().user).toEqual({ id: 'u1', username: 'Morgan', isAdmin: true }); // the oldest account becomes the admin
  await app.close();
  // Opening it again must not re-run migrations.
  const again = await buildApp({ database: file, assetsDir: dir });
  await again.app.close();
  rmSync(dir, { recursive: true });
});
