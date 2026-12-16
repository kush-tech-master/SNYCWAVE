import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs'],
  target: 'node20',
  platform: 'node',
  clean: true,
  sourcemap: true,
  // the shared package ships TypeScript source; bundle it in
  noExternal: ['@syncwave/shared'],
});
