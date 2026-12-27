import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // React changes rarely: a separate file stays in the browser cache across releases
        manualChunks: { react: ['react', 'react-dom'] }
      }
    }
  },
  server: {
    host: '0.0.0.0',
    port: 5173
  }
});
