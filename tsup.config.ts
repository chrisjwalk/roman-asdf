import { defineConfig } from 'tsup';

import pkg from './package.json';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    mast: 'src/mast.ts',
    cli: 'src/cli.ts',
  },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'node20',
  outDir: 'dist',
  define: {
    // The CLI version is baked at build time (zwift convention).
    __ROMAN_ASDF_VERSION__: JSON.stringify(pkg.version),
  },
});
