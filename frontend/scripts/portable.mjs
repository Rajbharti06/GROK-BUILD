// Build the same browser room as Pages, without a server or external assets.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { build } from 'vite'

const photos = ['flora-interior.webp', 'flora-coffee.webp']
const bees = (await readdir('public/images/bees')).filter(file => file.endsWith('.webp'))
const images = {}
for (const path of [...photos, ...bees.map(file => 'bees/' + file)]) {
  images[path] = 'data:image/webp;base64,' + await readFile('public/images/' + path, 'base64')
}

const { output } = await build({
  mode: 'pages',
  define: { 'import.meta.env.DISPATCH_PORTABLE_IMAGES': JSON.stringify(images) },
  build: {
    write: false,
    copyPublicDir: false,
    assetsInlineLimit: Infinity,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
const html = output.find(asset => asset.fileName === 'index.html').source
const js = output.find(asset => asset.type === 'chunk').code
const css = output.find(asset => asset.fileName.endsWith('.css')).source
const page = html
  .replace(/<script type="module"[^>]+src="[^"]+"><\/script>/, () =>
    '<script type="module">' + js.replace(/<\/script/gi, '<\\/script') + '</script>')
  .replace(/<link rel="stylesheet"[^>]+href="[^"]+">/, () => '<style>' + css + '</style>')
if (output.length !== 3 || !page.includes('<style>') || !page.includes('<script type="module">')) {
  throw new Error('Unexpected Vite output. Check that the download works offline.')
}

await mkdir('.qa', { recursive: true })
await writeFile('.qa/Dispatch-Hive.html', page)
console.log('Created .qa/Dispatch-Hive.html')
