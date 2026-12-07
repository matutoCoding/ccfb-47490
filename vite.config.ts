import { defineConfig } from 'vite';

// 菌落成像计数系统 —— 纯前端 Vite + TypeScript
export default defineConfig({
  base: './',
  server: {
    port: 5173,
    strictPort: false,
    host: '127.0.0.1',
  },
  preview: {
    port: 4173,
    strictPort: false,
    host: '127.0.0.1',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
});
