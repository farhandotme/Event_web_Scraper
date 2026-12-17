import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist' },
  // In development, API calls go to the server on port 3000.
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
});
