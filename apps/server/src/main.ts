import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';

const here = dirname(fileURLToPath(import.meta.url));
const dbPath = resolve(process.env.DATABASE_PATH ?? './data/campaign-forge.db');
mkdirSync(dirname(dbPath), { recursive: true });

const { app } = await buildApp({
  dbPath,
  allowRegistration: process.env.ALLOW_REGISTRATION !== 'false',
  webDir: resolve(process.env.WEB_DIR ?? resolve(here, '../../web/dist')),
  logger: true,
});

await app.listen({ host: process.env.HOST ?? '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
