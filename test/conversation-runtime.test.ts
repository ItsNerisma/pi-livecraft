import assert from 'node:assert/strict'
import test from 'node:test'
import { advanceEventSequence } from '../src/features/conversation/event-sequence.ts'
import { createConversationStream } from '../src/features/conversation/conversation-stream.ts'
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

test('publishes the latest text and tool output together without losing pending deltas', () => {
  const { timer, delays, runAll } = fakeTimers()
  const stream = createConversationStream(timer)
  const initial = stream.getSnapshot()
  let frames = 0
  const unsubscribe = stream.subscribe(() => frames++)
  const live = { id: 'm', message: { content: 'first' }, streaming: true }
  stream.setMessages([live])
  stream.schedule()
  stream.updateTools(() => [{ id: 'tool', name: 'read', args: {}, status: 'running' }])
  stream.schedule()
  stream.setMessages([{ ...stream.messages[0], message: { content: 'first second' } }])
  stream.schedule()
  assert.equal(stream.getSnapshot(), initial)
  assert.deepEqual(delays(), [16])
  runAll()
  assert.equal(frames, 1)
  assert.equal(stream.getSnapshot().liveMessages[0].message.content, 'first second')
  const tools = stream.getAnalysisTools()
  assert.equal(tools[0].id, 'tool')

  stream.setMessages([{ ...live, streaming: false }])
  stream.schedule()
  stream.flush()
  assert.equal(stream.getAnalysisTools(), tools)
  assert.equal(stream.getSnapshot().liveMessages[0].streaming, false)
  assert.deepEqual(delays(), [])
  stream.flush()
  assert.equal(frames, 2)
  unsubscribe()
  stream.reset()
  assert.equal(frames, 2)
})

test('partial tool output refreshes the thread but not session analysis', () => {
  const { timer } = fakeTimers()
  const stream = createConversationStream(timer)
  const tool = { id: 'tool', name: 'bash', args: {}, status: 'running' as const }
  stream.updateTools(() => [tool])
  stream.flush()
  const before = stream.getAnalysisTools()
  const partialResult = { toolCallId: 'tool', toolName: 'bash', isError: false, content: 'log' }
  stream.updateTools(() => [{ ...tool, partialResult }])
  stream.flush()
  assert.equal(stream.getSnapshot().toolExecutions[0].partialResult, partialResult)
  assert.equal(stream.getAnalysisTools(), before)
  stream.updateTools(() => [{ ...tool, result: partialResult }])
  stream.flush()
  assert.equal(stream.getAnalysisTools()[0].result, partialResult)
})

test('session reset cancels any unpublished data and unmount stops the timer', () => {
  const { timer, delays, runAll } = fakeTimers()
  const stream = createConversationStream(timer)
  const live = { id: 'm', message: { content: 'old' }, streaming: true }
  stream.setMessages([live])
  stream.updateTools(() => [{ id: 't', name: 'read', args: {}, status: 'running' }])
  stream.schedule()
  stream.reset()
  runAll()
  assert.deepEqual(stream.getSnapshot(), { liveMessages: [], toolExecutions: [] })
  assert.deepEqual(stream.messages, [])
  stream.setMessages([live])
  stream.schedule()
  stream.cancel()
  assert.deepEqual(delays(), [])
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
