import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, get, type IncomingMessage, type ServerResponse } from 'node:http'
import test from 'node:test'
import { broadcast, maxEventBacklogBytes, subscribeEventClient } from '../server/event-clients.ts'

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('evicts stalled SSE peers, keeps healthy peers, and removes closed clients', async (t) => {
  const clients = new Set<ServerResponse>()
  const serverResponses = new Map<string, ServerResponse>()
  const clientResponses: IncomingMessage[] = []
  const server = createServer((request, response) => {
    const name = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('client') ?? ''
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    response.flushHeaders()
    serverResponses.set(name, response)
    subscribeEventClient(request, response, clients)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    for (const response of clientResponses) response.destroy()
    for (const response of serverResponses.values()) response.destroy()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = `http://127.0.0.1:${address.port}`

  const openClient = async (name: string) => {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(`${origin}/?client=${name}`, resolve).on('error', reject)
    })
    clientResponses.push(response)
    const serverResponse = serverResponses.get(name)
    assert.ok(serverResponse)
    return { response, serverResponse }
  }

  const stalled = await openClient('stalled')
  const healthy = await openClient('healthy')
  assert.equal(clients.size, 2)

  let healthyBytes = 0
  healthy.response.on('data', (chunk: Buffer) => {
    healthyBytes += chunk.length
  })
  stalled.response.socket?.pause()

  const payload = 'x'.repeat(1_000_000)
  const event = { kind: 'event', event: 'pi', sessionId: '', data: { type: 'delta', payload } }
  const frameBytes = Buffer.byteLength(`data: ${JSON.stringify(event)}\n\n`)
  let maxBacklog = 0
  let framesSent = 0
  while (clients.has(stalled.serverResponse) && framesSent < 64) {
    broadcast(event, clients)
    framesSent += 1
    maxBacklog = Math.max(maxBacklog, stalled.serverResponse.writableLength)
    await waitFor(
      () => healthy.serverResponse.writableLength === 0,
      'healthy SSE client should drain each frame',
    )
  }

  assert.equal(clients.has(stalled.serverResponse), false)
  assert.equal(stalled.serverResponse.destroyed, true)
  assert.equal(framesSent < 64, true, 'stalled client should be evicted before the write cap')
  assert.ok(maxBacklog > maxEventBacklogBytes)
  assert.ok(maxBacklog <= maxEventBacklogBytes + frameBytes)

  const finalEvent = { kind: 'event', event: 'manager_connected', sessionId: '' }
  const finalFrameBytes = Buffer.byteLength(`data: ${JSON.stringify(finalEvent)}\n\n`)
  broadcast(finalEvent, clients)
  const expectedHealthyBytes = framesSent * frameBytes + finalFrameBytes
  await waitFor(
    () => healthyBytes === expectedHealthyBytes,
    'healthy SSE client should receive every frame',
  )
  assert.equal(clients.has(healthy.serverResponse), true)

  const closing = await openClient('closing')
  assert.equal(clients.has(closing.serverResponse), true)
  closing.response.destroy()
  await waitFor(
    () => !clients.has(closing.serverResponse),
    'closed SSE client should be removed from the broadcast set',
  )
  assert.deepEqual([...clients], [healthy.serverResponse])

  healthy.response.destroy()
  await waitFor(() => clients.size === 0, 'closing the last SSE client should empty the set')
})
