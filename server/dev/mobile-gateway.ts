import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { createSecureServer } from 'node:http2'
import type { Server } from 'node:https'
import { isIPv4 } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Plugin } from 'vite'
import { mobileAssets } from './mobile-assets.ts'
import { type MobileDevSetup, printMobileUrl } from './mobile-setup.ts'

/** Authenticate both static resources and API requests, including SSE. */
export function mobileAccess(
  setup: MobileDevSetup,
  port: number,
  request: IncomingMessage,
): { status: 200 | 401 } | { status: 403; reason: string } {
  const remote = request.socket.remoteAddress
  const host = `${setup.address}:${port}`
  const { authorization, origin } = request.headers
  const mask = setup.netmask.split('.').map(Number)
  const local = setup.address.split('.').map(Number)
  if (
    !remote || !isIPv4(remote) || !isIPv4(setup.netmask) || setup.netmask === '0.0.0.0'
    || !remote.split('.').every((octet, index) =>
      ((Number(octet) ^ local[index]) & mask[index]) === 0
    )
  ) return { status: 403, reason: 'Connect to the same Wi-Fi subnet as the computer.' }
  // HTTP/2 carries the requested host in `:authority`; HTTP/1.1 clients cannot send that name.
  if ((request.headers[':authority'] ?? request.headers.host) !== host) {
    return { status: 403, reason: 'Open the current mobile URL printed by Livecraft.' }
  }
  if (
    (origin !== undefined || request.headers.upgrade
      || !['GET', 'HEAD'].includes(request.method ?? ''))
    && origin !== `https://${host}`
  )
    return {
      status: 403,
      reason: 'Unexpected request origin. Open the mobile URL directly in Chrome.',
    }

  // A launch from Android can be an external navigation. Allow only the authenticated start
  // document, never a frame, subresource, API request, upgrade or cross-origin form submission.
  const startDocument = request.method === 'GET' && request.url === '/' && !request.headers.upgrade
    && request.headers['sec-fetch-mode'] === 'navigate'
    && request.headers['sec-fetch-dest'] === 'document'
  if (request.headers['sec-fetch-site'] === 'cross-site' && !startDocument) {
    return {
      status: 403,
      reason: 'External request blocked. Open the mobile URL directly in Chrome.',
    }
  }

  const expected = Buffer.from(
    `Basic ${Buffer.from(`livecraft:${setup.password}`).toString('base64')}`,
  )
  const supplied = Buffer.from(authorization ?? '')
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return { status: 401 }
  }
  delete request.headers.authorization
  return { status: 200 }
}

/**
 * Share only Vite's API proxy. HMR and dev modules stay on loopback.
 *
 * Browsers open at most six HTTP/1.1 connections per origin, and the event stream holds one.
 * HTTP/2 multiplexes requests so slow commands cannot block actions in other sessions.
 */
export function mobileGateway(setup: MobileDevSetup): Plugin {
  // Node's HTTP/2 compatibility API emits requests usable by the HTTP/1.1 handlers below.
  const gateway = createSecureServer({
    cert: setup.cert,
    key: setup.key,
    allowHTTP1: true,
    // Match Vite: the 10 MB default can reject streams while large snapshots are buffered.
    maxSessionMemory: 1000,
  }) as unknown as Server
  const sockets = new Set<Duplex>()
  gateway.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return {
    name: 'livecraft-mobile',
    configureServer(server) {
      const { httpServer } = server
      if (!httpServer) return
      httpServer.once('listening', () => {
        const address = httpServer.address()
        if (!address || typeof address === 'string') return
        const { port } = address
        const serve = mobileAssets(server)
        gateway.on('request', (req, res) => {
          const access = mobileAccess(setup, port, req)
          if (access.status === 200) {
            if (req.url?.startsWith('/api/')) return httpServer.emit('request', req, res)
            return void serve(req, res)
          }
          res.setHeader('Cache-Control', 'no-store')
          if (access.status === 403) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
            return res.end(`Livecraft 403 — ${access.reason}`)
          }
          res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Livecraft"' }).end()
        })
        gateway.on('error', (error) => console.warn(`Mobile HTTPS unavailable: ${error.message}`))
        gateway.listen(port, setup.address, () => printMobileUrl(setup, port))
      })
    },
    closeBundle() {
      gateway.close()
      for (const socket of sockets) socket.destroy()
    },
  }
}
