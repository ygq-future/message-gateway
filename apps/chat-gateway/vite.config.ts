import { DEFAULT_LISTEN_HOST, DEFAULT_PORTS } from '@mg/shared/defaults';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/web'),
  plugins: [tailwindcss(), react()],
  server: {
    port: DEFAULT_PORTS.chatGateway,
    host: process.env.CHAT_GATEWAY_HOST ?? DEFAULT_LISTEN_HOST,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(import.meta.dirname, '../../out/dist/chat-gateway'),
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
