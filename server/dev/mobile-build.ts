import react from '@vitejs/plugin-react'
import { readFile } from 'node:fs/promises'
import { parentPort } from 'node:worker_threads'
import { build } from 'vite'

// Run outside the dev server: Vite and React both read NODE_ENV when selecting the JSX runtime.
const result = await build({
  configFile: false,
  plugins: [react(), {
    name: 'livecraft-mobile-install',
    transformIndexHtml: () => [{
      tag: 'link',
      attrs: { rel: 'manifest', href: '/manifest.webmanifest', crossorigin: 'use-credentials' },
    }],
  }],
  logLevel: 'error',
  build: { write: false },
})
if (!('output' in result)) throw new Error('Expected one mobile build')

const files = new Map<string, Uint8Array>()
for (const file of result.output) {
  files.set(`/${file.fileName}`, Buffer.from(file.type === 'chunk' ? file.code : file.source))
}
files.set('/favicon.svg', await readFile('public/favicon.svg'))
for (const name of ['manifest.webmanifest', 'icon-192.png', 'icon-512.png']) {
  files.set(`/${name}`, await readFile(new URL(`./mobile/${name}`, import.meta.url)))
}

// Changing a hashed asset changes the worker script, triggering the browser's update lifecycle.
const html = Buffer.from(files.get('/index.html')!).toString()
const assets = [...files.keys()].filter(name => name.startsWith('/assets/')).sort()
const entry = assets.filter(name => html.includes(`"${name}"`))
const worker = await readFile(new URL('./mobile/sw.js', import.meta.url), 'utf8')
files.set(
  '/sw.js',
  Buffer.from(
    `self.livecraftAssets = ${JSON.stringify(assets)};\nself.livecraftEntry = ${
      JSON.stringify(entry)
    };\n${worker}`,
  ),
)
parentPort!.postMessage(files)
