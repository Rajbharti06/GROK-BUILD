import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

export default defineConfig(({ mode }) => {
  const pages = mode === 'pages'
  return {
    base: pages ? './' : '/',
    plugins: [react()],
    build: { outDir: pages ? 'dist-demo' : 'dist' },
    // Provider code belongs to Node. Keep it out of both client bundles,
    // including the graph Vite resolves before dropping the Pages branch.
    resolve: { alias: [{
      find: /^\.\.?\/llm\.mjs$/,
      replacement: fileURLToPath(new URL('./src/pages/llm.mjs', import.meta.url)),
    }] },
    server: { proxy: { '/room': 'http://127.0.0.1:8787' } },
  }
})
