import { promises as fs } from 'fs'
import path from 'path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { appFrame, excalidrawAssets } from './vite.config'

// The Spaces web app (2026-10-09): the same renderer source, a second entry
// (web.html → src/web/main.tsx) served from a domain instead of app://. So:
// absolute asset paths (deep links like /acme/s/<id> must find /assets/…),
// its own output directory, and every navigation answered with web.html —
// the dev server here, the host's rewrite in production (vercel.json).

const OUT_DIR = 'dist-web'

function spaFallback(): Plugin {
  return {
    name: 'web-spa-fallback',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? ''
        if (req.method === 'GET' && req.headers.accept?.includes('text/html') && !url.startsWith('/@') && !url.startsWith('/web.html')) {
          req.url = '/web.html'
        }
        next()
      })
    },
  }
}

// Vercel's Skew Protection (2026-12-11, "thread goes blank" in rowboat). A tab
// open across a deploy asks for chunks the new deploy renamed; the host's
// catch-all answers with web.html and the lazy import fails, blanking the
// page. Vercel keeps serving an old deploy's files to a request that names
// it with ?dpl=<deployment id>, but only Next.js and Astro add that, so the
// switch alone did nothing for this plain Vite app. This stamps the build's
// id on every reference to an emitted file: web.html's tags, the relative
// imports between chunks, Vite's preload list, the CSS's urls. Every one, not
// just the lazy ones: a module is keyed by its URL, so a chunk imported as
// both web.js and web.js?dpl=… would run twice, with two Reacts. The id is
// the build's own, so the document (always the latest deploy) and its
// chunks always agree. Off the Vercel build, and with protection off, it
// does nothing.
const DEPLOYMENT_ID = process.env.VERCEL_SKEW_PROTECTION_ENABLED === '1' ? process.env.VERCEL_DEPLOYMENT_ID : undefined

export function pinToDeployment(deploymentId: string | undefined): Plugin {
  return {
    name: 'web-pin-to-deployment',
    apply: 'build',
    enforce: 'post',
    // After the write, on the files themselves: by then every file is in the bundle,
    // including the stylesheets Vite adds to a chunk's preload list late.
    async writeBundle(options, bundle) {
      if (!deploymentId || !options.dir) return
      const query = `?dpl=${encodeURIComponent(deploymentId)}`
      // The emitted files' names (assets/<name>-<hash>.<ext>): hashed, so a quoted match is a reference.
      const names = new Set(Object.keys(bundle).filter((file) => file.startsWith('assets/')).map((file) => file.slice('assets/'.length)))
      // "./x.js" (a chunk's import), "assets/x.js" (Vite's preload list), "/assets/x.js" (HTML, CSS url()).
      const reference = /(["'(])((?:\.\/|\/?assets\/)([\w.-]+))(?=["')])/g
      const stamp = (text: string) => text.replace(reference, (match, open: string, url: string, name: string) => names.has(name) ? `${open}${url}${query}` : match)
      // Vite's preload helper tells a stylesheet by `dep.endsWith(".css")`, which a stamped
      // URL no longer does; it would load the CSS as a script. Read the name before the query.
      const cssCheck = /([\w$]+)\.endsWith\("\.css"\)(?=,[\w$]+=[\w$]+\?'\[rel="stylesheet"\]')/g
      let helpers = 0
      for (const fileName of Object.keys(bundle)) {
        if (!/\.(js|css|html)$/.test(fileName)) continue
        const file = path.join(options.dir, fileName)
        const text = stamp(await fs.readFile(file, 'utf8')).replace(cssCheck, (_m, dep: string) => {
          helpers++
          return `${dep}.split("?")[0].endsWith(".css")`
        })
        await fs.writeFile(file, text)
      }
      // A Vite upgrade that reshapes the helper must fail the build, not ship stylesheets loaded as scripts.
      if (helpers !== 1) throw new Error(`web-pin-to-deployment: expected Vite's preload helper once, found it ${helpers} times`)
    },
  }
}

export default defineConfig({
  base: '/',
  // appFrame before spaFallback: the fallback would answer the frame's page with web.html.
  plugins: [react(), tailwindcss(), excalidrawAssets(OUT_DIR), appFrame(), spaFallback(), pinToDeployment(DEPLOYMENT_ID)],
  resolve: {
    // Linked workspace dependencies must share the renderer's React instance.
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  // Its own static files: the theme script and the icon, not the desktop's public/.
  publicDir: 'web-public',
  server: {
    port: 5174,
    strictPort: true,
    // What vercel.json passes on in production (web huddles, 2026-12-01).
    proxy: { '/_rowboat': { target: process.env.ROWBOAT_API_URL ?? 'https://api.x.rowboatlabs.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/_rowboat/, '') } },
  },
  preview: { port: 5174, strictPort: true },
  build: {
    outDir: OUT_DIR,
    rollupOptions: { input: { web: path.resolve(__dirname, 'web.html') } },
  },
})
