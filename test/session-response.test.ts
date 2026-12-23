import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, get, type IncomingMessage } from 'node:http'
import { buffer } from 'node:stream/consumers'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { sendSessionJson } from '../server/http-encoding.ts'
import { snapshotUpdate } from '../server/session-snapshot.ts'
import type { SessionSnapshot } from '../shared/types.ts'

test('session history negotiates gzip without changing full or incremental snapshots', async (t) => {
  const snapshot: SessionSnapshot = {
    state: null,
    messages: [{ role: 'user', content: 'État du projet 📱\n'.repeat(2000) }],
    models: [],
    commands: [],
    promptTemplates: [],
    goal: null,
    stats: null,
    liveEvents: [],
  }
  const initial = await snapshotUpdate(snapshot, 'initial')
  const update = await snapshotUpdate(snapshot, initial.revision)
  const transcript = { messages: snapshot.messages, sessionPath: '/demo', meta: {}, updatedAt: 1 }
  const recent = Array.from({ length: 200 }, (_, index) => ({
    id: String(index),
    cwd: '/demo',
    name: `Saved session ${index}`,
    sessionPath: `/sessions/${index}.jsonl`,
    updatedAt: index,
  }))
  const cases = [
    { value: recent, accept: 'gzip', compressed: true },
    { value: snapshot, accept: 'gzip, deflate, br', compressed: true },
    { value: initial, accept: 'gzip', compressed: true },
    { value: transcript, accept: 'gzip', compressed: true },
    { value: snapshot, accept: 'identity', compressed: false },
    { value: snapshot, accept: 'br, gzip;q=0', compressed: false },
    { value: update, accept: 'gzip', compressed: false },
  ]
  const server = createServer((request, response) => {
    const index = Number(request.url?.slice(1))
    void sendSessionJson(response, cases[index].value).catch((error) => response.destroy(error))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = `http://127.0.0.1:${address.port}`
  for (const [index, { value, accept, compressed }] of cases.entries()) {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(`${origin}/${index}`, { headers: { 'Accept-Encoding': accept } }, resolve).on(
        'error',
        reject,
      )
    })
    assert.equal(response.statusCode, 200)
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.equal(response.headers.vary, 'Accept-Encoding')
    assert.equal(response.headers['content-encoding'], compressed ? 'gzip' : undefined)
    const body = await buffer(response)
    if (compressed) assert.ok(body.length < Buffer.byteLength(JSON.stringify(value)))
    assert.equal((compressed ? gunzipSync(body) : body).toString(), JSON.stringify(value))
  }
})
