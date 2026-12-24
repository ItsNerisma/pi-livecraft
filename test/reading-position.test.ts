import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createReadingPositionStore,
  matchesReadingAnchor,
  MAX_READING_POSITION_SESSIONS,
  readingAnchorForMessage,
  readingRestoreStart,
  visibleHistoryAnchor,
} from '../src/features/conversation/reading-position.ts'

test('selects the first visible history entry with its viewport offset', () => {
  const elements = [
    { index: 3, top: -50, bottom: 100 },
    { index: 4, top: 60, bottom: 260 },
    { index: 5, top: 300, bottom: 420 },
  ]
  assert.deepEqual(visibleHistoryAnchor(elements, 100, 500), {
    index: 4,
    offset: -40,
  })
  assert.deepEqual(
    visibleHistoryAnchor([{ index: 7, top: 130, bottom: 220 }], 100, 500),
    { index: 7, offset: 30 },
  )
})

test('skips hidden or degenerate entries and reports no anchor without a visible message', () => {
  const elements = [
    { index: -1, top: 0, bottom: 200 },
    { index: 1, top: Number.NaN, bottom: 200 },
    { index: 2, top: 120, bottom: 120 },
    { index: 3, top: 140, bottom: 180 },
  ]
  assert.deepEqual(visibleHistoryAnchor(elements, 100, 500), {
    index: 3,
    offset: 40,
  })
  assert.equal(visibleHistoryAnchor([], 100, 500), undefined)
  assert.equal(visibleHistoryAnchor(elements, 500, 100), undefined)
  assert.equal(
    visibleHistoryAnchor([{ index: 0, top: 40, bottom: 80 }], 100, 500),
    undefined,
  )
})

test('builds an anchor from metadata without retaining message content', () => {
  const messages = [
    { role: 'user', timestamp: 100, content: 'hello' },
    { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    { role: 'toolResult', timestamp: 'invalid' },
  ]
  assert.deepEqual(readingAnchorForMessage(messages, 0, -24), {
    index: 0,
    role: 'user',
    timestamp: 100,
    offset: -24,
  })
  assert.deepEqual(readingAnchorForMessage(messages, 1, Number.NaN), {
    index: 1,
    role: 'assistant',
    timestamp: null,
    offset: 0,
  })
  assert.deepEqual(readingAnchorForMessage(messages, 2, 8), {
    index: 2,
    role: 'toolResult',
    timestamp: null,
    offset: 8,
  })
  assert.equal(readingAnchorForMessage(messages, -1, 0), undefined)
  assert.equal(readingAnchorForMessage(messages, 3, 0), undefined)
  assert.equal(readingAnchorForMessage([{ role: 42 }], 0, 0), undefined)
})

test('invalidates an anchor when the branch index or identity changes', () => {
  const messages = [
    { role: 'user', timestamp: 100 },
    { role: 'assistant', timestamp: 101 },
    { role: 'user', timestamp: 102 },
  ]
  const anchor = readingAnchorForMessage(messages, 1, -12)
  assert.equal(matchesReadingAnchor(anchor, messages), true)
  assert.equal(matchesReadingAnchor(anchor, messages.slice(0, 1)), false)
  assert.equal(
    matchesReadingAnchor(anchor, [messages[0], { role: 'assistant', timestamp: 999 }]),
    false,
  )
  assert.equal(
    matchesReadingAnchor(anchor, [messages[0], { role: 'user', timestamp: 101 }]),
    false,
  )
  assert.equal(
    matchesReadingAnchor(anchor, [messages[0], { role: 'assistant' }]),
    false,
  )
  assert.equal(matchesReadingAnchor(undefined, messages), false)
  assert.equal(
    matchesReadingAnchor(
      { index: 1, role: 'assistant', timestamp: 101, offset: Number.NaN },
      messages,
    ),
    false,
  )
})

test('starts mounting one entry before the anchor when it touches the window start', () => {
  assert.equal(readingRestoreStart(100, 100), 99)
  assert.equal(readingRestoreStart(40, 100), 39)
  assert.equal(readingRestoreStart(120, 100), 100)
  assert.equal(readingRestoreStart(0, 100), 0)
})

test('bounds stored sessions and keeps only scalar anchor copies', () => {
  const store = createReadingPositionStore(2)
  const anchor = { index: 10, role: 'assistant', timestamp: 50, offset: -3 }
  store.remember('a', anchor)
  anchor.offset = 99
  const stored = store.read('a')
  assert.deepEqual(stored, { index: 10, role: 'assistant', timestamp: 50, offset: -3 })
  stored!.offset = 1
  assert.equal(store.read('a')?.offset, -3)

  store.remember('b', { index: 20, role: 'user', timestamp: 60, offset: 0 })
  store.remember('a', { index: 11, role: 'user', timestamp: 61, offset: 4 })
  store.remember('c', { index: 30, role: 'assistant', timestamp: 70, offset: 2 })
  assert.equal(store.size, 2)
  assert.equal(store.read('b'), undefined)
  assert.equal(store.read('a')?.index, 11)
  assert.equal(store.read('c')?.index, 30)

  store.remember('a', null)
  assert.equal(store.size, 1)
  assert.equal(store.read('a'), undefined)
  store.forget('c')
  assert.equal(store.size, 0)
})

test('keeps at most thirty sessions by default', () => {
  const store = createReadingPositionStore()
  for (let index = 0; index <= MAX_READING_POSITION_SESSIONS; index += 1) {
    store.remember(`session-${index}`, {
      index,
      role: 'assistant',
      timestamp: index,
      offset: 0,
    })
  }
  assert.equal(MAX_READING_POSITION_SESSIONS, 30)
  assert.equal(store.size, 30)
  assert.equal(store.read('session-0'), undefined)
  assert.equal(store.read('session-1')?.index, 1)
  assert.equal(store.read('session-30')?.index, 30)
})
