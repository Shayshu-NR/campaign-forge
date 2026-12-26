import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { User } from '@campaign-forge/core';
import type { Db } from './db.js';
import { HttpError, newId, str } from './util.js';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}

async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  return timingSafeEqual(await scryptAsync(password, Buffer.from(salt, 'hex'), expected.length), expected);
}

export class Auth {
  constructor(private db: Db, private allowRegistration: boolean) {}

  async register(usernameIn: unknown, passwordIn: unknown): Promise<{ user: User; token: string }> {
    const count = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users'))!.n;
    // The first account can always be created, so a fresh install is never locked out.
    if (!this.allowRegistration && count > 0) throw new HttpError(403, 'Registration is turned off on this server');
    const username = str(usernameIn, 'username', 32, 3);
    if (!/^[\w.-]+$/.test(username)) throw new HttpError(400, 'Usernames can use letters, numbers, ".", "-" and "_"');
    const password = str(passwordIn, 'password', 200, 8);
    if (await this.db.get('SELECT 1 AS x FROM users WHERE username_key = ?', [username.toLowerCase()]))
      throw new HttpError(409, 'That username is taken');
    const user = { id: newId(), username };
    await this.db.run('INSERT INTO users (id, username, username_key, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      [user.id, username, username.toLowerCase(), await hashPassword(password), Date.now()]);
    return { user, token: (await this.issue(user.id, 'session', '')).token };
  }

  async login(username: unknown, password: unknown): Promise<{ user: User; token: string }> {
    const row = await this.db.get<{ id: string; username: string; password_hash: string }>(
      'SELECT id, username, password_hash FROM users WHERE username_key = ?', [String(username ?? '').toLowerCase()]);
    if (!row || !(await checkPassword(String(password ?? ''), row.password_hash)))
      throw new HttpError(401, 'Wrong username or password');
    return { user: { id: row.id, username: row.username }, token: (await this.issue(row.id, 'session', '')).token };
  }

  /** The raw token is returned once and never stored; only its hash is kept. */
  async issue(userId: string, kind: 'session' | 'api', label: string): Promise<{ id: string; token: string }> {
    const token = `cf_${randomBytes(32).toString('base64url')}`;
    const id = newId();
    await this.db.run('INSERT INTO auth_tokens (token_hash, id, user_id, kind, label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [sha(token), id, userId, kind, label, Date.now()]);
    return { id, token };
  }

  async userForToken(token: string | undefined): Promise<User | null> {
    if (!token) return null;
    const row = await this.db.get<User>(
      'SELECT u.id, u.username FROM auth_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?', [sha(token)]);
    return row ?? null;
  }

  async revoke(token: string) {
    await this.db.run('DELETE FROM auth_tokens WHERE token_hash = ?', [sha(token)]);
  }

  listApiTokens(userId: string) {
    return this.db.all(
      `SELECT id, label, created_at AS "createdAt" FROM auth_tokens WHERE user_id = ? AND kind = 'api' ORDER BY created_at`, [userId]);
  }

  async revokeApiToken(userId: string, id: string) {
    await this.db.run(`DELETE FROM auth_tokens WHERE user_id = ? AND id = ? AND kind = 'api'`, [userId, id]);
  }
}
