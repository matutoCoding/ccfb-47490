import { defineConfig } from 'vite';

// 纯前端 SPA,无需后端;IndexedDB 持久化检测数据
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  server: {
    port: 5173,
    open: true,
  },
});
