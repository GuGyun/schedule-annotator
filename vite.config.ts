import path from 'node:path';

import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// GitHub Pages가 main 브랜치의 docs 폴더를 제공한다. 상대 경로라 저장소 이름이 바뀌어도 동작한다.
export default defineConfig({
  base: './',
  build: { outDir: 'docs', chunkSizeWarningLimit: 3000 },
  plugins: [viteReact()],
  resolve: { alias: { '~': path.resolve(import.meta.dirname, 'src') } },
  server: { port: 3000 },
});
