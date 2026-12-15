import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/web'),
  plugins: [tailwindcss(), react()],
  server: {
    port: DEFAULT_PORTS.webhookHubAdmin,
    host: process.env.WEBHOOK_HUB_ADMIN_HOST ?? DEFAULT_LISTEN_HOST,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '../../out/dist/webhook-hub'),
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
