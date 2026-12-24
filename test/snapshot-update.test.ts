import assert from 'node:assert/strict'
import test from 'node:test'
import { historyPage, snapshotUpdate } from '../server/session-snapshot.ts'
import { getHistoryPage, getSnapshot } from '../src/api.ts'
import { analyzeSession } from '../src/features/session-analysis/session-analysis.ts'
import { indexConversationHistory } from '../src/features/conversation/message-reconciliation.ts'
import { userMessageAnchors } from '../src/features/conversation/user-message-anchors.ts'
import { lastAssistantText } from '../src/features/commands/command-registry.ts'
import type { SessionSnapshot } from '../shared/types.ts'

function fixture(): SessionSnapshot {
  return {
    messages: [{ role: 'user', content: 'hello', forkEntryId: 'original' }, {
      role: 'assistant',
      timestamp: 2,
      content: 'a'.repeat(100_000),
    }],
    models: [{ id: 'm', provider: 'local' }],
    commands: [{ name: 'compact' }],
    promptTemplates: [],
    state: { isStreaming: true },
    goal: null,
    stats: null,
    liveEvents: [{ sequence: 1, data: { type: 'agent_start' } }],
  }
}

test('snapshot refresh reuses history and catalog, but always updates live state and events', async (t) => {
  const source = fixture()
  const sizes: number[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const revision = new Headers(init.headers).get('X-Livecraft-Snapshot')
    assert.ok(revision)
    const update = await snapshotUpdate(source, revision)
    sizes.push(JSON.stringify(update).length)
    return Response.json(update)
  })
  const first = await getSnapshot('session')
  assert.deepEqual(first.messages, source.messages)
  source.state = { isStreaming: false }
  source.goal = { objective: 'Ship the migration', status: 'active' }
  source.liveEvents = []
  const same = await getSnapshot('session', undefined, first)
  assert.equal(same.messages, first.messages)
  assert.equal(same.models, first.models)
  assert.equal(same.commands, first.commands)
  assert.equal(same.promptTemplates, first.promptTemplates)
  assert.deepEqual(same.state, source.state)
  assert.deepEqual(same.goal, source.goal)
  assert.deepEqual(same.liveEvents, [])

  source.messages.push({ role: 'assistant', content: 'new' })
  const appended = await getSnapshot('session', undefined, same)
  assert.deepEqual(appended.messages, source.messages)
  assert.equal(appended.messages[1], first.messages[1])
  assert.equal(first.messages.length, 2)
  assert.ok(sizes[1] < sizes[0] / 100 && sizes[2] < sizes[0] / 100)
  source.models.push({ id: 'other' })
  const newCatalog = await getSnapshot('session', undefined, appended)
  assert.deepEqual(newCatalog.models, source.models)
  assert.equal(newCatalog.messages, appended.messages)

  source.messages[0] = { role: 'user', content: 'hello', forkEntryId: 'another' }
  const branch = await getSnapshot('session', undefined, newCatalog)
  assert.deepEqual(branch.messages, source.messages)
  assert.equal(branch.models, newCatalog.models)
  source.messages = []
  const empty = await getSnapshot('session', undefined, branch)
  assert.deepEqual(empty.messages, [])
})

test('windowed snapshots keep navigation and analytics, hydrating history and large results only on demand', async (t) => {
  const source = fixture()
  const output = 'result'.repeat(50_000)
  const result = {
    role: 'toolResult',
    toolName: 'read',
    toolCallId: 'old',
    content: [{ type: 'text', text: output }],
  }
  source.messages = [
    source.messages[0],
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'old', name: 'read', arguments: { path: 'input' } }, {
        type: 'thinking',
        thinking: 'hidden'.repeat(40_000),
      }],
    },
    result,
    ...Array.from(
      { length: 110 },
      (_, index) => ({ role: 'assistant', content: `message ${index}` }),
    ),
    { ...result, toolCallId: 'recent' },
  ]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    const revision = headers.get('X-Livecraft-Snapshot')!
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    if (pathname.endsWith('/history')) {
      return Response.json(
        await historyPage(
          source.messages,
          revision,
          Number(searchParams.get('start')),
          Number(searchParams.get('end')),
          searchParams.get('output') === 'full',
        ),
      )
    }
    assert.equal(headers.get('X-Livecraft-History'), 'window')
    return Response.json(await snapshotUpdate(source, revision, true))
  })
  const initial = await getSnapshot('session')
  assert.equal(initial.historyStart, 64)
  assert.equal(initial.messages.length, source.messages.length)
  assert.ok(JSON.stringify(initial).length < 10_000)
  assert.equal(initial.messages.at(-1)?.deferredOutputLength, output.length)
  const { review: windowReview, ...windowMetrics } = analyzeSession(initial.messages, null, false)
  const { review: fullReview, ...fullMetrics } = analyzeSession(source.messages, null, false)
  assert.deepEqual(windowMetrics, fullMetrics)
  assert.equal(windowReview.partial, true)
  assert.equal(fullReview.partial, false)
  assert.equal(fullReview.requests[0].filesRead[0].path, 'input')
  const controller = new AbortController()
  const revision = initial.revision!
  source.messages.push({ role: 'assistant', content: 'appended' })
  const next = await getSnapshot('session', undefined, initial)
  assert.equal(next.messages[0], initial.messages[0])
  assert.equal(next.historyStart, initial.historyStart)
  const page = await getHistoryPage('session', revision, 0, 3, false, controller.signal)
  assert.deepEqual(page.messages.slice(0, 2), source.messages.slice(0, 2))
  assert.equal(page.messages[2].deferredOutputLength, output.length)
  const full = await getHistoryPage('session', revision, 2, 3, true, controller.signal)
  assert.deepEqual(full.messages, [result])
  assert.equal(await historyPage(source.messages, revision, 0, 2, true), null)
  assert.equal(await historyPage(source.messages, revision, 0, source.messages.length, false), null)
  source.messages[2] = { ...result, content: output + 'changed' }
  assert.equal(await historyPage(source.messages, revision, 2, 3, true), null)
  const reset = await getSnapshot('session', undefined, next)
  assert.notEqual(reset.messages[0], next.messages[0])
  assert.equal(reset.historyStart, 65)
})

test('indexed prompts keep attachment targets and copy-last-answer through a long tool turn', async () => {
  const source = fixture()
  source.messages = [
    {
      role: 'user',
      content: [{ type: 'image', data: 'a'.repeat(100_000), mimeType: 'image/png' }],
    },
    { role: 'assistant', content: [{ type: 'text', text: 'Last answer' }] },
    ...Array.from(
      { length: 110 },
      () => ({ role: 'assistant', content: [{ type: 'thinking', thinking: 'reasoning' }] }),
    ),
  ]
  const full = await snapshotUpdate(source, 'initial')
  const compact = await snapshotUpdate(source, 'initial', true)
  assert.equal(compact.revision, full.revision)
  assert.deepEqual(full.messages, source.messages)
  assert.ok(JSON.stringify(compact.messages[0]).length < 150)
  assert.equal(
    userMessageAnchors(indexConversationHistory(compact.messages).entries)[0].preview,
    'Attachment',
  )
  assert.equal(lastAssistantText(compact.messages), 'Last answer')
  const page = await historyPage(source.messages, compact.revision, 0, 1, false)
  assert.deepEqual(page?.messages, source.messages.slice(0, 1))
})

test('invalid cursors and changed prefixes cannot hide messages', async () => {
  const source = fixture()
  const { revision } = await snapshotUpdate(source, 'initial')
  source.messages[1] = { role: 'assistant', timestamp: 2, content: 'changed' }
  source.messages.push({ role: 'user', content: 'another' })
  for (const cursor of [revision, 'incomplete', '9'.repeat(500), '', 'initial']) {
    const update = await snapshotUpdate(source, cursor)
    assert.equal(update.retainedMessages, 0)
    assert.deepEqual(update.messages, source.messages)
  }
})

test('accepts a legacy full response and rejects updates without their matching base', async (t) => {
  const source = fixture()
  const { revision } = await snapshotUpdate(source, 'initial')
  let legacy = true
  t.mock.method(
    globalThis,
    'fetch',
    async () => Response.json(legacy ? source : await snapshotUpdate(source, revision)),
  )
  assert.deepEqual(await getSnapshot('session'), source)
  legacy = false
  await assert.rejects(getSnapshot('session'), /does not match/)
})
