import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { execSync } from 'node:child_process';
import { debugBridge } from './tools/vite-plugin-debug-bridge';

// The build stamp: the commit it was built from (GitHub Actions sets GITHUB_SHA) and when. The game
// shows it, and compares it with the deployed version.json to notice a newer deploy.
const sha = (() => {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try { return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return 'dev'; }
})();
const BUILD = { id: sha.slice(0, 7), at: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' };

// HTTPS is on so an iPhone on the LAN gets a secure context (WebGPU requires one).
export default defineConfig({
  plugins: [
    basicSsl(),
    debugBridge(),
    {
      name: 'pinwar-version',
      apply: 'build',
      generateBundle() { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(BUILD) }); },
    },
  ],
  define: { __BUILD__: JSON.stringify(BUILD) },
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
