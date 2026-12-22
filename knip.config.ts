import type { KnipConfig } from 'knip';

export default {
  entry: ['src/main.tsx', 'src/sw.ts', 'scripts/*.mjs'],
  project: ['src/**/*.{ts,tsx,js}', 'scripts/*.mjs', 'tests/*.mjs'],
} satisfies KnipConfig;
