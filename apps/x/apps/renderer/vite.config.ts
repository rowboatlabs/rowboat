import fs from "node:fs"
import path from "path"
import { defineConfig, type Plugin } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { APP_FRAME_CSP, APP_FRAME_URL } from './src/components/spaces/apps/app-frame-policy'

// Excalidraw resolves its fonts from window.EXCALIDRAW_ASSET_PATH (set to
// './excalidraw-assets/' by the whiteboard pane); unset it falls back to a
// CDN — broken offline and wrong for a desktop app. This plugin self-hosts:
// dev serves the fonts straight out of node_modules, build copies them into
// dist so the packaged app:// origin carries them.
export function excalidrawAssets(outDir = 'dist'): Plugin {
  const fontsSrc = path.resolve(__dirname, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts')
  const prefix = '/excalidraw-assets/'
  return {
    name: 'excalidraw-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0]
        if (!url.startsWith(`${prefix}fonts/`)) return next()
        const rel = path.normalize(decodeURIComponent(url.slice(`${prefix}fonts/`.length)))
        const file = path.join(fontsSrc, rel)
        if (rel.startsWith('..') || !file.startsWith(fontsSrc) || !fs.existsSync(file)) return next()
        res.setHeader('content-type', file.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream')
        fs.createReadStream(file).pipe(res)
      })
    },
    closeBundle() {
      const fontsOut = path.resolve(__dirname, outDir, 'excalidraw-assets/fonts')
      if (fs.existsSync(fontsSrc)) fs.cpSync(fontsSrc, fontsOut, { recursive: true })
    },
  }
}

// The frame a server app runs in (harbor spec §8 Server apps, 2026-12-26):
// one static page, src/components/spaces/apps/app-frame.html, served at
// /app-frame.html by the desktop and the web app alike. It is not a Vite
// entry: nothing is bundled into it and nothing of the app's is linked from
// it, which is the point. Dev answers the path before any SPA fallback can;
// build writes the file beside index.html / web.html.
export function appFrame(): Plugin {
  const file = path.resolve(__dirname, 'src/components/spaces/apps/app-frame.html')
  return {
    name: 'app-frame',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? '').split('?')[0] !== APP_FRAME_URL) return next()
        res.setHeader('content-type', 'text/html; charset=utf-8')
        res.setHeader('content-security-policy', APP_FRAME_CSP)
        res.setHeader('cache-control', 'no-store')
        res.end(fs.readFileSync(file))
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: APP_FRAME_URL.slice(1), source: fs.readFileSync(file, 'utf8') })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: './',  // Use relative paths for assets (required for Electron custom protocol)
  plugins: [
    react(),
    tailwindcss(),
    excalidrawAssets(),
    appFrame(),
  ],
  resolve: {
    // Linked workspace dependencies must share the renderer's React instance.
    dedupe: ['react', 'react-dom'],
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: 'dist',
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
})
