import { defineConfig } from 'tsup';

// Main and preload are bundled to CommonJS: Electron's sandboxed preload can't load ESM or
// relative modules, and the only runtime import from @opex/shared is types.
export default defineConfig({
  entry: { main: 'src/index.ts', preload: 'src/preload.ts' },
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  external: ['electron', 'koffi'],
  noExternal: ['@opex/shared'],
});
