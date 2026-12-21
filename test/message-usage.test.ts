import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatClockTime,
  formatTurnCost,
  messageUsage,
  requestUsageByMessage,
  turnUsageByMessage,
} from '../src/features/conversation/message-usage.ts'

test('extracts per-response cost and token counters from Pi usage', () => {
  const usage = messageUsage({
    role: 'assistant',
    usage: {
      input: 12_345,
      output: 678,
      cacheRead: 9_876,
      cost: { total: 0.00105 },
    },
  })

  assert.deepEqual(usage, {
    cacheMiss: 12_345,
    cacheRead: 9_876,
    cacheWrite: 0,
    cost: 0.00105,
    output: 678,
  })
  assert.equal(formatTurnCost(usage?.cost ?? 0), '$0.0011')
})

test('keeps usage separate for each agentic turn', () => {
  const usages = turnUsageByMessage([
    { role: 'user', content: 'Inspecte le dépôt.' },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Je cherche les fichiers.' },
        { type: 'toolCall', id: 'call_1', name: 'read' },
        { type: 'toolCall', id: 'call_2', name: 'grep' },
      ],
      usage: { input: 100, output: 10, cacheRead: 1_000, cost: { total: 0.001 } },
    },
    { role: 'toolResult', toolCallId: 'call_1' },
    { role: 'toolResult', toolCallId: 'call_2' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'C’est fait.' }],
      usage: { input: 200, output: 20, cacheRead: 2_000, cost: { total: 0.002 } },
    },
  ])

  assert.deepEqual([...usages], [
    [1, { cacheMiss: 100, cacheRead: 1_000, cacheWrite: 0, cost: 0.001, output: 10 }],
    [4, { cacheMiss: 200, cacheRead: 2_000, cacheWrite: 0, cost: 0.002, output: 20 }],
  ])
})

test('summarizes resolved turns at the last response to each prompt without mutating analysis', () => {
  const usage = { input: 10, output: 5, cacheWrite: 1, cacheRead: 2, cost: { total: 0.02 } }
  const answer = { role: 'assistant', content: 'Done', durationMs: 200, usage }
  const tool = { ...answer, content: [{ type: 'toolCall', id: 'a', name: 'read' }] }
  const messages = [
    { role: 'user' },
    tool,
    { role: 'toolResult', toolCallId: 'a' },
    answer,
    { role: 'user' },
    { ...answer, durationMs: undefined },
    answer,
    { role: 'user' },
    { ...tool, content: [{ type: 'toolCall', id: 'b', name: 'edit' }] },
  ]
  const turns = turnUsageByMessage(messages, new Set(['a']))
  const summaries = requestUsageByMessage(messages, turns)
  assert.deepEqual([...summaries.keys()], [3, 6])
  assert.deepEqual(summaries.get(3), {
    firstTurn: 1,
    lastTurn: 2,
    tools: 1,
    durationMs: 400,
    usage: { cacheMiss: 20, cacheRead: 4, cacheWrite: 2, output: 10, cost: 0.04 },
  })
  assert.equal(summaries.get(6)?.firstTurn, 3)
  assert.equal(summaries.get(6)?.durationMs, undefined)
  assert.equal(turns.get(1)?.cost, 0.02)
})

test('hides metrics when Pi does not provide complete usage', () => {
  assert.equal(messageUsage({ role: 'assistant', usage: { input: 10 } }), null)
  assert.deepEqual(
    turnUsageByMessage([
      { role: 'user' },
      { role: 'assistant', usage: { input: 10 } },
    ]),
    new Map(),
  )
})

test('defers usage for messages whose tool calls are not yet resolved', () => {
  const messages = [
    { role: 'user', content: 'Lis et cherche.' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'call_1', name: 'read' },
        { type: 'toolCall', id: 'call_2', name: 'grep' },
      ],
      usage: { input: 100, output: 10, cacheRead: 50, cost: { total: 0.001 } },
    },
    { role: 'toolResult', toolCallId: 'call_1' },
    { role: 'toolResult', toolCallId: 'call_2' },
  ]

  // Neither call resolved (live): no usage.
  assert.deepEqual(
    turnUsageByMessage(messages, new Set()),
    new Map(),
  )
  // Only one call resolved: still no usage.
  assert.deepEqual(
    turnUsageByMessage(messages, new Set(['call_1'])),
    new Map(),
  )
  // Both resolved from history: usage appears.
  assert.deepEqual(
    [...turnUsageByMessage(messages, new Set(['call_1', 'call_2']))],
    [[1, { cacheMiss: 100, cacheRead: 50, cacheWrite: 0, cost: 0.001, output: 10 }]],
  )
})

test('shows usage immediately for assistant responses without tool calls', () => {
  const messages = [
    { role: 'user', content: 'Bonjour' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Salut !' }],
      usage: { input: 10, output: 5, cacheRead: 0, cost: { total: 0.0001 } },
    },
  ]

  assert.deepEqual(
    [...turnUsageByMessage(messages, new Set())],
    [[1, { cacheMiss: 10, cacheRead: 0, cacheWrite: 0, cost: 0.0001, output: 5 }]],
  )
})

test('returns all usages when resolvedCallIds is not provided', () => {
  const messages = [
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'pending', name: 'read' }],
      usage: { input: 100, output: 10, cacheRead: 1, cost: { total: 0.001 } },
    },
  ]

  // Without gating the usage still appears (session-analysis path).
  assert.equal(turnUsageByMessage(messages).size, 1)
  assert.equal(turnUsageByMessage(messages, undefined).size, 1)
})

test('formats a turn timestamp as a 24-hour clock time with seconds', () => {
  assert.equal(formatClockTime(new Date(2026, 0, 2, 9, 5, 7)), '09:05:07')
  assert.equal(formatClockTime(new Date(2026, 0, 2, 23, 59, 59)), '23:59:59')
  assert.equal(formatClockTime(new Date(Number.NaN)), null)
})
