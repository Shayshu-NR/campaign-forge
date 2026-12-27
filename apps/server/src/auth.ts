import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DEFAULT_THEME, MAX_UPLOADED_THEMES, parseTheme, readThemeState, themeById, type Theme, type ThemeState, type User } from '@campaign-forge/core';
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

/**
 * Counts failures per key in a sliding window, in memory. Enough to make password guessing
 * impractical on a single server; it resets when the server restarts.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private limit: number, private windowMs: number) {}

  /** Throws when the key is over its limit. */
  check(key: string) {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    this.hits.set(key, recent);
    if (recent.length >= this.limit) {
      const minutes = Math.ceil((this.windowMs - (now - recent[0]!)) / 60_000);
      throw new HttpError(429, `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
    }
  }
  record(key: string) {
    const list = this.hits.get(key) ?? [];
    list.push(Date.now());
    this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (Date.now() - v[v.length - 1]! > this.windowMs) this.hits.delete(k);
  }
  clear(key: string) {
    this.hits.delete(key);
  }
}

const RESET_LINK_HOURS = 24;
const toUser = (r: { id: string; username: string; is_admin: number }): User => ({ id: r.id, username: r.username, isAdmin: !!r.is_admin });

export class Auth {
  /** 5 wrong passwords per account and address, or 30 per address, in 10 minutes. */
  private byAccount = new RateLimiter(5, 10 * 60_000);
  private byAddress = new RateLimiter(30, 10 * 60_000);
  private signUps = new RateLimiter(10, 60 * 60_000);

  constructor(private db: Db, private allowRegistration: boolean) {}

  async register(usernameIn: unknown, passwordIn: unknown, address = ''): Promise<{ user: User; token: string }> {
    this.signUps.check(address);
    const count = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users'))!.n;
    // The first account can always be created, so a fresh install is never locked out.
    if (!this.allowRegistration && count > 0) throw new HttpError(403, 'Registration is turned off on this server');
    const username = str(usernameIn, 'username', 32, 3);
    if (!/^[\w.-]+$/.test(username)) throw new HttpError(400, 'Usernames can use letters, numbers, ".", "-" and "_"');
    const password = str(passwordIn, 'password', 200, 8);
    if (await this.db.get('SELECT 1 AS x FROM users WHERE username_key = ?', [username.toLowerCase()]))
      throw new HttpError(409, 'That username is taken');
    // Whoever sets the server up is its admin.
    const user: User = { id: newId(), username, isAdmin: count === 0 };
    await this.db.run('INSERT INTO users (id, username, username_key, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [user.id, username, username.toLowerCase(), await hashPassword(password), user.isAdmin ? 1 : 0, Date.now()]);
    this.signUps.record(address);
    return { user, token: (await this.issue(user.id, 'session', '')).token };
  }

  async login(username: unknown, password: unknown, address = ''): Promise<{ user: User; token: string }> {
    const name = String(username ?? '').toLowerCase();
    const key = `${address}|${name}`;
    this.byAddress.check(address);
    this.byAccount.check(key);
    const row = await this.db.get<{ id: string; username: string; is_admin: number; password_hash: string }>(
      'SELECT id, username, is_admin, password_hash FROM users WHERE username_key = ?', [name]);
    if (!row || !(await checkPassword(String(password ?? ''), row.password_hash))) {
      this.byAddress.record(address);
      this.byAccount.record(key);
      throw new HttpError(401, 'Wrong username or password');
    }
    this.byAccount.clear(key);
    return { user: toUser(row), token: (await this.issue(row.id, 'session', '')).token };
  }

  /** Changes the password and signs out every other browser. API keys keep working. */
  async changePassword(user: User, currentToken: string, current: unknown, next: unknown, address = '') {
    const key = `${address}|pw|${user.id}`;
    this.byAccount.check(key);
    const row = await this.db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', [user.id]);
    if (!row || !(await checkPassword(String(current ?? ''), row.password_hash))) {
      this.byAccount.record(key);
      throw new HttpError(403, 'The current password is wrong');
    }
    await this.setPassword(user.id, next, currentToken);
  }

  private async setPassword(userId: string, next: unknown, keepToken?: string) {
    await this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(str(next, 'new password', 200, 8)), userId]);
    await this.db.run(`DELETE FROM auth_tokens WHERE user_id = ? AND kind = 'session' AND token_hash <> ?`, [userId, keepToken ? sha(keepToken) : '']);
  }

  // ---- server admin ---------------------------------------------------------------------

  private admin(user: User) {
    if (!user.isAdmin) throw new HttpError(403, 'Only a server admin can do that');
  }

  async listUsers(user: User) {
    this.admin(user);
    const rows = await this.db.all<{ id: string; username: string; is_admin: number; created_at: number }>(
      'SELECT id, username, is_admin, created_at FROM users ORDER BY created_at');
    return rows.map((r) => ({ ...toUser(r), createdAt: r.created_at }));
  }

  async setAdmin(user: User, userId: string, isAdmin: boolean) {
    this.admin(user);
    if (userId === user.id && !isAdmin) throw new HttpError(400, 'You cannot remove your own admin rights');
    await this.db.run('UPDATE users SET is_admin = ? WHERE id = ?', [isAdmin ? 1 : 0, userId]);
  }

  /** A one-time token an admin hands to someone who is locked out. There is no email on a self-hosted server. */
  async createResetToken(user: User, userId: string): Promise<{ token: string; expiresAt: number }> {
    this.admin(user);
    if (!(await this.db.get('SELECT 1 AS x FROM users WHERE id = ?', [userId]))) throw new HttpError(404, 'Account not found');
    const token = `cfr_${randomBytes(32).toString('base64url')}`;
    const expiresAt = Date.now() + RESET_LINK_HOURS * 3_600_000;
    await this.db.run('DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?', [userId, Date.now()]);
    await this.db.run('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [sha(token), userId, expiresAt]);
    return { token, expiresAt };
  }

  async resetPassword(token: unknown, next: unknown, address = '') {
    this.byAddress.check(address);
    const row = await this.db.get<{ user_id: string; expires_at: number }>(
      'SELECT user_id, expires_at FROM password_resets WHERE token_hash = ?', [sha(String(token ?? ''))]);
    if (!row || row.expires_at < Date.now()) {
      this.byAddress.record(address);
      throw new HttpError(400, 'This reset link is not valid any more. Ask a server admin for a new one.');
    }
    await this.setPassword(row.user_id, next);
    await this.db.run('DELETE FROM password_resets WHERE user_id = ?', [row.user_id]);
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
    const row = await this.db.get<{ id: string; username: string; is_admin: number }>(
      'SELECT u.id, u.username, u.is_admin FROM auth_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?', [sha(token)]);
    return row ? toUser(row) : null;
  }

  // ---- appearance ---------------------------------------------------------------------------

  async themes(userId: string): Promise<ThemeState> {
    const row = await this.db.get<{ themes: string }>('SELECT themes FROM users WHERE id = ?', [userId]);
    let stored: unknown = null;
    try {
      stored = JSON.parse(row?.themes || 'null');
    } catch { /* treated as no choice made */ }
    return readThemeState(stored);
  }

  private async saveThemes(userId: string, state: ThemeState): Promise<ThemeState> {
    await this.db.run('UPDATE users SET themes = ? WHERE id = ?', [JSON.stringify(state), userId]);
    return state;
  }

  /** Switches to a built-in theme or one this person uploaded. */
  async chooseTheme(userId: string, id: unknown): Promise<ThemeState> {
    const state = await this.themes(userId);
    if (typeof id !== 'string' || themeById(state, id).id !== id) throw new HttpError(400, 'There is no theme with that id');
    return this.saveThemes(userId, { ...state, active: id });
  }

  /** Stores an uploaded theme and switches to it. A theme with the same name replaces the old one. */
  async uploadTheme(userId: string, file: unknown): Promise<ThemeState> {
    let theme: Theme;
    try {
      theme = parseTheme(file);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    const state = await this.themes(userId);
    const uploaded = [...state.uploaded.filter((t) => t.id !== theme.id), theme];
    if (uploaded.length > MAX_UPLOADED_THEMES) throw new HttpError(400, `You can keep ${MAX_UPLOADED_THEMES} uploaded themes. Delete one first.`);
    return this.saveThemes(userId, { active: theme.id, uploaded });
  }

  async removeTheme(userId: string, id: string): Promise<ThemeState> {
    const state = await this.themes(userId);
    if (!state.uploaded.some((t) => t.id === id)) throw new HttpError(404, 'Theme not found');
    return this.saveThemes(userId, { active: state.active === id ? DEFAULT_THEME.id : state.active, uploaded: state.uploaded.filter((t) => t.id !== id) });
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
