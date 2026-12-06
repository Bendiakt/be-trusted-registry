import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'

// `vite preview` (production server) answers unknown paths with index.html. For a
// missing /assets/ file (a chunk from a previous deployment) that means HTML with
// status 200, which the browser rejects as a module. Return a real 404 instead.
const missingAssets404 = () => ({
  name: 'missing-assets-404',
  configurePreviewServer (server) {
    const dist = path.resolve(server.config.root, server.config.build.outDir)
    server.middlewares.use((req, res, next) => {
      const url = (req.url || '').split('?')[0]
      if (!url.startsWith('/assets/')) return next()
      const file = path.join(dist, decodeURIComponent(url))
      if (file.startsWith(dist + path.sep) && fs.existsSync(file)) return next()
      res.statusCode = 404
      res.setHeader('Cache-Control', 'no-store')
      res.end('Not found')
    })
  },
})

export default defineConfig({
  plugins: [react(), missingAssets404()],
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    proxy: {
      '/api': 'http://localhost:5000',
      '/ws': { target: 'ws://localhost:5000', ws: true },
    },
  },
  preview: {
    host: '0.0.0.0',
    allowedHosts: true,
  },
  build: {
    // Split vendor bundles so the browser can cache them independently from
    // app code. Each chunk is content-hashed by Vite so cache busting is free.
    rollupOptions: {
      output: {
        // Rolldown (Vite 8) only accepts the function form of manualChunks.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          // Core React runtime — changes almost never
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(id)) return 'vendor'
          // i18n — large but stable; split so app code cache is unaffected
          if (/node_modules\/(i18next|react-i18next|i18next-browser-languagedetector)\//.test(id)) return 'i18n'
          return undefined
        },
      },
    },
    // Warn (not fail) if a single chunk exceeds 600 kB after minification.
    chunkSizeWarningLimit: 600,
  },
  // ── Vitest configuration ────────────────────────────────────────────────────
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.js'],
    include: ['src/**/*.{test,spec}.{js,jsx}'],
    css: false,
  },
})
