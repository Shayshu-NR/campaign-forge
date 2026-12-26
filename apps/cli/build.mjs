// Bundles the command line tool into one file with no dependencies beyond Node itself.
import { build } from 'esbuild';
import { chmodSync, readFileSync } from 'node:fs';

const here = (p) => new URL(p, import.meta.url);
const { version } = JSON.parse(readFileSync(here('package.json'), 'utf8'));
await build({
  entryPoints: [here('src/main.ts').pathname],
  outfile: here('dist/campaign-forge.mjs').pathname,
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
  banner: { js: '#!/usr/bin/env node' },
  define: {
    __VERSION__: JSON.stringify(version),
    // The scripting types travel with the tool, so a pulled folder gets editor completion for its scripts.
    __SDK_TYPES__: JSON.stringify(readFileSync(here('../../sdk/campaign-forge.d.ts'), 'utf8')),
  },
});
chmodSync(here('dist/campaign-forge.mjs'), 0o755);
console.log('Built apps/cli/dist/campaign-forge.mjs');
