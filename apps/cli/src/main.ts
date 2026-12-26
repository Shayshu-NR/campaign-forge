import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { diffDocs, changedFields, SYNC_FORMAT, type SyncChange, type SyncDoc, type SyncResult } from '@campaign-forge/core';
import { FolderError, fromFiles, KEPT_FILES, MANAGED_DIRS, slug, toFiles, type Files } from './folder.js';

declare const __VERSION__: string;
declare const __SDK_TYPES__: string;

const HELP = `campaign-forge ${typeof __VERSION__ === 'string' ? __VERSION__ : 'dev'}
Keep a Campaign Forge campaign as a folder of files.

  campaign-forge login <server>          Sign in to a server and remember it
  campaign-forge list                    Show the campaigns you can reach
  campaign-forge pull <campaign> [dir]   Copy a campaign into a new folder
  campaign-forge pull                    Refresh this folder from the server
  campaign-forge status                  Show what you have changed in this folder
  campaign-forge push                    Send your changes to the server

Options
  --server <url>   Which server, when you are signed in to more than one
  --username <n>   For login. The password is asked for, or read from CAMPAIGN_FORGE_PASSWORD
  --dry-run        For push: say what would happen, change nothing
  --force          For pull: throw away changes in this folder
                   For push: where the server also changed, take this folder's version
  --dir <path>     Work on another folder instead of the current one

Sign-in is kept in ~/.config/campaign-forge. Set CAMPAIGN_FORGE_TOKEN to use an API key instead.
Only game masters can pull and push. The folder is plain files: commit it to Git if you like.`;

class Fail extends Error {
  constructor(message: string, public code = 1) {
    super(message);
  }
}

// ---- arguments ---------------------------------------------------------------------------------

interface Args { command: string; rest: string[]; server?: string; username?: string; dir?: string; force: boolean; dryRun: boolean }

export function parseArgs(argv: string[]): Args {
  const args: Args = { command: '', rest: [], force: false, dryRun: false };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Fail(`${a} needs a value`);
      return v;
    };
    if (a === '--force') args.force = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--server') args.server = value();
    else if (a === '--username') args.username = value();
    else if (a === '--dir') args.dir = value();
    else if (a === '--help' || a === '-h') positional.unshift('help');
    else if (a === '--version' || a === '-v') positional.unshift('version');
    else if (a.startsWith('-')) throw new Fail(`Unknown option ${a}. Run "campaign-forge help" for the list.`);
    else positional.push(a);
  }
  args.command = positional[0] ?? 'help';
  args.rest = positional.slice(1);
  return args;
}

// ---- sign-in -----------------------------------------------------------------------------------

const configDir = () => process.env.CAMPAIGN_FORGE_CONFIG ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'campaign-forge');
const credentialsPath = () => join(configDir(), 'credentials.json');
type Credentials = { servers: Record<string, { token: string; username: string }> };

function readCredentials(): Credentials {
  try {
    return JSON.parse(readFileSync(credentialsPath(), 'utf8'));
  } catch {
    return { servers: {} };
  }
}

function saveCredentials(c: Credentials) {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  writeFileSync(credentialsPath(), `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  chmodSync(credentialsPath(), 0o600);
}

export function normaliseServer(input: string): string {
  let url: URL;
  try {
    // A bare name means https, except on this machine, where servers are rarely behind TLS.
    url = new URL(/^https?:\/\//.test(input) ? input : `${/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(input) ? 'http' : 'https'}://${input}`);
  } catch {
    throw new Fail(`"${input}" is not a server address. Use something like https://forge.example.com`);
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

function pickServer(wanted?: string): string {
  if (wanted) return normaliseServer(wanted);
  if (process.env.CAMPAIGN_FORGE_SERVER) return normaliseServer(process.env.CAMPAIGN_FORGE_SERVER);
  const known = Object.keys(readCredentials().servers);
  if (known.length === 1) return known[0]!;
  if (!known.length) throw new Fail('Not signed in to any server. Run: campaign-forge login <server>');
  throw new Fail(`You are signed in to several servers. Add --server with one of:\n  ${known.join('\n  ')}`);
}

function tokenFor(server: string): string {
  const token = process.env.CAMPAIGN_FORGE_TOKEN ?? readCredentials().servers[server]?.token;
  if (!token) throw new Fail(`Not signed in to ${server}. Run: campaign-forge login ${server}`);
  return token;
}

async function request<T>(server: string, method: string, path: string, body?: unknown, token?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${server}/api${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw new Fail(`Could not reach ${server}: ${(err as Error).cause instanceof Error ? ((err as Error).cause as Error).message : (err as Error).message}`);
  }
  const text = await res.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Fail(`${server} did not answer like a Campaign Forge server (${res.status} from ${method} /api${path}). Check the address.`);
  }
  if (res.status === 401) throw new Fail(`${server} did not accept your sign-in. Run: campaign-forge login ${server}`);
  if (!res.ok) throw new Fail(data?.error ?? `${server} answered ${res.status}`);
  return data;
}

function ask(question: string, hidden = false): Promise<string> {
  if (!process.stdin.isTTY) throw new Fail(`${question.trim()} is needed, and this is not a terminal. Use --username and CAMPAIGN_FORGE_PASSWORD, or CAMPAIGN_FORGE_TOKEN.`);
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) (rl as any)._writeToOutput = (s: string) => { if (s.includes(question)) process.stdout.write(question); };
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      done(answer);
    });
  });
}

// ---- the folder on disk ------------------------------------------------------------------------

const STATE_DIR = '.campaign-forge';
interface FolderConfig { server: string; campaignId: string }

function findFolder(start: string): string | null {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, STATE_DIR, 'config.json'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

function openFolder(args: Args): { dir: string; config: FolderConfig; base: SyncDoc | null } {
  const dir = findFolder(args.dir ?? process.cwd());
  if (!dir) throw new Fail('This is not a campaign folder. Make one with: campaign-forge pull <campaign> [dir]');
  const config: FolderConfig = JSON.parse(readFileSync(join(dir, STATE_DIR, 'config.json'), 'utf8'));
  let base: SyncDoc | null = null;
  try {
    base = JSON.parse(readFileSync(join(dir, STATE_DIR, 'base.json'), 'utf8'));
  } catch { /* a fresh clone from Git has no base until the first pull */ }
  if (base && base.format !== SYNC_FORMAT) base = null;
  return { dir, config, base };
}

function walk(dir: string, root = dir, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, root, out);
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
  return out;
}

const managed = (path: string) => /\.(json|md|ts)$/.test(path) && !KEPT_FILES.has(path) && !path.endsWith('.d.ts');

function readFolder(dir: string): Files {
  const files: Files = new Map();
  if (existsSync(join(dir, 'campaign.json'))) files.set('campaign.json', readFileSync(join(dir, 'campaign.json'), 'utf8'));
  for (const sub of MANAGED_DIRS) {
    for (const path of walk(join(dir, sub), dir)) if (managed(path)) files.set(path, readFileSync(join(dir, path), 'utf8'));
  }
  return files;
}

/** Makes the folder hold exactly `doc`, touching only files that differ. */
function writeFolder(dir: string, config: FolderConfig, doc: SyncDoc, base: SyncDoc) {
  const want = toFiles(doc);
  const have = readFolder(dir);
  for (const [path, content] of want) {
    if (have.get(path) === content) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  for (const path of have.keys()) if (!want.has(path)) rmSync(join(dir, path));
  for (const sub of MANAGED_DIRS) pruneEmpty(join(dir, sub));

  const state = join(dir, STATE_DIR);
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(state, 'base.json'), JSON.stringify(base));
  // The base copy is this machine's memory of the last pull. It does not belong in Git.
  writeFileSync(join(state, '.gitignore'), 'base.json\ncampaign-forge.d.ts\n');
  if (typeof __SDK_TYPES__ === 'string') {
    writeFileSync(join(state, 'campaign-forge.d.ts'), __SDK_TYPES__);
    const tsconfig = join(dir, 'scripts', 'tsconfig.json');
    if (existsSync(join(dir, 'scripts')) && !existsSync(tsconfig)) {
      writeFileSync(tsconfig, `${JSON.stringify({
        compilerOptions: { target: 'ES2020', lib: ['ES2020'], strict: true, noEmit: true, types: [], moduleDetection: 'force', skipLibCheck: true },
        include: ['*.ts', `../${STATE_DIR}/campaign-forge.d.ts`],
      }, null, 2)}\n`);
    }
  }
}

function pruneEmpty(dir: string) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) pruneEmpty(join(dir, entry.name));
  if (!readdirSync(dir).length) rmdirSync(dir);
}

function localDoc(dir: string, base: SyncDoc): SyncDoc {
  try {
    return fromFiles(readFolder(dir), base);
  } catch (err) {
    if (err instanceof FolderError) throw new Fail(`Some files could not be read:\n  ${err.problems.join('\n  ')}`);
    throw err;
  }
}

// ---- describing changes ------------------------------------------------------------------------

const NOUN: Record<SyncChange['type'], string> = { campaign: 'campaign', templates: 'template', entities: 'sheet', maps: 'map', tokens: 'token', scripts: 'script', sessions: 'session' };
const nameOf = (item: Record<string, any> | null) => String(item?.name ?? item?.title ?? item?.label ?? item?.kind ?? '');

export function describeChanges(changes: SyncChange[]): string[] {
  return changes.map((c) => {
    const noun = NOUN[c.type];
    if (c.type === 'campaign') return `  changed  campaign settings (${changedFields(c.base!, c.next!).join(', ')})`;
    if (!c.base) return `  new      ${noun} "${nameOf(c.next)}"`;
    if (!c.next) return `  deleted  ${noun} "${nameOf(c.base)}"`;
    return `  changed  ${noun} "${nameOf(c.next)}" (${changedFields(c.base, c.next).join(', ')})`;
  });
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const say = (line = '') => process.stdout.write(`${line}\n`);

// ---- commands ----------------------------------------------------------------------------------

async function login(args: Args) {
  if (!args.rest[0]) throw new Fail('Which server? For example: campaign-forge login https://forge.example.com');
  const server = normaliseServer(args.rest[0]);
  const username = args.username ?? await ask('Username: ');
  const password = process.env.CAMPAIGN_FORGE_PASSWORD ?? await ask('Password: ', true);
  const { token, user } = await request<{ token: string; user: { username: string } }>(server, 'POST', '/auth/login', { username, password });
  const credentials = readCredentials();
  credentials.servers[server] = { token, username: user.username };
  saveCredentials(credentials);
  say(`Signed in to ${server} as ${user.username}.`);
}

interface CampaignRow { id: string; name: string; role: string; system: string }

async function list(args: Args) {
  const server = pickServer(args.server);
  const campaigns = await request<CampaignRow[]>(server, 'GET', '/campaigns', undefined, tokenFor(server));
  if (!campaigns.length) return say(`You are not in any campaign on ${server}.`);
  const width = Math.max(...campaigns.map((c) => c.name.length));
  for (const c of campaigns) say(`${c.name.padEnd(width)}  ${c.id}  ${c.role === 'gm' ? 'game master' : c.role}${c.role === 'gm' ? '' : ' (cannot pull)'}`);
}

async function pull(args: Args) {
  const existing = args.rest.length ? null : findFolder(args.dir ?? process.cwd());
  if (!existing && !args.rest.length) throw new Fail('Which campaign? Run "campaign-forge list" to see them, then: campaign-forge pull <campaign> [dir]');

  if (existing) {
    const { dir, config, base } = openFolder(args);
    const doc = await request<SyncDoc>(config.server, 'GET', `/campaigns/${config.campaignId}/sync`, undefined, tokenFor(config.server));
    const mine = diffDocs(base ?? doc, localDoc(dir, base ?? doc));
    if (mine.length && !args.force) {
      throw new Fail(`This folder has changes that are not on the server:\n${describeChanges(mine).join('\n')}\n\nPush them first, or run "campaign-forge pull --force" to replace them with the server's version.`, 2);
    }
    const theirs = base ? diffDocs(base, doc) : [];
    writeFolder(dir, config, doc, doc);
    say(base && !theirs.length && !mine.length ? 'Already up to date.' : `Updated ${dir} from the server.`);
    if (theirs.length) say(describeChanges(theirs).join('\n'));
    return;
  }

  const server = pickServer(args.server);
  const token = tokenFor(server);
  const campaigns = await request<CampaignRow[]>(server, 'GET', '/campaigns', undefined, token);
  const wanted = args.rest[0]!;
  const matches = campaigns.filter((c) => c.id === wanted || c.name.toLowerCase() === wanted.toLowerCase());
  if (matches.length !== 1) {
    throw new Fail(`${matches.length ? 'More than one campaign is' : 'No campaign is'} called "${wanted}" on ${server}. Use an id from "campaign-forge list".`);
  }
  const campaign = matches[0]!;
  const dir = resolve(args.dir ?? args.rest[1] ?? slug(campaign.name));
  if (existsSync(dir) && readdirSync(dir).length && !args.force) throw new Fail(`${dir} already exists and is not empty. Choose another folder, or add --force to write into it.`);
  const doc = await request<SyncDoc>(server, 'GET', `/campaigns/${campaign.id}/sync`, undefined, token);
  mkdirSync(dir, { recursive: true });
  writeFolder(dir, { server, campaignId: campaign.id }, doc, doc);
  say(`Pulled "${campaign.name}" into ${dir}`);
  say(`  ${count(doc.entities.length, 'sheet')}, ${count(doc.maps.length, 'map')}, ${count(doc.scripts.length, 'script')}, ${count(doc.templates.length, 'template')}, ${count(doc.sessions.length, 'session')}`);
}

function needBase(base: SyncDoc | null): SyncDoc {
  if (!base) throw new Fail('This folder has not been pulled on this machine yet, so there is nothing to compare with. Run "campaign-forge pull" first (add --force if the files differ from the server and you want the server\'s version).');
  return base;
}

async function status(args: Args) {
  const { dir, base } = openFolder(args);
  const changes = diffDocs(needBase(base), localDoc(dir, base!));
  if (!changes.length) return say('Nothing has changed since the last pull.');
  say(`Changes in this folder since the last pull:\n${describeChanges(changes).join('\n')}\n\nSend them with: campaign-forge push`);
}

async function push(args: Args) {
  const { dir, config, base } = openFolder(args);
  const local = localDoc(dir, needBase(base));
  const changes = diffDocs(base!, local);
  if (!changes.length) return say('Nothing to push.');
  const token = tokenFor(config.server);
  const url = `/campaigns/${config.campaignId}/sync`;
  const result = await request<SyncResult>(config.server, 'POST', url, { format: SYNC_FORMAT, changes, force: args.force, dryRun: args.dryRun }, token);

  if (result.conflicts.length) {
    const lines = result.conflicts.map((c) => `  ${NOUN[c.type]} "${c.name}": ${c.message}`);
    throw new Fail(`Nothing was pushed. These clash with changes made on the server since your last pull:\n${lines.join('\n')}\n\n` +
      'To keep your version, run "campaign-forge push --force".\nTo look at the server\'s version, commit your work, run "campaign-forge pull --force", and compare the two in Git.', 2);
  }
  const summary = `${result.created} new, ${result.updated} changed, ${result.deleted} deleted`;
  if (args.dryRun) {
    say(`A push would send:\n${describeChanges(changes).join('\n')}\n\nNo clashes with the server (${summary}). Nothing was changed.`);
    return;
  }

  // Take the server's word for the new state, but keep the local version of anything it refused.
  const server = await request<SyncDoc>(config.server, 'GET', url, undefined, token);
  const merged: SyncDoc = structuredClone(server);
  const refused = new Set(result.errors.map((e) => `${e.type}:${e.id}`));
  for (const change of changes) {
    if (!refused.has(`${change.type}:${change.id}`)) continue;
    if (change.type === 'campaign') merged.campaign = local.campaign;
    else {
      const items = merged[change.type] as { id: string }[];
      const at = items.findIndex((i) => i.id === change.id);
      if (at >= 0) items.splice(at, 1);
      if (change.next) items.push(change.next as { id: string });
    }
  }
  // Things that were new, and whatever points at them, now go by the ids the server gave them.
  const real = (id: string | null) => (id !== null && result.ids[id]) || id;
  for (const t of merged.tokens) Object.assign(t, { mapId: real(t.mapId), entityId: real(t.entityId) });
  for (const m of merged.maps) m.parentId = real(m.parentId);
  merged.campaign.activeMapId = real(merged.campaign.activeMapId);
  writeFolder(dir, config, merged, server);

  say(`Pushed: ${summary}.`);
  if (result.errors.length) {
    const lines = result.errors.map((e) => `  ${NOUN[e.type]} "${e.name}": ${e.message}`);
    throw new Fail(`The server refused ${count(result.errors.length, 'change')}. Your files for these are untouched; fix them and push again:\n${lines.join('\n')}`);
  }
}

export async function main(argv: string[]): Promise<number> {
  try {
    const args = parseArgs(argv);
    switch (args.command) {
      case 'help': say(HELP); break;
      case 'version': say(typeof __VERSION__ === 'string' ? __VERSION__ : 'dev'); break;
      case 'login': await login(args); break;
      case 'list': await list(args); break;
      case 'pull': await pull(args); break;
      case 'status': await status(args); break;
      case 'push': await push(args); break;
      default: throw new Fail(`Unknown command "${args.command}". Run "campaign-forge help" for the list.`);
    }
    return 0;
  } catch (err) {
    if (!(err instanceof Fail)) throw err;
    process.stderr.write(`${err.message}\n`);
    return err.code;
  }
}

process.exitCode = await main(process.argv.slice(2));
