import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Capacitor serves the bundle from a local file origin — relative paths.
  base: './',
});
