import { defineConfig } from 'vite';

// 相对基址，便于把 dist 放到任意静态目录 / 离线环境打开
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
    sourcemap: false,
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 4180,
  },
});
