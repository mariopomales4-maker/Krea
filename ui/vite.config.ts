import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// Interfaz de Krea 2. La CSP la pone Tauri (src-tauri/tauri.conf.json).
export default defineConfig({
  root: path.resolve(__dirname, 'src'),
  base: './',
  publicDir: false,
  plugins: [react()],
  clearScreen: false,
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: { port: 5183, strictPort: true },
});
