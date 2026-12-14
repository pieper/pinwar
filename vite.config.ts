import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { debugBridge } from './tools/vite-plugin-debug-bridge';

// HTTPS is on so an iPhone on the LAN gets a secure context (WebGPU requires one).
export default defineConfig({
  plugins: [basicSsl(), debugBridge()],
  server: {
    host: true,
    port: 5191,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    // AudioWorklet modules must load from a real URL (Safari refuses data: URLs in addModule)
    assetsInlineLimit: (file: string) => (file.includes('/worklets/') ? false : undefined),
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
} as any);
