import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { createServer } from 'node:https'
import { isIPv4 } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Plugin } from 'vite'
import { type MobileDevSetup, printMobileUrl } from './mobile-setup.ts'

/** Apply the same boundary to HTTP (including SSE) and the HMR WebSocket handshake. */
export function mobileAccess(
  setup: MobileDevSetup,
  port: number,
  request: IncomingMessage,
): 200 | 401 | 403 {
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
    || request.headers.host !== host || request.headers['sec-fetch-site'] === 'cross-site'
    || (origin !== undefined || request.headers.upgrade
        || !['GET', 'HEAD'].includes(request.method ?? ''))
      && origin !== `https://${host}`
  ) return 403

  const expected = Buffer.from(
    `Basic ${Buffer.from(`livecraft:${setup.password}`).toString('base64')}`,
  )
  const supplied = Buffer.from(authorization ?? '')
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return 401
  delete request.headers.authorization
  return 200
}

/** Share Vite's handlers, not its listener. Local development never needs LAN credentials. */
export function mobileGateway(setup: MobileDevSetup): Plugin {
  const gateway = createServer({ cert: setup.cert, key: setup.key })
  const sockets = new Set<Duplex>()
  gateway.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  return {
    name: 'livecraft-mobile',
    configureServer({ httpServer }) {
      if (!httpServer) return
      httpServer.once('listening', () => {
        const address = httpServer.address()
        if (!address || typeof address === 'string') return
        const { port } = address
        gateway.on('request', (req, res) => {
          const status = mobileAccess(setup, port, req)
          if (status === 200) return httpServer.emit('request', req, res)
          if (status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="Livecraft"')
          res.writeHead(status).end()
        })
        gateway.on('upgrade', (req, socket, head) => {
          if (
            mobileAccess(setup, port, req) !== 200 || !httpServer.emit('upgrade', req, socket, head)
          ) {
            socket.destroy()
          }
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
