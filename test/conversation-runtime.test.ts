import assert from 'node:assert/strict'
import test from 'node:test'
import { advanceEventSequence } from '../src/features/conversation/event-sequence.ts'
import {
  createLiveFlushScheduler,
  liveMessageFlushIntervalMs,
} from '../src/features/conversation/live-flush-scheduler.ts'
import { streamingMarkdownIntervalMs } from '../src/features/conversation/streaming-markdown.ts'

test('accepts live events once while leaving unsequenced events untouched', () => {
  assert.equal(advanceEventSequence(4, 5), 5)
  assert.equal(advanceEventSequence(5, 5), null)
  assert.equal(advanceEventSequence(5, 3), null)
  assert.equal(advanceEventSequence(5), 5)
})

test('coalesces streamed flushes into one trailing timer per interval', () => {
  assert.equal(liveMessageFlushIntervalMs, 16)
  const { timer, delays, runAll } = fakeTimers()
  const scheduler = createLiveFlushScheduler(timer)
  let flushes = 0
  const flush = () => flushes += 1

  scheduler.schedule(flush)
  scheduler.schedule(flush)
  scheduler.schedule(flush)

  assert.equal(flushes, 0)
  assert.deepEqual(delays(), [liveMessageFlushIntervalMs])
  runAll()
  assert.equal(flushes, 1)

  scheduler.schedule(flush)
  assert.deepEqual(delays(), [liveMessageFlushIntervalMs])
  runAll()
  assert.equal(flushes, 2)
})

test('supports the 33 ms Markdown cadence independently of the 16 ms live updates', () => {
  const { timer, delays, runAll } = fakeTimers()
  const scheduler = createLiveFlushScheduler(timer, streamingMarkdownIntervalMs)
  let flushes = 0

  scheduler.schedule(() => flushes += 1)
  scheduler.schedule(() => flushes += 1)
  assert.deepEqual(delays(), [33])
  runAll()
  assert.equal(flushes, 1)
})

test('cancels a pending streamed flush and allows a later one', () => {
  const { timer, delays, runAll } = fakeTimers()
  const scheduler = createLiveFlushScheduler(timer)
  let flushes = 0
  const flush = () => flushes += 1

  scheduler.schedule(flush)
  scheduler.cancel()
  assert.deepEqual(delays(), [])
  runAll()
  assert.equal(flushes, 0)

  scheduler.schedule(flush)
  runAll()
  assert.equal(flushes, 1)
})

function fakeTimers() {
  let nextHandle = 0
  const pending = new Map<number, { callback: () => void; delayMs: number }>()
  const timer = {
    setTimeout(callback: () => void, delayMs: number): number {
      const handle = nextHandle++
      pending.set(handle, { callback, delayMs })
      return handle
    },
    clearTimeout(handle: number): void {
      pending.delete(handle)
    },
  }
  return {
    timer,
    delays: () => [...pending.values()].map(({ delayMs }) => delayMs),
    runAll: () => {
      const callbacks = [...pending.values()].map(({ callback }) => callback)
      pending.clear()
      callbacks.forEach((callback) => callback())
    },
  }
}
