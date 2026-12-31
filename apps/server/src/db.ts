import Database from 'better-sqlite3';
import pg from 'pg';

/**
 * A deliberately small database interface so the same engine runs on SQLite and PostgreSQL.
 * SQL is written once, with `?` placeholders, in the subset both databases share:
 * JSON is stored as TEXT, booleans as 0/1, timestamps as milliseconds in BIGINT columns.
 */
export interface Db {
  dialect: 'sqlite' | 'postgres';
  get<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
  all<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<void>;
  close(): Promise<void>;
}

/** Each entry runs once, in order. Never edit a migration that has shipped; add a new one. */
const MIGRATIONS: string[] = [
  // 1: the 0.1 schema
  `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS auth_tokens (
    token_hash TEXT PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS campaigns (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    system TEXT NOT NULL DEFAULT '',
    active_map_id TEXT,
    invite_code TEXT NOT NULL UNIQUE,
    combat TEXT NOT NULL DEFAULT '{"active":false,"round":0,"currentId":null,"combatants":[]}',
    created_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS members (
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    PRIMARY KEY (campaign_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS entities (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    owner_id TEXT,
    visibility TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    gm_data TEXT NOT NULL DEFAULT '{}',
    updated_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS entities_campaign ON entities(campaign_id);
  CREATE TABLE IF NOT EXISTS maps (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    parent_id TEXT,
    name TEXT NOT NULL,
    cols INTEGER NOT NULL,
    rows INTEGER NOT NULL,
    background_url TEXT,
    fog_enabled INTEGER NOT NULL DEFAULT 0,
    revealed TEXT NOT NULL DEFAULT '[]',
    walls TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS tokens (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    entity_id TEXT,
    label TEXT NOT NULL,
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    size INTEGER NOT NULL DEFAULT 1,
    color TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS events (
    seq {{serial}},
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    public_payload TEXT,
    audience TEXT NOT NULL,
    actor TEXT NOT NULL,
    depth INTEGER NOT NULL DEFAULT 0,
    ts BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS events_campaign ON events(campaign_id, seq);
  CREATE TABLE IF NOT EXISTS scripts (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    subscriptions TEXT NOT NULL DEFAULT '[]',
    commands TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    updated_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS script_logs (
    id {{serial}},
    script_id TEXT NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
    ts BIGINT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS script_state (
    script_id TEXT NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (script_id, key)
  );
  `,
  // 2: case-insensitive usernames without relying on a database-specific collation
  `
  ALTER TABLE users ADD COLUMN username_key TEXT;
  UPDATE users SET username_key = lower(username);
  CREATE UNIQUE INDEX users_username_lower ON users(username_key);
  `,
  // 3: server admins and one-time password reset links
  `
  ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
  UPDATE users SET is_admin = 1 WHERE id = (SELECT id FROM users ORDER BY created_at LIMIT 1);
  CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  `,
  // 4: hex grids, vision and lighting, drawings, token art, uploaded images
  `
  ALTER TABLE maps ADD COLUMN grid_type TEXT NOT NULL DEFAULT 'square';
  ALTER TABLE maps ADD COLUMN cell_units REAL NOT NULL DEFAULT 5;
  ALTER TABLE maps ADD COLUMN unit_name TEXT NOT NULL DEFAULT 'ft';
  ALTER TABLE maps ADD COLUMN vision INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE maps ADD COLUMN dark INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE maps ADD COLUMN visible TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE maps ADD COLUMN drawings TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE tokens ADD COLUMN image_url TEXT;
  ALTER TABLE tokens ADD COLUMN sight INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tokens ADD COLUMN light INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tokens ADD COLUMN darkvision INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE assets (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_by TEXT,
    created_at BIGINT NOT NULL
  );
  `,
  // 5: sheet templates and compendium packs
  `
  CREATE TABLE templates (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    fields TEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (campaign_id, kind)
  );
  CREATE TABLE packs (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    version TEXT NOT NULL,
    name TEXT NOT NULL,
    system TEXT NOT NULL,
    description TEXT NOT NULL,
    license TEXT NOT NULL,
    attribution TEXT NOT NULL,
    templates TEXT NOT NULL,
    entry_count INTEGER NOT NULL,
    created_at BIGINT NOT NULL
  );
  CREATE TABLE pack_entries (
    id TEXT PRIMARY KEY,
    pack_id TEXT NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    summary TEXT NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX pack_entries_lookup ON pack_entries (pack_id, kind, name_key);
  `,
  // 6: player scripts, webhooks, undo history
  `
  ALTER TABLE scripts ADD COLUMN author_id TEXT;
  ALTER TABLE scripts ADD COLUMN run_as TEXT NOT NULL DEFAULT 'gm';
  ALTER TABLE scripts ADD COLUMN status TEXT NOT NULL DEFAULT 'approved';
  ALTER TABLE scripts ADD COLUMN review_note TEXT NOT NULL DEFAULT '';
  CREATE TABLE webhooks (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events TEXT NOT NULL,
    view TEXT NOT NULL DEFAULT 'gm',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at BIGINT NOT NULL
  );
  CREATE TABLE webhook_deliveries (
    id {{serial}},
    webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    seq BIGINT NOT NULL,
    ok INTEGER NOT NULL,
    status INTEGER,
    error TEXT,
    attempts INTEGER NOT NULL,
    ts BIGINT NOT NULL
  );
  CREATE INDEX webhook_deliveries_hook ON webhook_deliveries (webhook_id, id);
  CREATE TABLE history (
    id {{serial}},
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    actor TEXT NOT NULL,
    changes TEXT NOT NULL,
    redo TEXT,
    undone INTEGER NOT NULL DEFAULT 0,
    ts BIGINT NOT NULL
  );
  CREATE INDEX history_campaign ON history (campaign_id, id);
  `,
  // 7: notes on sheets, the in-game calendar, sessions
  `
  ALTER TABLE entities ADD COLUMN body TEXT NOT NULL DEFAULT '';
  ALTER TABLE campaigns ADD COLUMN calendar TEXT NOT NULL DEFAULT '';
  ALTER TABLE campaigns ADD COLUMN game_time BIGINT NOT NULL DEFAULT 0;
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    scheduled_at BIGINT,
    status TEXT NOT NULL DEFAULT 'planned',
    recap TEXT NOT NULL DEFAULT '',
    gm_notes TEXT NOT NULL DEFAULT '',
    rsvps TEXT NOT NULL DEFAULT '{}',
    started_at BIGINT,
    ended_at BIGINT,
    first_seq BIGINT,
    last_seq BIGINT,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX sessions_campaign ON sessions (campaign_id, created_at);
  `,
  // 8: each person's theme choice and the themes they uploaded
  `
  ALTER TABLE users ADD COLUMN themes TEXT NOT NULL DEFAULT '';
  `,
  // 9: music and ambience
  `
  CREATE TABLE tracks (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    volume DOUBLE PRECISION NOT NULL DEFAULT 1,
    looping INTEGER NOT NULL DEFAULT 1,
    loop_start DOUBLE PRECISION NOT NULL DEFAULT 0,
    loop_end DOUBLE PRECISION,
    fade_in DOUBLE PRECISION NOT NULL DEFAULT 2,
    fade_out DOUBLE PRECISION NOT NULL DEFAULT 2,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX tracks_campaign ON tracks (campaign_id, name);
  ALTER TABLE maps ADD COLUMN ambience_track_id TEXT;
  ALTER TABLE campaigns ADD COLUMN audio TEXT NOT NULL DEFAULT '';
  `,
  // 10: sound effects, which play over the music
  `
  ALTER TABLE tracks ADD COLUMN kind TEXT NOT NULL DEFAULT 'music';
  `,
  // 11: animations drawn on the map
  `
  CREATE TABLE animations (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    steps TEXT NOT NULL,
    sound TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL
  );
  CREATE INDEX animations_campaign ON animations (campaign_id, name);
  `,
  // 12: custom tiles, and map areas that react to tokens and clicks
  `
  CREATE TABLE tiles (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    asset_id TEXT,
    blocks_sight INTEGER NOT NULL DEFAULT 0,
    blocks_move INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX tiles_campaign ON tiles (campaign_id, name);
  ALTER TABLE maps ADD COLUMN tiles TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE maps ADD COLUMN areas TEXT NOT NULL DEFAULT '[]';
  `,
  // 13: how each token moves across the map
  `
  ALTER TABLE tokens ADD COLUMN motion TEXT NOT NULL DEFAULT '';
  `,
  // 14: which sheet fields are hit points
  `
  ALTER TABLE campaigns ADD COLUMN combat_rules TEXT NOT NULL DEFAULT '';
  `,
  // 15: maps whose picture is not drawn to a grid
  `
  ALTER TABLE maps ADD COLUMN grid_shown INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE maps ADD COLUMN view TEXT NOT NULL DEFAULT 'flat';
  `,
  // 16: how levels are earned, and which coins exist
  `
  ALTER TABLE campaigns ADD COLUMN progression TEXT NOT NULL DEFAULT '';
  `,
  // 17: when a planned session's reminder went out
  `
  ALTER TABLE sessions ADD COLUMN reminded_at BIGINT;
  `,
  // 18: mods installed in a campaign, and which scripts each brought
  `
  CREATE TABLE IF NOT EXISTS mods (
    id TEXT PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
    mod_id TEXT NOT NULL,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    requires TEXT NOT NULL DEFAULT '[]',
    settings TEXT NOT NULL DEFAULT '[]',
    setting_values TEXT NOT NULL DEFAULT '{}',
    made TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    installed_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    UNIQUE (campaign_id, mod_id)
  );
  ALTER TABLE scripts ADD COLUMN mod_id TEXT;
  `,
  // 19: the panels and buttons a mod adds to the app, and what its scripts last put in the panels
  `
  ALTER TABLE mods ADD COLUMN ui TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE mods ADD COLUMN panel_state TEXT NOT NULL DEFAULT '{}';
  `,
  // 20: sheets shown to chosen players, and thin walls along the edges of cells
  `
  ALTER TABLE entities ADD COLUMN shared_with TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE maps ADD COLUMN edges TEXT NOT NULL DEFAULT '[]';
  `,
];

const statements = (sql: string) => sql.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);

async function migrate(db: Db) {
  await db.run('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = await db.get<{ version: number }>('SELECT MAX(version) AS version FROM schema_version');
  let version = row?.version ?? 0;
  const serial = db.dialect === 'sqlite' ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY';
  for (; version < MIGRATIONS.length; version++) {
    for (const sql of statements(MIGRATIONS[version]!.replaceAll('{{serial}}', serial))) await db.run(sql);
    await db.run('INSERT INTO schema_version (version) VALUES (?)', [version + 1]);
  }
}

function openSqlite(path: string): Db {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const cache = new Map<string, Database.Statement>();
  const prepare = (sql: string) => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };
  return {
    dialect: 'sqlite',
    get: async (sql, params = []) => prepare(sql).get(...params) as any,
    all: async (sql, params = []) => prepare(sql).all(...params) as any[],
    // Statements with RETURNING must be read, so run() goes through all() when rows may come back.
    run: async (sql, params = []) => void (prepare(sql).reader ? prepare(sql).all(...params) : prepare(sql).run(...params)),
    close: async () => void db.close(),
  };
}

// PostgreSQL returns BIGINT as text by default; every BIGINT here is a timestamp or sequence number that fits a double.
pg.types.setTypeParser(20, Number);

function openPostgres(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const cache = new Map<string, string>();
  const convert = (sql: string) => {
    let out = cache.get(sql);
    if (!out) {
      let n = 0;
      cache.set(sql, (out = sql.replace(/\?/g, () => `$${++n}`)));
    }
    return out;
  };
  return {
    dialect: 'postgres',
    get: async (sql, params = []) => (await pool.query(convert(sql), params)).rows[0],
    all: async (sql, params = []) => (await pool.query(convert(sql), params)).rows,
    run: async (sql, params = []) => void (await pool.query(convert(sql), params)),
    close: () => pool.end(),
  };
}

/** `location` is a postgres:// URL or a SQLite file path (":memory:" for a throwaway database). */
export async function openDb(location: string): Promise<Db> {
  const db = /^postgres(ql)?:\/\//.test(location) ? openPostgres(location) : openSqlite(location);
  await migrate(db);
  return db;
}
