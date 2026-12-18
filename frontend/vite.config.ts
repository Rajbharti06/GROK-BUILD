import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/',
  plugins: [react()],
  server: { proxy: { '/room': 'http://127.0.0.1:8787' } },
})
