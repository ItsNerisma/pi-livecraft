import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createHttpServer, IncomingMessage, ServerResponse } from 'node:http'
import { connect, constants } from 'node:http2'
import { get as httpsGet } from 'node:https'
import { type AddressInfo, Socket } from 'node:net'
import { type NetworkInterfaceInfo, tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'
import { gunzipSync } from 'node:zlib'
import { createServer, type ViteDevServer } from 'vite'
import { apiProxy } from '../server/dev/api-proxy.ts'
import { mobileAssets } from '../server/dev/mobile-assets.ts'
import { mobileAccess, mobileGateway } from '../server/dev/mobile-gateway.ts'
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

function certificate(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'livecraft-gateway-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  execFileSync('openssl', [
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1'],
    ...['-keyout', keyPath, '-out', certPath],
  ], { stdio: 'ignore' })
  return { cert: readFileSync(certPath), key: readFileSync(keyPath) }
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
    assert.equal(mobileAccess(setup, port, req).status, 200)
    assert.equal(req.headers.authorization, undefined)
    assert.equal(mobileAccess(setup, port, req).status, 401)
    req.headers.authorization = 'Basic incorrect'
    assert.equal(mobileAccess(setup, port, req).status, 401)
  }
})

test('requests must stay on the selected subnet, host and origin', () => {
  assert.equal(mobileAccess(setup, port, request('GET', '192.168.11.12')).status, 403)
  const req = request()
  req.headers.host = 'localhost:5173'
  assert.equal(mobileAccess(setup, port, req).status, 403)
  req.headers.host = host
  req.headers.origin = 'null'
  assert.equal(mobileAccess(setup, port, req).status, 403)
  delete req.headers.origin
  req.headers['sec-fetch-site'] = 'cross-site'
  assert.equal(mobileAccess(setup, port, req).status, 403)
})

test('HTTP/2 requests are checked against their authority', () => {
  const req = request()
  delete req.headers.host
  req.headers[':authority'] = 'localhost:5173'
  assert.equal(mobileAccess(setup, port, req).status, 403)
  req.headers[':authority'] = host
  assert.equal(mobileAccess(setup, port, req).status, 200)
})

test('pending phone requests share one HTTP/2 connection without delaying other actions', {
  timeout: 20_000,
}, async t => {
  const { cert, key } = certificate(t)

  const probe = createHttpServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port: gatewayPort } = probe.address() as AddressInfo
  probe.close()
  await once(probe, 'close')

  // Stand in for Vite's listener: slow requests stay open, every other request answers at once.
  const httpServer = Object.assign(new EventEmitter(), { address: () => ({ port: gatewayPort }) })
  httpServer.on('request', (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== '/api/slow') res.end(`HTTP/${req.httpVersion}`)
  })
  const plugin = mobileGateway({
    ...setup,
    address: '127.0.0.1',
    netmask: '255.0.0.0',
    cert,
    key,
  })
  const listening = new Promise<void>(resolve => t.mock.method(console, 'log', () => resolve()))
  const configure = plugin.configureServer as (server: ViteDevServer) => void
  configure({
    httpServer,
    watcher: new EventEmitter(),
    config: { root: process.cwd(), logger: console },
  } as unknown as ViteDevServer)
  t.after(() => (plugin.closeBundle as () => void)())
  httpServer.emit('listening')
  await listening

  const url = `https://127.0.0.1:${gatewayPort}`
  const authorization = `Basic ${Buffer.from(`livecraft:${setup.password}`).toString('base64')}`
  const phone = connect(url, { rejectUnauthorized: false })
  t.after(() => phone.destroy())
  await once(phone, 'connect')
  assert.equal(phone.alpnProtocol, 'h2')
  for (let index = 0; index < 6; index++) {
    phone.request({ ':path': '/api/slow', authorization }).on('error', () => {})
  }
  const quick = phone.request({ ':path': '/api/quick', authorization }).setEncoding('utf8')
  assert.equal((await quick.toArray()).join(''), 'HTTP/2.0')
  const denied = phone.request({ ':path': '/api/quick' })
  const [headers] = await once(denied, 'response')
  assert.equal(headers[':status'], 401)

  const fallback = httpsGet(`${url}/api/quick`, {
    agent: false,
    headers: { authorization },
    rejectUnauthorized: false,
  })
  const [response] = await once(fallback, 'response') as [IncomingMessage]
  assert.equal((await response.setEncoding('utf8').toArray()).join(''), 'HTTP/1.1')
})

test('closing an HTTP/2 event stream releases its backend connection', {
  timeout: 20_000,
}, async t => {
  const backend = createHttpServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {}\n\n')
  })
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  t.after(() => {
    backend.closeAllConnections()
    backend.close()
  })
  const { port: backendPort } = backend.address() as AddressInfo
  const vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    optimizeDeps: { noDiscovery: true },
    server: {
      host: '127.0.0.1',
      port: 0,
      hmr: false,
      watch: null,
      https: certificate(t),
      proxy: { '/api': apiProxy(`http://127.0.0.1:${backendPort}`) },
    },
  })
  t.after(() => vite.close())
  await vite.listen()
  const { port: vitePort } = vite.httpServer!.address() as AddressInfo

  const browser = connect(`https://127.0.0.1:${vitePort}`, { rejectUnauthorized: false })
  t.after(() => browser.destroy())
  const opened = once(backend, 'request')
  const stream = browser.request({ ':path': '/api/events' })
  stream.on('error', () => {})
  const [[, backendResponse]] = await Promise.all([opened, once(stream, 'data')])
  // Cancel only the stream: the browser keeps its shared connection for other requests.
  const released = once(backendResponse, 'close')
  stream.close(constants.NGHTTP2_CANCEL)
  await released
  assert.equal(browser.closed, false)
})

test('external Android launches can open only the authenticated top-level start document', () => {
  function launch(url = '/') {
    const req = request()
    req.url = url
    req.headers['sec-fetch-site'] = 'cross-site'
    req.headers['sec-fetch-mode'] = 'navigate'
    req.headers['sec-fetch-dest'] = 'document'
    return req
  }
  const start = launch()
  assert.equal(mobileAccess(setup, port, start).status, 200)
  assert.equal(start.headers.authorization, undefined)
  assert.equal(mobileAccess(setup, port, start).status, 401)
  for (const path of ['/api/events', '/api/sessions', '/sw.js', '/?action=send']) {
    assert.equal(mobileAccess(setup, port, launch(path)).status, 403)
  }
  const frame = launch()
  frame.headers['sec-fetch-dest'] = 'iframe'
  const fetch = launch()
  fetch.headers['sec-fetch-mode'] = 'cors'
  const foreign = launch()
  foreign.headers.origin = 'https://other.invalid'
  const mutation = launch()
  mutation.method = 'POST'
  mutation.headers.origin = origin
  for (const req of [frame, fetch, foreign, mutation]) {
    const denied = mobileAccess(setup, port, req)
    assert.equal(denied.status, 403)
    assert.ok(denied.reason && !denied.reason.includes(setup.password))
  }
})

test('the mobile build serves compressed production assets, never Vite modules or API data', async t => {
  const server = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => server.close())
  const serve = mobileAssets(server)
  async function get(url: string, encoding = 'gzip;q=0') {
    const req = request()
    req.url = url
    req.headers['accept-encoding'] = encoding
    const res = new ServerResponse(req)
    const end = t.mock.method(res, 'end', () => res)
    await serve(req, res)
    const [body] = end.mock.calls[0].arguments
    return { res, body: Buffer.from(body ?? '') }
  }
  const page = await get('/')
  assert.equal(page.res.statusCode, 200)
  const html = page.body.toString()
  assert.doesNotMatch(html, /@vite|@react-refresh|jsx-dev-runtime|\/src\//)
  const entry = html.match(/src="(\/assets\/[^" ]+\.js)"/)?.[1]
  assert.ok(entry)
  const script = await get(entry, 'gzip')
  assert.equal(script.res.getHeader('Content-Encoding'), 'gzip')
  assert.match(String(script.res.getHeader('Cache-Control')), /private.*immutable/)
  assert.deepEqual(gunzipSync(script.body), (await get(entry)).body)
  assert.match(html, /rel="manifest"[^>]+crossorigin="use-credentials"/)
  const manifest = JSON.parse((await get('/manifest.webmanifest')).body.toString())
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/')
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((item: { sizes: string }) => item.sizes === `${size}x${size}`)
    const { body } = await get(icon.src)
    assert.equal(body.readUInt32BE(16), size)
    assert.equal(body.readUInt32BE(20), size)
  }
  const handlers = new Map<string, (event: unknown) => void>()
  const worker = {
    location: { origin },
    addEventListener: (name: string, handler: (event: unknown) => void) =>
      handlers.set(name, handler),
    livecraftEntry: [] as string[],
  }
  runInNewContext((await get('/sw.js')).body.toString(), { self: worker, URL })
  assert.ok(worker.livecraftEntry.includes(entry))
  assert.ok(worker.livecraftEntry.every(path => path.startsWith('/assets/')))
  for (const url of ['/', '/api/events', '/api/sessions', `${entry}?private`, '/assets/other.js']) {
    handlers.get('fetch')!({
      request: { url: origin + url, method: 'GET' },
      respondWith: assert.fail,
    })
  }
  for (const path of ['/@vite/client', '/src/main.tsx', '/api/events', '/assets/../index.html']) {
    assert.equal((await get(path)).res.statusCode, 404)
  }
})

test('mutations and upgrade attempts require credentials and the exact HTTPS origin', () => {
  const upgrade = request()
  upgrade.headers.upgrade = 'websocket'
  for (const req of [request('POST'), request('PUT'), upgrade]) {
    assert.equal(mobileAccess(setup, port, req).status, 403)
    req.headers.origin = `http://${host}`
    assert.equal(mobileAccess(setup, port, req).status, 403)
    req.headers.origin = origin
    assert.equal(mobileAccess(setup, port, req).status, 200)
    assert.equal(mobileAccess(setup, port, req).status, 401)
  }
})
