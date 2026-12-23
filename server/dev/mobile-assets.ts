import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, relative } from 'node:path'
import { Worker } from 'node:worker_threads'
import { gzipSync } from 'node:zlib'
import { normalizePath, type ViteDevServer } from 'vite'
import { acceptsGzip } from '../http-encoding.ts'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}

type Files = Map<string, Uint8Array>

function buildMobile(): Promise<Files> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./mobile-build.ts', import.meta.url), {
      env: { ...process.env, NODE_ENV: 'production' },
    })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', code => reject(new Error(`Mobile build exited without output (${code})`)))
  })
}

/** Publish complete builds only. An edit never interrupts a running page or an API request. */
export function mobileAssets({ watcher, config }: ViteDevServer) {
  let current: Files | undefined
  let previous: Files | undefined
  let building: Promise<void> | undefined
  let dirty = true
  const compressed = new WeakMap<Uint8Array, Uint8Array>()

  watcher.on('all', (_, path) => {
    const name = normalizePath(relative(config.root, path))
    if (/^(src\/|shared\/|public\/|server\/dev\/mobile\/|index\.html$)/.test(name)) dirty = true
  })

  function refresh() {
    if (building || !dirty) return building
    dirty = false
    building = buildMobile()
      .then(files => {
        previous = current
        current = files
      })
      .catch(error => {
        config.logger.error(`Mobile build failed: ${error}`)
      })
      .finally(() => {
        building = undefined
      })
    return building
  }

  // Warm up on startup, then coalesce edits until the phone checks for a new build.
  void refresh()
  return async (req: IncomingMessage, res: ServerResponse) => {
    const path = req.url?.split('?')[0]
    const name = path === '/' ? '/index.html' : path ?? ''
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end()
    if (!current || name === '/index.html' || name === '/sw.js') await refresh()
    if (!current) return res.writeHead(503).end('Mobile build unavailable. Check the Vite log.')
    const hashed = name.startsWith('/assets/')
    const file = current.get(name) ?? (hashed && previous?.get(name))
    const type = types[extname(name)]
    if (!file || !type) return res.writeHead(404).end()
    res.setHeader('Content-Type', type)
    res.setHeader('Cache-Control', hashed ? 'private, max-age=31536000, immutable' : 'no-cache')
    res.setHeader('Vary', 'Accept-Encoding')
    let body = file
    if (file.length >= 1024 && type.startsWith('text/') && acceptsGzip(req)) {
      body = compressed.get(file) ?? gzipSync(file)
      compressed.set(file, body)
      res.setHeader('Content-Encoding', 'gzip')
    }
    res.setHeader('Content-Length', body.length)
    res.end(req.method === 'HEAD' ? undefined : body)
  }
}
