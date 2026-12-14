import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Les appels /api et les vidéos /media partent vers le serveur Node local.
    proxy: { '/api': 'http://127.0.0.1:4300', '/media': 'http://127.0.0.1:4300' },
  },
});
