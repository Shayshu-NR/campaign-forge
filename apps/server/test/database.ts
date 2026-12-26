import { randomBytes } from 'node:crypto';
import pg from 'pg';

/**
 * A fresh database per test. By default that is in-memory SQLite. With TEST_DATABASE_URL set to a
 * PostgreSQL server, each test gets its own schema, dropped afterwards.
 */
export async function testDatabase(): Promise<{ url: string; cleanup: () => Promise<void> }> {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) return { url: ':memory:', cleanup: async () => {} };
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const url = new URL(base);
  url.searchParams.set('options', `-c search_path=${schema}`);
  return {
    url: url.toString(),
    cleanup: async () => {
      const c = new pg.Client({ connectionString: base });
      await c.connect();
      await c.query(`DROP SCHEMA ${schema} CASCADE`);
      await c.end();
    },
  };
}
