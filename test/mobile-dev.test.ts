import assert from 'node:assert/strict'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import type { NetworkInterfaceInfo } from 'node:os'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { mobileAccess, optimizeMobileModules } from '../server/dev/mobile-gateway.ts'
import { selectLanAddress } from '../server/dev/mobile-setup.ts'

const address = '192.168.10.8'
const port = 5173
const host = `${address}:${port}`
const origin = `https://${host}`
const setup = {
  address,
  netmask: '255.255.255.0',
  cert: Buffer.alloc(0),
  key: Buffer.alloc(0),
  password: 'test-password-only',
  passwordPath: '',
}

function request(method = 'GET', remoteAddress = '192.168.10.12') {
  const socket = new Socket()
  Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress })
  const req = new IncomingMessage(socket)
  req.method = method
  req.headers.host = host
  req.headers.authorization = `Basic ${
    Buffer.from(`livecraft:${setup.password}`).toString('base64')
  }`
  return req
}

test('mobile development only selects one assigned private IPv4 address', () => {
  const nic = (ip: string): NetworkInterfaceInfo => ({
    family: 'IPv4',
    address: ip,
    netmask: setup.netmask,
    internal: false,
    cidr: `${ip}/24`,
    mac: '',
  })
  const interfaces = {
    wifi: [nic(address)],
    ethernet: [nic('10.0.0.4')],
    wan: [nic('203.0.113.1')],
  }
  assert.equal(selectLanAddress(undefined, interfaces), undefined)
  assert.equal(selectLanAddress('0.0.0.0', interfaces), undefined)
  assert.equal(selectLanAddress('203.0.113.1', interfaces), undefined)
  assert.equal(selectLanAddress('192.168.10.9', interfaces), undefined)
  assert.equal(selectLanAddress(address, interfaces)?.address, address)
  assert.equal(
    selectLanAddress(undefined, { ...interfaces, ethernet: [], docker0: [nic('172.17.0.1')] })
      ?.address,
    address,
  )
})

test('the LAN gateway challenges unauthenticated traffic and strips accepted credentials', () => {
  for (const path of ['/', '/@vite/client', '/api/events']) {
    const req = request()
    req.url = path
    assert.equal(mobileAccess(setup, port, req), 200)
    assert.equal(req.headers.authorization, undefined)
    assert.equal(mobileAccess(setup, port, req), 401)
    req.headers.authorization = 'Basic incorrect'
    assert.equal(mobileAccess(setup, port, req), 401)
  }
})

test('requests must stay on the selected subnet, host and origin', () => {
  assert.equal(mobileAccess(setup, port, request('GET', '192.168.11.12')), 403)
  const req = request()
  req.headers.host = 'localhost:5173'
  assert.equal(mobileAccess(setup, port, req), 403)
  req.headers.host = host
  req.headers.origin = 'null'
  assert.equal(mobileAccess(setup, port, req), 403)
  delete req.headers.origin
  req.headers['sec-fetch-site'] = 'cross-site'
  assert.equal(mobileAccess(setup, port, req), 403)
})

test('LAN modules omit the final inline source map and negotiate gzip', (t) => {
  const source = `export const message = '${'é'.repeat(1200)}'`
  const body = `${source}\n//# sourceMappingURL=data:application/json;base64,e30=`
  for (const gzip of [true, false]) {
    const req = request()
    req.url = '/src/main.tsx'
    req.headers['accept-encoding'] = gzip ? 'br, gzip, deflate' : 'gzip;q=0'
    const res = new ServerResponse(req)
    res.setHeader('Content-Type', 'text/javascript')
    res.setHeader('Content-Length', Buffer.byteLength(body))
    res.setHeader('Vary', 'Origin')
    const end = t.mock.method(res, 'end', () => res)
    optimizeMobileModules(req, res)
    res.end(body)
    const [sent] = end.mock.calls[0].arguments
    assert.equal(gzip ? gunzipSync(sent).toString() : sent, source)
    assert.equal(res.getHeader('Content-Encoding'), gzip ? 'gzip' : undefined)
    assert.deepEqual(res.getHeader('Vary'), ['Origin', 'Accept-Encoding'])
    assert.equal(res.hasHeader('Content-Length'), false)
  }
})

test('mobile module optimization leaves API responses and live event streams untouched', () => {
  for (const url of ['/api/events', '/api/sessions/demo/snapshot']) {
    const req = request()
    req.url = url
    const res = new ServerResponse(req)
    const end = res.end
    optimizeMobileModules(req, res)
    assert.equal(res.end, end)
  }
})

test('mutations and HMR require both credentials and the exact HTTPS origin', () => {
  const upgrade = request()
  upgrade.headers.upgrade = 'websocket'
  for (const req of [request('POST'), request('PUT'), upgrade]) {
    assert.equal(mobileAccess(setup, port, req), 403)
    req.headers.origin = `http://${host}`
    assert.equal(mobileAccess(setup, port, req), 403)
    req.headers.origin = origin
    assert.equal(mobileAccess(setup, port, req), 200)
    assert.equal(mobileAccess(setup, port, req), 401)
  }
})
