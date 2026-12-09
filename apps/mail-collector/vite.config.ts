import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/web'),
  plugins: [tailwindcss(), react()],
  build: {
    outDir: path.resolve(import.meta.dirname, '../../out/dist/mail-collector'),
    emptyOutDir: true,
  },
});
