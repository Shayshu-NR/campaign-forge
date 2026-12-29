import { createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Db } from './db.js';
import { viewFor, type Ctx, type Engine, type StoredEvent } from './engine.js';
import { eventLine } from '@campaign-forge/core';
import { HttpError, newId, oneOf, str } from './util.js';

export interface Webhook {
  id: string; campaignId: string; name: string; url: string; events: string[];
  /** "gm" sends everything. "player" sends only what players can see, safe for a public channel. */
  view: 'gm' | 'player';
  enabled: boolean; createdAt: number;
  /** Shown once, when the webhook is created. */
  secret?: string;
}
export interface WebhookOptions {
  /** Allow addresses on this machine and private networks. Off by default: see `assertPublic`. */
  allowPrivate?: boolean;
  /** Waits between attempts, in ms. One entry per retry. */
  retryDelays?: number[];
  timeoutMs?: number;
}

const fromRow = (r: any): Webhook => ({
  id: r.id, campaignId: r.campaign_id, name: r.name, url: r.url, events: JSON.parse(r.events), view: r.view, enabled: !!r.enabled, createdAt: Number(r.created_at),
});
const matches = (pattern: string, type: string) =>
  pattern === '*' || pattern === type || (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)));
const KEEP_DELIVERIES = 50;

function privateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) {
    // An IPv4 address in IPv6 clothing, written either as ::ffff:10.0.0.1 or as ::ffff:a00:1.
    const rest = v6.slice(7);
    if (isIP(rest) === 4) return privateAddress(rest);
    const [hi, lo] = rest.split(':').map((h) => parseInt(h, 16)) as [number, number];
    return Number.isNaN(hi) || Number.isNaN(lo) || privateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe8') || v6.startsWith('fe9') || v6.startsWith('fea') || v6.startsWith('feb') || v6.startsWith('ff');
}

/**
 * Game masters choose where webhooks go, and anyone who can sign up can be a game master. So by
 * default the server refuses to call itself or its private network, where unprotected admin
 * services tend to live. The name is resolved here and checked again at every delivery.
 */
async function assertPublic(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addresses.length) throw new Error(`Cannot find the host "${host}"`);
  if (addresses.some(privateAddress)) throw new Error('Webhooks cannot point at this server or a private network (set WEBHOOK_ALLOW_PRIVATE=true to allow it)');
}

/**
 * Chat services take a message, not an event. An address that belongs to one gets each event as a
 * line of text in the shape that service reads, and events that are not news are not sent at all.
 */
function chatService(url: string): 'discord' | 'slack' | null {
  try {
    const { hostname, pathname } = new URL(url);
    if (/(^|\.)discord(app)?\.com$/.test(hostname) && pathname.startsWith('/api/webhooks/')) return 'discord';
    if (hostname === 'hooks.slack.com') return 'slack';
  } catch { /* not an address: no service */ }
  return null;
}
/** Links between sheets mean nothing outside the app: keep the name. Discord refuses more than 2000 characters. */
const forChat = (line: string) => {
  const text = line.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, name: string, label?: string) => label ?? name);
  return text.length > 1900 ? `${text.slice(0, 1900)}…` : text;
};

/**
 * What to send a chat service for an event: its message, or null when the event is not news.
 * Undefined when the address is not a chat service and should get the event itself.
 */
export function chatBody(url: string, event: { type: string; payload: unknown; actor?: { name: string; type: string } }): Record<string, unknown> | null | undefined {
  const service = chatService(url);
  if (!service) return undefined;
  const line = eventLine(event);
  if (line === null) return null;
  // Nobody is pinged by what a player typed into the game's chat.
  return service === 'discord' ? { content: forChat(line), allowed_mentions: { parse: [] } } : { text: forChat(line) };
}

/** Sends campaign events to other systems as signed HTTP POSTs. */
export class Webhooks {
  private chains = new Map<string, Promise<void>>();
  private closed = false;
  private retryDelays: number[];
  private timeoutMs: number;

  constructor(private db: Db, engine: Engine, private options: WebhookOptions = {}) {
    this.retryDelays = options.retryDelays ?? [2_000, 15_000];
    this.timeoutMs = options.timeoutMs ?? 8_000;
    // Events are matched to webhooks one at a time, so a slow database cannot reorder them.
    engine.listeners.add((e) => {
      this.intake = this.intake.then(() => this.onEvent(e)).catch(() => {});
    });
  }

  private gm(ctx: Ctx) {
    if (ctx.role !== 'gm') throw new HttpError(403, 'Only the game master can manage webhooks');
  }

  private async checkUrl(input: unknown): Promise<string> {
    let url: URL;
    try {
      url = new URL(str(input, 'url', 2000));
    } catch {
      throw new HttpError(400, '"url" must be a full web address, such as https://example.com/hook');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new HttpError(400, 'Webhooks need an http or https address');
    if (!this.options.allowPrivate) await assertPublic(url).catch((e: Error) => { throw new HttpError(400, e.message); });
    return url.toString();
  }

  private patterns(input: unknown): string[] {
    if (!Array.isArray(input) || !input.length || input.length > 50) throw new HttpError(400, '"events" must list at least one event type, such as "dice.rolled", "token.*" or "*"');
    return input.map((p) => str(p, 'event type', 60));
  }

  async list(ctx: Ctx): Promise<Webhook[]> {
    this.gm(ctx);
    return (await this.db.all('SELECT * FROM webhooks WHERE campaign_id = ? ORDER BY created_at', [ctx.campaignId])).map(fromRow);
  }

  private async row(ctx: Ctx, id: string) {
    this.gm(ctx);
    const row = await this.db.get('SELECT * FROM webhooks WHERE id = ? AND campaign_id = ?', [id, ctx.campaignId]);
    if (!row) throw new HttpError(404, 'Webhook not found');
    return row;
  }

  async create(ctx: Ctx, input: any): Promise<Webhook> {
    this.gm(ctx);
    const count = Number((await this.db.get('SELECT COUNT(*) AS n FROM webhooks WHERE campaign_id = ?', [ctx.campaignId]))!.n);
    if (count >= 20) throw new HttpError(400, 'A campaign can have 20 webhooks');
    const hook = {
      id: newId(), campaign_id: ctx.campaignId, name: str(input.name, 'name', 80), url: await this.checkUrl(input.url),
      secret: `whsec_${randomBytes(24).toString('base64url')}`, events: JSON.stringify(this.patterns(input.events ?? ['*'])),
      view: oneOf(input.view ?? 'gm', 'view', ['gm', 'player'] as const), enabled: input.enabled === false ? 0 : 1, created_at: Date.now(),
    };
    const cols = Object.keys(hook);
    await this.db.run(`INSERT INTO webhooks (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, Object.values(hook));
    return { ...fromRow(hook), secret: hook.secret };
  }

  async update(ctx: Ctx, id: string, patch: any): Promise<Webhook> {
    const before = await this.row(ctx, id);
    await this.db.run('UPDATE webhooks SET name = ?, url = ?, events = ?, view = ?, enabled = ? WHERE id = ?', [
      patch.name === undefined ? before.name : str(patch.name, 'name', 80),
      patch.url === undefined ? before.url : await this.checkUrl(patch.url),
      patch.events === undefined ? before.events : JSON.stringify(this.patterns(patch.events)),
      patch.view === undefined ? before.view : oneOf(patch.view, 'view', ['gm', 'player'] as const),
      (patch.enabled === undefined ? !!before.enabled : !!patch.enabled) ? 1 : 0, id]);
    return fromRow(await this.row(ctx, id));
  }

  async remove(ctx: Ctx, id: string) {
    await this.row(ctx, id);
    await this.db.run('DELETE FROM webhooks WHERE id = ?', [id]);
  }

  async deliveries(ctx: Ctx, id: string) {
    await this.row(ctx, id);
    return this.db.all(
      `SELECT id, event_type AS "eventType", seq, ok, status, error, attempts, ts FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ${KEEP_DELIVERIES}`, [id],
    ).then((rows) => rows.map((r) => ({ ...r, id: Number(r.id), seq: Number(r.seq), ok: !!r.ok, ts: Number(r.ts) })));
  }

  /** Sends a sample event now and reports how it went. */
  async test(ctx: Ctx, id: string) {
    const row = await this.row(ctx, id);
    return this.deliver(row, { seq: 0, campaignId: ctx.campaignId, type: 'webhook.test', payload: { message: 'This is a test from Campaign Forge.' }, actor: ctx.actor, ts: Date.now() }, 1);
  }

  private async onEvent(event: StoredEvent) {
    if (this.closed) return;
    const hooks = await this.db.all('SELECT * FROM webhooks WHERE campaign_id = ? AND enabled = 1', [event.campaignId]);
    for (const hook of hooks) {
      if (!(JSON.parse(hook.events) as string[]).some((p) => matches(p, event.type))) continue;
      const view = viewFor(event, hook.view === 'gm' ? 'gm' : 'player', null);
      if (!view) continue;
      if (chatBody(hook.url, view) === null) continue;
      // One at a time per webhook, so events arrive in the order they happened.
      const previous = this.chains.get(hook.id) ?? Promise.resolve();
      const next = previous.then(() => this.deliver(hook, view, this.retryDelays.length + 1).then(() => {}, () => {}));
      this.chains.set(hook.id, next);
      void next.then(() => {
        if (this.chains.get(hook.id) === next) this.chains.delete(hook.id);
      });
    }
  }

  private async deliver(hook: any, event: { seq: number; campaignId: string; type: string; payload: unknown; actor: unknown; ts: number }, maxAttempts: number) {
    const body = JSON.stringify(chatBody(hook.url, event as any) ?? { id: event.seq, campaignId: event.campaignId, type: event.type, payload: event.payload, actor: event.actor, ts: event.ts });
    const signature = `sha256=${createHmac('sha256', hook.secret).update(body).digest('hex')}`;
    let status: number | null = null;
    let error: string | null = null;
    let attempts = 0;
    while (attempts < maxAttempts && !this.closed) {
      attempts++;
      status = null;
      error = null;
      try {
        const url = new URL(hook.url);
        if (!this.options.allowPrivate) await assertPublic(url);
        const res = await fetch(url, {
          method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs),
          headers: {
            'Content-Type': 'application/json', 'User-Agent': 'Campaign-Forge-Webhook',
            'X-Campaign-Forge-Event': event.type, 'X-Campaign-Forge-Delivery': `${hook.id}.${event.seq}`, 'X-Campaign-Forge-Signature': signature,
          },
        });
        status = res.status;
        await res.arrayBuffer().catch(() => {});
        if (res.ok) break;
        error = `The receiver answered ${res.status}`;
        // Anything but "try later" will fail the same way again.
        if (res.status < 500 && res.status !== 429 && res.status !== 408) break;
      } catch (err) {
        error = (err as Error).name === 'TimeoutError' ? `No answer within ${this.timeoutMs} ms` : (err as Error).message;
      }
      if (attempts < maxAttempts) await new Promise((r) => setTimeout(r, this.retryDelays[attempts - 1] ?? 1000));
    }
    const ok = error === null;
    if (this.closed) return { ok, status, error, attempts };
    await this.db.run('INSERT INTO webhook_deliveries (webhook_id, event_type, seq, ok, status, error, attempts, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [hook.id, event.type, event.seq, ok ? 1 : 0, status, error, attempts, Date.now()]);
    await this.db.run('DELETE FROM webhook_deliveries WHERE webhook_id = ? AND id <= (SELECT MAX(id) FROM webhook_deliveries WHERE webhook_id = ?) - ?', [hook.id, hook.id, KEEP_DELIVERIES]);
    return { ok, status, error, attempts };
  }

  /** Waits for deliveries in flight. Used by tests and at shutdown. */
  private intake: Promise<void> = Promise.resolve();

  async idle() {
    for (let seen; seen !== this.intake || this.chains.size;) {
      seen = this.intake;
      await seen;
      await Promise.all([...this.chains.values()]);
    }
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.chains.values()]);
  }
}
