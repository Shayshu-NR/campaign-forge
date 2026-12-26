import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { User } from '@campaign-forge/core';
import type { Db } from './db.js';
import { HttpError, newId, str } from './util.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, 'hex'), expected.length), expected);
}

export class Auth {
  constructor(private db: Db, private allowRegistration: boolean) {}

  register(usernameIn: unknown, passwordIn: unknown): { user: User; token: string } {
    const userCount = (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    // The first account can always be created, so a fresh install is never locked out.
    if (!this.allowRegistration && userCount > 0) throw new HttpError(403, 'Registration is turned off on this server');
    const username = str(usernameIn, 'username', 32, 3);
    if (!/^[\w.-]+$/.test(username)) throw new HttpError(400, 'Usernames can use letters, numbers, ".", "-" and "_"');
    const password = str(passwordIn, 'password', 200, 8);
    if (this.db.prepare('SELECT 1 FROM users WHERE username = ?').get(username))
      throw new HttpError(409, 'That username is taken');
    const user = { id: newId(), username };
    this.db.prepare('INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(user.id, username, hashPassword(password), Date.now());
    return { user, token: this.issue(user.id, 'session', '').token };
  }

  login(username: unknown, password: unknown): { user: User; token: string } {
    const row = this.db.prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
      .get(String(username ?? '')) as { id: string; username: string; password_hash: string } | undefined;
    if (!row || !checkPassword(String(password ?? ''), row.password_hash))
      throw new HttpError(401, 'Wrong username or password');
    return { user: { id: row.id, username: row.username }, token: this.issue(row.id, 'session', '').token };
  }

  /** The raw token is returned once and never stored; only its hash is kept. */
  issue(userId: string, kind: 'session' | 'api', label: string): { id: string; token: string } {
    const token = `cf_${randomBytes(32).toString('base64url')}`;
    const id = newId();
    this.db.prepare('INSERT INTO auth_tokens (token_hash, id, user_id, kind, label, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sha(token), id, userId, kind, label, Date.now());
    return { id, token };
  }

  userForToken(token: string | undefined): User | null {
    if (!token) return null;
    const row = this.db.prepare(
      'SELECT u.id, u.username FROM auth_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?',
    ).get(sha(token)) as User | undefined;
    return row ?? null;
  }

  revoke(token: string) {
    this.db.prepare('DELETE FROM auth_tokens WHERE token_hash = ?').run(sha(token));
  }

  listApiTokens(userId: string) {
    return this.db.prepare(
      "SELECT id, label, created_at AS createdAt FROM auth_tokens WHERE user_id = ? AND kind = 'api' ORDER BY created_at",
    ).all(userId);
  }

  revokeApiToken(userId: string, id: string) {
    this.db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND id = ? AND kind = 'api'").run(userId, id);
  }
}
