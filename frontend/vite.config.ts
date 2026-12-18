import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

export default defineConfig(({ mode }) => {
  const pages = mode === 'pages'
  return {
    base: pages ? './' : '/',
    plugins: [react(), pages && {
      name: 'dispatch-inline-icon',
      // Switching roles changes the URL. Keep the small shared logo available
      // without another favicon request on each navigation.
      transformIndexHtml(html) {
        const svg = readFileSync(new URL('./public/favicon.svg', import.meta.url), 'base64')
        return html.replace(/href="\.?\/favicon\.svg"/, 'href="data:image/svg+xml;base64,' + svg + '"')
      },
    }],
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
