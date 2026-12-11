import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/web'),
  plugins: [tailwindcss(), react()],
  server: {
    port: 3100,
    host: '127.0.0.1',
    strictPort: true,
    proxy: process.env.MG_DEV_BACKEND_PORT
      ? {
          '/api': `http://127.0.0.1:${process.env.MG_DEV_BACKEND_PORT}`,
          '/internal': `http://127.0.0.1:${process.env.MG_DEV_BACKEND_PORT}`,
        }
      : undefined,
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '../../out/dist/mail-collector'),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /[\\/]node_modules[\\/].*(react|react-dom|scheduler)/ },
            {
              name: 'vendor-ui',
              test: /[\\/]node_modules[\\/].*(@base-ui|@floating-ui|lucide-react)/,
            },
            { name: 'vendor-motion', test: /[\\/]node_modules[\\/].*(motion|framer-motion)/ },
          ],
        },
      },
    },
  },
});
