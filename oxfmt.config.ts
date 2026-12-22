import { defineConfig } from 'oxfmt';
import ultracite from 'ultracite/oxfmt';

export default defineConfig({
  ...ultracite,
  ignorePatterns: [
    ...(ultracite.ignorePatterns ?? []),
    'docs/**',
    'legacy/**',
    'public/**',
  ],
  proseWrap: 'preserve',
  singleQuote: true,
  trailingComma: 'all',
});
