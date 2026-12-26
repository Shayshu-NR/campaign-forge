import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';

const here = dirname(fileURLToPath(import.meta.url));
// DATABASE_URL (postgres://...) takes priority; otherwise a SQLite file is used.
let database = process.env.DATABASE_URL;
if (!database) {
  database = resolve(process.env.DATABASE_PATH ?? './data/campaign-forge.db');
  mkdirSync(dirname(database), { recursive: true });
}

const { app } = await buildApp({
  database,
  allowRegistration: process.env.ALLOW_REGISTRATION !== 'false',
  webDir: resolve(process.env.WEB_DIR ?? resolve(here, '../../web/dist')),
  assetsDir: resolve(process.env.ASSETS_DIR ?? './data/assets'),
  // The packs that ship with the server (the 5e SRD). Set PACKS_DIR to an empty folder to install none.
  packsDir: resolve(process.env.PACKS_DIR ?? resolve(here, '../../../packs')),
  webhooks: { allowPrivate: process.env.WEBHOOK_ALLOW_PRIVATE === 'true' },
  logger: true,
  trustProxy: process.env.TRUST_PROXY === 'true',
});

await app.listen({ host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
