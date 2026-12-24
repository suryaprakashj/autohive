import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The screens (renderer) are a normal React app that Electron loads from dist/renderer.
export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  build: { outDir: '../../dist/renderer', emptyOutDir: true },
  server: { port: 5173, strictPort: true }
});
