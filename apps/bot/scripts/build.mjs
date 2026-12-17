// Bundles the bot (including @forseti/shared) into a single ESM file.
// External npm packages stay in node_modules.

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
  // The workspace package ships as TypeScript source, so it is bundled too.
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
