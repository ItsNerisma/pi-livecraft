import assert from 'node:assert/strict'
import test from 'node:test'
import { snapshotUpdate } from '../server/session-snapshot.ts'
import { getSnapshot } from '../src/api.ts'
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
