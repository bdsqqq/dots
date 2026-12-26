import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/**
 * `vite build` writes the page the server serves (web/dist, copied into the app).
 * `--mode test` also builds fixtures.html (components rendered from supplied data) into web/dist-test, for Playwright only.
 * `vite` (dev) serves the page with hot reload and forwards /api to a server started with `--dev-origin` (see scripts/dev.ts).
 */
export default defineConfig(({ mode }) => ({
  root: here('.'),
  base: './',
  plugins: [react()],
  build: {
    outDir: here(mode === 'test' ? 'dist-test' : 'dist'),
    emptyOutDir: true,
    rollupOptions: { input: mode === 'test' ? [here('index.html'), here('fixtures.html')] : [here('index.html')] },
  },
  server: {
    host: '127.0.0.1', port: 5173, strictPort: true,
    // The server checks Host exactly, so the proxy presents itself as the server's own address; Origin stays the dev origin.
    proxy: { '/api': { target: 'http://127.0.0.1:' + (process.env.TRANSCRIBER_DEV_PORT ?? '47823'), changeOrigin: true } },
  },
}))
