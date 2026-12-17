// Bündelt den Bot (inkl. @forseti/shared) in eine einzelne ESM-Datei.
// Externe npm-Pakete bleiben in node_modules.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const pkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
const sharedEntry = fileURLToPath(new URL('../../../packages/shared/src/index.ts', import.meta.url));

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  packages: 'external',
  // Das Workspace-Paket liegt als TypeScript-Quelltext vor und wird deshalb mitgebündelt.
  plugins: [
    {
      name: 'bundle-shared',
      setup(b) {
        b.onResolve({ filter: /^@forseti\/shared$/ }, () => ({ path: sharedEntry }));
      },
    },
  ],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  logLevel: 'info',
});
