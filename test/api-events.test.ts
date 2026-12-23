import assert from 'node:assert/strict'
import test from 'node:test'
import { parseManagerEvent, subscribeManagerEvents } from '../src/api.ts'

test('parses a valid manager event', () => {
  const event = parseManagerEvent(JSON.stringify({
    kind: 'event',
    event: 'pi',
    sessionId: 'session-1',
    data: { type: 'agent_start' },
    sequence: 3,
  }))

  assert.deepEqual(event, {
    kind: 'event',
    event: 'pi',
    sessionId: 'session-1',
    data: { type: 'agent_start' },
    sequence: 3,
  })
  assert.deepEqual(
    parseManagerEvent(JSON.stringify({
      kind: 'event',
      event: 'session_reassigned',
      sessionId: 'session-1',
      data: { newSessionId: 'session-2' },
    })),
    {
      kind: 'event',
      event: 'session_reassigned',
      sessionId: 'session-1',
      data: { newSessionId: 'session-2' },
    },
  )
})

test('mobile resume replaces stale streams and retries only terminal SSE failures', t => {
  const streams: Stream[] = []
  class Stream {
    static CLOSED = 2
    readyState = 1
    onmessage?: (message: { data: string }) => void
    onerror?: () => void
    constructor() {
      streams.push(this)
    }
    close() {
      this.readyState = Stream.CLOSED
    }
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource')
  Object.assign(globalThis, { EventSource: Stream })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'EventSource', original)
    else Reflect.deleteProperty(globalThis, 'EventSource')
  })
  const events: string[] = []
  const subscription = subscribeManagerEvents(
    event => events.push(event.event),
    reason => events.push(reason),
  )
  const connected = {
    data: JSON.stringify({ kind: 'event', event: 'manager_connected', sessionId: '' }),
  }
  subscription.resume()
  assert.equal(streams[0].readyState, Stream.CLOSED)
  streams[0].onmessage!(connected)
  streams[1].onmessage!(connected)
  assert.deepEqual(events, ['resume', 'manager_connected'])
  streams[1].readyState = 0
  streams[1].onerror!()
  streams[1].onerror!()
  t.mock.timers.tick(5000)
  assert.equal(streams.length, 2)
  assert.deepEqual(events, ['resume', 'manager_connected', 'error'])
  streams[1].readyState = Stream.CLOSED
  streams[1].onerror!()
  t.mock.timers.tick(3000)
  assert.equal(streams.length, 3)
  subscription.resume()
  assert.equal(streams[2].readyState, Stream.CLOSED)
  streams[3].readyState = Stream.CLOSED
  streams[3].onerror!()
  subscription.close()
  subscription.resume()
  t.mock.timers.tick(5000)
  assert.equal(streams.length, 4)
})

test('rejects malformed or unknown manager events', () => {
  assert.equal(parseManagerEvent('{'), null)
  assert.equal(
    parseManagerEvent(JSON.stringify({ kind: 'response', event: 'pi', sessionId: 'session-1' })),
    null,
  )
  assert.equal(
    parseManagerEvent(JSON.stringify({ kind: 'event', event: 'unknown', sessionId: 'session-1' })),
    null,
  )
  assert.equal(
    parseManagerEvent(JSON
      .stringify({ kind: 'event', event: 'pi', sessionId: 'session-1', sequence: -1 })),
    null,
  )
})
