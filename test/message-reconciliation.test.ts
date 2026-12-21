import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assistantTurnParts,
  conversationMessageEntries,
  indexConversationHistory,
  pendingPromptsAfterSnapshot,
  queuedPrompts,
  reconcileLiveMessages,
  reconcilePromptQueue,
  renderedConversationEntries,
  sameAssistantMessage,
  sameMessage,
  settleLiveMessage,
  shareHistoryMessages,
  startLiveAssistantMessage,
} from '../src/features/conversation/message-reconciliation.ts'

test('skips serialization outside matching timestamps and reuses the mounted history', () => {
  let serialized = 0
  const content = [{
    toJSON: () => {
      serialized++
      return 'heavy'
    },
  }]
  const messages = [
    { role: 'assistant', timestamp: 1, content },
    { role: 'assistant', timestamp: 2, content: 'visible' },
  ]
  const history = indexConversationHistory(messages)
  const live = {
    id: 'active',
    streaming: true,
    message: { role: 'assistant', timestamp: 3, content: 'next' },
  }
  const result = reconcileLiveMessages(history, [live])
  const rows = renderedConversationEntries(history.entries, result, 1)
  assert.equal(rows[0], history.entries[1])
  assert.equal(rows[1].key, 'active')
  assert.equal(rows.length, 2)
  assert.equal(serialized, 0)
})

test('rejects different undated text before comparing serialized metadata', () => {
  const metadata = { toJSON: () => assert.fail('unrelated content was serialized') }
  const left = { role: 'assistant', content: [{ type: 'text', text: 'old', metadata }] }
  const right = { role: 'assistant', content: [{ type: 'text', text: 'new', metadata }] }
  assert.equal(sameAssistantMessage(left, right), false)
  const block = { type: 'text', text: 'same' }
  assert.equal(
    sameAssistantMessage(
      { role: 'assistant', content: [{ ...block, extra: 1 }] },
      { role: 'assistant', content: [{ ...block, extra: 2 }] },
    ),
    false,
  )
})

test('matches undated and same-time assistants by content in original order', () => {
  const dated = { role: 'assistant', timestamp: 10, content: 'one' }
  const undated = { role: 'assistant', content: 'one' }
  const other = { ...dated, content: 'two' }
  const history = [undated, other, dated, { ...dated, timestamp: 11 }]
  const live = [dated, dated, undated, other, dated].map((message, index) => ({
    id: `m${index}`,
    message,
    streaming: false,
  }))
  assert.deepEqual(conversationMessageEntries(history, live).map(({ key }) => key), [
    'm0',
    'm3',
    'm1',
    'm2',
    'm4',
  ])
})

test('keeps each streamed assistant message before its tool calls', () => {
  const turns = [
    {
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'Inspecting' }, {
        type: 'toolCall',
        id: 'call_1',
        name: 'read',
        arguments: { path: 'one' },
      }],
    },
    {
      role: 'assistant',
      content: [{ type: 'thinking', thinking: 'Checking' }, {
        type: 'toolCall',
        id: 'call_2',
        name: 'read',
        arguments: { path: 'two' },
      }],
    },
  ]

  assert.deepEqual(
    turns.flatMap((message) => assistantTurnParts(message).map((part) => part.kind)),
    ['message', 'tool', 'message', 'tool'],
  )
})

test('reconciles completed messages without collapsing distinct live turns', () => {
  const completed = { role: 'assistant', timestamp: 10, content: [{ type: 'text', text: 'done' }] }
  const different = {
    role: 'assistant',
    timestamp: 10,
    content: [{ type: 'text', text: 'still working' }],
  }
  const live = [
    { id: 'completed-1', message: completed, streaming: false },
    { id: 'different', message: different, streaming: true },
    { id: 'completed-2', message: completed, streaming: false },
  ]

  assert.equal(sameAssistantMessage(completed, different), false)
  assert.deepEqual(
    conversationMessageEntries([completed], live).map(({ key, source }) => ({ key, source })),
    [
      { key: 'completed-1', source: 'history' },
      { key: 'different', source: 'live' },
      { key: 'completed-2', source: 'live' },
    ],
  )
})

test('indexes repeated message content without reusing a streamed identity', () => {
  const message = { role: 'assistant', timestamp: 10, content: [{ type: 'text', text: 'same' }] }
  const live = [
    { id: 'live-1', message, streaming: false },
    { id: 'live-2', message, streaming: false },
  ]

  assert.deepEqual(
    conversationMessageEntries([message, message], live).map(({ key, source }) => ({
      key,
      source,
    })),
    [
      { key: 'live-1', source: 'history' },
      { key: 'live-2', source: 'history' },
    ],
  )
})

test('preserves streamed identities when messages move into history', () => {
  const first = { role: 'assistant', timestamp: 10, content: [{ type: 'text', text: 'first' }] }
  const second = { role: 'assistant', timestamp: 11, content: [{ type: 'text', text: 'second' }] }
  const live = [
    { id: 'live-1', message: first, streaming: false },
    { id: 'live-2', message: second, streaming: false },
  ]

  assert.deepEqual(
    conversationMessageEntries([first], live).map(({ key, source }) => ({ key, source })),
    [
      { key: 'live-1', source: 'history' },
      { key: 'live-2', source: 'live' },
    ],
  )
  assert.deepEqual(
    conversationMessageEntries([first, second], live).map(({ key, source }) => ({ key, source })),
    [
      { key: 'live-1', source: 'history' },
      { key: 'live-2', source: 'history' },
    ],
  )
})

test('shares only matched settled payloads with history without moving the stream', () => {
  const first = { role: 'assistant', timestamp: 10, content: 'first' }
  const last = { role: 'assistant', timestamp: 11, content: 'last' }
  const history = [first, last]
  const live = [
    { id: 'one', message: { ...first }, streaming: false },
    { id: 'pending', message: { role: 'user', content: 'pending' }, streaming: false },
    { id: 'two', message: { ...last }, streaming: true },
  ]
  const entries = conversationMessageEntries(history, live)
  const shared = shareHistoryMessages(live, entries)
  assert.equal(shared[0].message, first)
  assert.notEqual(live[0].message, first)
  assert.equal(shared[1], live[1])
  assert.equal(shared[2], live[2])
  assert.deepEqual(conversationMessageEntries(history, shared), entries)
  assert.equal(shareHistoryMessages(shared, entries), shared)
})

test('settles the previous live assistant at a new message boundary and at completion', () => {
  const firstMessage = { role: 'assistant', content: 'first' }
  const secondMessage = { role: 'assistant', content: 'second' }
  const first = startLiveAssistantMessage([], 'live-1', firstMessage)
  assert.deepEqual(first, [{ id: 'live-1', message: firstMessage, streaming: true }])

  const second = startLiveAssistantMessage(first, 'live-2', secondMessage)
  assert.deepEqual(second.map(({ id, streaming }) => ({ id, streaming })), [
    { id: 'live-1', streaming: false },
    { id: 'live-2', streaming: true },
  ])
  assert.deepEqual(
    conversationMessageEntries([], second).map((entry) => ({
      key: entry.key,
      source: entry.source,
      streaming: entry.source === 'live' ? entry.streaming : undefined,
    })),
    [
      { key: 'live-1', source: 'live', streaming: false },
      { key: 'live-2', source: 'live', streaming: true },
    ],
  )
  assert.deepEqual(
    settleLiveMessage(second, 1).map(({ id, streaming }) => ({ id, streaming })),
    [
      { id: 'live-1', streaming: false },
      { id: 'live-2', streaming: false },
    ],
  )
})

test('matches identical user messages by text content', () => {
  assert.equal(
    sameMessage({ role: 'user', content: 'Bonjour' }, { role: 'user', content: 'Bonjour' }),
    true,
  )
  assert.equal(
    sameMessage({ role: 'user', content: 'Bonjour' }, { role: 'user', content: 'Salut' }),
    false,
  )
  assert.equal(
    sameMessage({ role: 'user', content: 'Bonjour' }, { role: 'assistant', content: 'Bonjour' }),
    false,
  )
  assert.equal(sameMessage({ role: 'user' }, { role: 'user' }), false)
})

test('matches user messages when Pi returns content as an array', () => {
  assert.equal(
    sameMessage(
      { role: 'user', content: 'Salut' },
      {
        role: 'user',
        content: [{ type: 'text', text: 'Salut' }, {
          type: 'image',
          data: '...',
          mimeType: 'image/png',
        }],
      },
    ),
    true,
  )
})

test('only confirms a matching local text send, and disables recall before a dequeue reaches history', () => {
  const preview = queuedPrompts(['Continue'], [])
  const local = [{ ...preview[0], localText: 'sending' as const }]
  const confirmed = reconcilePromptQueue(local, preview)
  assert.equal(confirmed[0].localText, 'queued')
  assert.equal(reconcilePromptQueue(confirmed, preview), confirmed)
  assert.deepEqual(reconcilePromptQueue(confirmed, []), preview)
  // Replayed events and messages with attachments have no local text marker.
  assert.equal(reconcilePromptQueue([], preview)[0].localText, undefined)
  assert.equal(reconcilePromptQueue(preview, preview)[0].localText, undefined)
  for (
    const queue of [
      queuedPrompts([], ['Continue']),
      queuedPrompts(['Other'], []),
      queuedPrompts(['Continue'], ['Later']),
    ]
  ) {
    assert.equal(reconcilePromptQueue(local, queue).some((entry) => entry.localText), false)
  }
})

test('retires a queued prompt in the same snapshot that first displays its user message', () => {
  const pending = queuedPrompts(['Continue', 'Continue'], ['Next'])
  const messages = [
    { role: 'user', content: 'Continue' },
    { role: 'assistant', content: 'Continue' },
    { role: 'user', content: [{ type: 'text', text: 'Continue' }] },
  ]
  const remaining = pendingPromptsAfterSnapshot(pending, messages, 1)
  assert.deepEqual(remaining, [
    { behavior: 'steer', message: 'Continue' },
    { behavior: 'followUp', message: 'Next' },
  ])
  assert.equal(pendingPromptsAfterSnapshot(remaining, messages, messages.length), remaining)
})

test('matches multiple follow-ups including attachment-only prompts without removing a steer', () => {
  const pending = queuedPrompts(['Later'], ['Next', 123, ''])
  const messages = [
    { role: 'user', content: 'Next' },
    { role: 'user', content: [{ type: 'image', data: 'image', mimeType: 'image/png' }] },
  ]
  assert.deepEqual(pendingPromptsAfterSnapshot(pending, messages, 0), [
    { behavior: 'steer', message: 'Later' },
  ])
})

test('reconciles an optimistic user message with its history counterpart', () => {
  const history = [
    { role: 'user', timestamp: 100, content: 'Bonjour' },
    { role: 'assistant', timestamp: 101, content: 'Réponse' },
  ]
  const live = [{
    id: 'opt-1',
    message: { role: 'user', content: 'Bonjour' },
    streaming: false,
  }]
  const entries = conversationMessageEntries(history, live)
  assert.deepEqual(entries.map(({ key, source }) => ({ key, source })), [
    { key: 'opt-1', source: 'history' },
    { key: 'history-101-1', source: 'history' },
  ])
})

test('keeps an unmatched optimistic user message as a live entry', () => {
  const history = [{ role: 'assistant', content: 'Précédent' }]
  const live = [{
    id: 'opt-1',
    message: { role: 'user', content: 'En attente' },
    streaming: false,
  }]
  const entries = conversationMessageEntries(history, live)
  assert.deepEqual(entries.map(({ key, source }) => ({ key, source })), [
    { key: 'history--0', source: 'history' },
    { key: 'opt-1', source: 'live' },
  ])
})
