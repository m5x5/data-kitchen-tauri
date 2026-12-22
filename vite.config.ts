import { defineConfig, type Plugin } from 'vite'
import preact from '@preact/preset-vite'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))

/** mashlib (SolidOS) is loaded as its prebuilt UMD bundle from /mashlib/ (its lazy chunks load relative to it). */
/** Must match the first line of src/styles.css. */
const LAYER_ORDER = '@layer mashlib, mashlib-theme, theme, base, components, utilities;'

function copyMashlib(): Plugin {
  return {
    name: 'copy-mashlib',
    buildStart() {
      const src = resolve(root, 'node_modules/mashlib/dist')
      const dest = resolve(root, 'public/mashlib')
      if (!existsSync(dest)) mkdirSync(dest, { recursive: true })
      for (const f of ['mashlib.min.js', 'mash.css', '410.js', '841.js', '5fb2ef310e691f59285b.js', 'a9c30b64ceaae48b72f0.js']) {
        if (existsSync(resolve(src, f))) cpSync(resolve(src, f), resolve(dest, f))
      }
      // mashlib's lazy chunks (e.g. 841.js, the JSON-LD parser) resolve against the page root,
      // not /mashlib/: serve them there too.
      for (const f of ['410.js', '841.js', '5fb2ef310e691f59285b.js', 'a9c30b64ceaae48b72f0.js']) {
        if (existsSync(resolve(src, f))) cpSync(resolve(src, f), resolve(root, 'public', f))
      }
      // mash.css inside a cascade layer below the app chrome (see src/styles.css), without its
      // Google Fonts @import: the app makes no requests to font CDNs (system fonts are used).
      const css = readFileSync(resolve(src, 'mash.css'), 'utf8').replace(/@import\s+url\(https:\/\/fonts\.googleapis\.com[^)]*\);?/g, '')
      if (/^\s*@import/m.test(css.replace(/\/\*[\s\S]*?\*\//g, ''))) this.warn('mash.css has an @import that cannot be layered')
      writeFileSync(resolve(dest, 'mash-layered.css'), `${LAYER_ORDER}\n@layer mashlib {\n${css}\n}\n`)
    },
  }
}

/**
 * VITE_DK_OFF_FEATURES=notes,e2e: the entry of each named feature is replaced by an empty one, so its code is not in
 * the build ("e2e" is the test runner). Files that another feature imports itself stay.
 */
function leaveOut(names = process.env.VITE_DK_OFF_FEATURES ?? ''): Plugin {
  const entries = new Map(names.split(',').map((x) => x.trim()).filter(Boolean).map((id) =>
    [resolve(root, id === 'e2e' ? 'src/e2e/runner.ts' : `src/features/${id}/index.tsx`), id] as const))
  return {
    name: 'dk-leave-out',
    enforce: 'pre',
    buildStart() {
      for (const [file, id] of entries) if (!existsSync(file)) this.error(`VITE_DK_OFF_FEATURES names "${id}", which does not exist`)
    },
    load(file) {
      const id = entries.get(file.split('?')[0])
      return id === undefined ? null : `export default ${JSON.stringify({ id })}`
    },
  }
}

/** Dev only: the webview reports console errors and boot progress to this terminal. */
function devLog(): Plugin {
  return {
    name: 'dk-dev-log',
    apply: 'serve',
    configureServer(server) {
      server.ws.on('dk:log', (data: { level: string; msg: string }) => console.log(`[webview ${data.level}] ${data.msg}`))
    },
  }
}

export default defineConfig({
  plugins: [leaveOut(), copyMashlib(), tailwindcss(), preact(), devLog()],
  clearScreen: false,
  server: { port: 47390, strictPort: true, host: 'localhost', fs: { allow: [root, resolve(root, '../zeroth-pod'), resolve(root, '../annotate-widget/dist')] } },
  build: { target: 'safari16', sourcemap: false, chunkSizeWarningLimit: 2000 },
})
