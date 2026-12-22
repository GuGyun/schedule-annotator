import type { KnipConfig } from 'knip';

export default {
  entry: ['src/main.tsx', 'src/sw.ts', 'scripts/*.mjs'],
  project: ['src/**/*.{ts,tsx,js}', 'scripts/*.mjs', 'tests/*.mjs'],
  // CSS에서만 가져다 쓴다
  ignoreDependencies: [
    '@fontsource-variable/inter',
    '@phosphor-icons/core',
    'pretendard',
  ],
} satisfies KnipConfig;
