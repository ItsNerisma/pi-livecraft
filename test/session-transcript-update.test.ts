import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readPiSessionTranscriptUpdate } from '../server/session-transcript.ts'
import { sessionTranscriptUpdate } from '../server/session-transcript-update.ts'
import { getSessionTranscript } from '../src/api.ts'
import type { SessionTranscript } from '../shared/types.ts'

test('one-shot search and usage reads skip revision hashing and accept cancellation', async t => {
  const controller = new AbortController()
  const transcript = { sessionPath: '/sessions/demo.jsonl', messages: [], updatedAt: 0, meta: {} }
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).has('X-Livecraft-Transcript'), false)
    assert.equal(init.signal, controller.signal)
    return Response.json(transcript)
  })
  const response = await getSessionTranscript(transcript.sessionPath, {
    oneShot: true,
    signal: controller.signal,
  })
  assert.deepEqual(response, transcript)
})

interface Fixture {
  workspace: string
  directory: string
  sessionPath: string
}

type TranscriptUpdate = Exclude<
  Awaited<ReturnType<typeof readPiSessionTranscriptUpdate>>,
  'unchanged'
>

async function fixture(lines: string[]): Promise<Fixture> {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'pi-transcript-update-workspace-')))
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'pi-transcript-update-sessions-')))
  const sessionPath = join(directory, 'session.jsonl')
  await mkdir(join(directory, 'nested'))
  await writeFile(sessionPath, sessionFile(workspace, lines))
  return { workspace, directory, sessionPath }
}

function sessionFile(workspace: string, lines: string[]): string {
  return [
    JSON.stringify({
      type: 'session',
      version: 3,
      id: 'delegated-session',
      timestamp: '2024-01-01T00:00:00.000Z',
      cwd: workspace,
    }),
    ...lines,
    '',
  ]
    .join('\n')
}

function message(
  id: string,
  parentId: string | null,
  role: 'user' | 'assistant',
  text: string,
  timestamp: number,
): string {
  return JSON.stringify({
    type: 'message',
    id,
    parentId,
    timestamp: new Date(timestamp).toISOString(),
    message: { role, content: text, timestamp },
  })
}

function leaf(id: string, targetId: string): string {
  return JSON.stringify({
    type: 'leaf',
    id,
    parentId: null,
    timestamp: '2024-01-01T00:00:09.000Z',
    targetId,
  })
}

function modelChange(parentId: string, provider: string, modelId: string): string {
  return JSON.stringify({
    type: 'model_change',
    id: 'model-1',
    parentId,
    timestamp: '2024-01-01T00:00:09.000Z',
    provider,
    modelId,
  })
}

async function appendLine(path: string, line: string): Promise<void> {
  await appendFile(path, `${line}\n`)
}

function transcriptUpdate(
  value: Awaited<ReturnType<typeof readPiSessionTranscriptUpdate>>,
): TranscriptUpdate {
  if (value === 'unchanged') assert.fail('Expected a transcript update')
  return value
}

function texts(messages: unknown[]): string[] {
  return messages.map((entry) => {
    assert.ok(entry && typeof entry === 'object' && 'content' in entry)
    return String(entry.content)
  })
}

test('keeps an unchanged transcript at 204 and reports metadata without resending messages', async () => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'question', 1_000),
    message('a1', 'u1', 'assistant', 'answer', 2_000),
  ])

  const initial = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, 'initial', directory),
  )
  assert.equal(initial.retainedMessages, 0)
  assert.deepEqual(texts(initial.messages), ['question', 'answer'])
  assert.equal(initial.sessionPath, sessionPath)
  assert.deepEqual(initial.meta, {})
  assert.ok(initial.updatedAt > 0)
  assert.match(initial.revision, /^\d+:[a-f0-9]{64}:[a-f0-9]{64}:[a-f0-9]{64}$/)

  assert.equal(
    await readPiSessionTranscriptUpdate(sessionPath, initial.revision, directory),
    'unchanged',
  )

  await appendLine(sessionPath, modelChange('a1', 'anthropic', 'claude-opus-4-6'))
  const metadata = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, initial.revision, directory),
  )
  assert.equal(metadata.retainedMessages, 2)
  assert.deepEqual(metadata.messages, [])
  assert.equal(metadata.meta.provider, 'anthropic')
  assert.equal(metadata.meta.model, 'claude-opus-4-6')
  assert.notEqual(metadata.revision, initial.revision)
  assert.equal(
    await readPiSessionTranscriptUpdate(sessionPath, metadata.revision, directory),
    'unchanged',
  )
})

test('returns only appended messages and rolls the revision forward', async () => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'first question', 1_000),
    message('a1', 'u1', 'assistant', 'first answer', 2_000),
  ])

  const first = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, 'initial', directory),
  )
  await appendLine(sessionPath, message('u2', 'a1', 'user', 'second question', 3_000))
  await appendLine(sessionPath, message('a2', 'u2', 'assistant', 'second answer', 4_000))

  const second = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, first.revision, directory),
  )
  assert.equal(second.retainedMessages, 2)
  assert.deepEqual(texts(second.messages), ['second question', 'second answer'])
  assert.equal(second.sessionPath, first.sessionPath)
  assert.ok(second.updatedAt >= first.updatedAt)
  assert.deepEqual(second.meta, first.meta)
  assert.notEqual(second.revision, first.revision)

  await appendLine(sessionPath, message('u3', 'a2', 'user', 'third question', 5_000))
  const third = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, second.revision, directory),
  )
  assert.equal(third.retainedMessages, 4)
  assert.deepEqual(texts(third.messages), ['third question'])
})

test('client rebuilds suffix updates with retained references and reuses a 204 transcript', async (t) => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'question', 1_000),
    message('a1', 'u1', 'assistant', 'answer', 2_000),
  ])
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith('/api/sessions/transcript?path='))
    const revision = new Headers(init.headers).get('X-Livecraft-Transcript')
    assert.ok(revision)
    sent.push(revision)
    const update = await readPiSessionTranscriptUpdate(sessionPath, revision, directory)
    if (update === 'unchanged') return new Response(null, { status: 204 })
    return Response.json(update)
  })

  const first = await getSessionTranscript(sessionPath)
  assert.deepEqual(texts(first.messages), ['question', 'answer'])
  assert.ok(first.revision)

  await appendLine(sessionPath, message('u2', 'a1', 'user', 'follow-up', 3_000))
  const second = await getSessionTranscript(sessionPath, { previous: first })
  assert.deepEqual(texts(second.messages), ['question', 'answer', 'follow-up'])
  assert.equal(second.messages[0], first.messages[0])
  assert.equal(second.messages[1], first.messages[1])
  assert.notEqual(second.revision, first.revision)

  const unchanged = await getSessionTranscript(sessionPath, { previous: second })
  assert.equal(unchanged, second)
  assert.deepEqual(sent, ['initial', first.revision, second.revision])
})

test('replaces the whole transcript when the branch or an earlier message changes', async () => {
  const { workspace, directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'question', 1_000),
    message('a1', 'u1', 'assistant', 'kept answer', 2_000),
  ])
  const first = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, 'initial', directory),
  )

  const rewritten = sessionFile(workspace, [
    message('u1', null, 'user', 'rewritten question', 1_000),
    message('a1', 'u1', 'assistant', 'rewritten answer', 2_000),
    message('u2', 'a1', 'user', 'extra', 3_000),
  ])
  await writeFile(sessionPath, rewritten)
  const replacement = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, first.revision, directory),
  )
  assert.equal(replacement.retainedMessages, 0)
  assert.deepEqual(texts(replacement.messages), [
    'rewritten question',
    'rewritten answer',
    'extra',
  ])

  const branchFixture = await fixture([
    message('u1', null, 'user', 'question', 1_000),
    message('a1', 'u1', 'assistant', 'kept answer', 2_000),
    message('b1', 'u1', 'user', 'alternate branch', 3_000),
    message('b2', 'b1', 'assistant', 'alternate answer', 4_000),
    leaf('leaf-1', 'a1'),
  ])
  const branchStart = transcriptUpdate(
    await readPiSessionTranscriptUpdate(
      branchFixture.sessionPath,
      'initial',
      branchFixture.directory,
    ),
  )
  assert.deepEqual(texts(branchStart.messages), ['question', 'kept answer'])
  await appendLine(branchFixture.sessionPath, leaf('leaf-2', 'b2'))
  const branchUpdate = transcriptUpdate(
    await readPiSessionTranscriptUpdate(
      branchFixture.sessionPath,
      branchStart.revision,
      branchFixture.directory,
    ),
  )
  assert.equal(branchUpdate.retainedMessages, 0)
  assert.deepEqual(texts(branchUpdate.messages), [
    'question',
    'alternate branch',
    'alternate answer',
  ])
})

test('rejects rotated files, restarted backends, and invalid or foreign revisions', async () => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'question', 1_000),
    message('a1', 'u1', 'assistant', 'answer', 2_000),
  ])
  const first = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, 'initial', directory),
  )

  const rotatedPath = join(directory, 'rotated.jsonl')
  const original = await readFile(sessionPath, 'utf8')
  await writeFile(
    rotatedPath,
    original + message('u2', 'a1', 'user', 'after rotation', 3_000) + '\n',
  )
  await rename(rotatedPath, sessionPath)
  const rotated = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, first.revision, directory),
  )
  assert.equal(rotated.retainedMessages, 0)
  assert.deepEqual(texts(rotated.messages), ['question', 'answer', 'after rotation'])

  const transcript: SessionTranscript = {
    sessionPath: '/sessions/demo.jsonl',
    updatedAt: 10,
    meta: { model: 'demo' },
    messages: [{ role: 'user', content: 'hello' }],
  }
  const version = { transcript, fileId: '1:2' }
  const started = await sessionTranscriptUpdate(version, 'initial', 'epoch-a')
  assert.notEqual(started, 'unchanged')
  if (started === 'unchanged') assert.fail('Expected an initial transcript update')
  const restarted = await sessionTranscriptUpdate(version, started.revision, 'epoch-b')
  if (restarted === 'unchanged') assert.fail('Expected a replacement after restart')
  assert.equal(restarted.retainedMessages, 0)
  assert.deepEqual(restarted.messages, transcript.messages)
  assert.notEqual(restarted.revision, started.revision)
  assert.equal(await sessionTranscriptUpdate(version, restarted.revision, 'epoch-b'), 'unchanged')

  const [count, , state, scope] = rotated.revision.split(':')
  assert.ok(count && state && scope)
  const invalid = [
    '',
    'initial',
    'not-a-revision',
    '9'.repeat(500),
    `2:${'0'.repeat(64)}:${state}:${scope}`,
    `9:${'f'.repeat(64)}:${state}:${scope}`,
    `${count}:${'f'.repeat(64)}:${state}:${scope}`,
  ]
  for (const revision of invalid) {
    const update = transcriptUpdate(
      await readPiSessionTranscriptUpdate(sessionPath, revision, directory),
    )
    assert.equal(update.retainedMessages, 0)
    assert.deepEqual(texts(update.messages), ['question', 'answer', 'after rotation'])
  }
  assert.equal(
    await readPiSessionTranscriptUpdate(sessionPath, rotated.revision, directory),
    'unchanged',
  )

  const foreign = await fixture([
    message('u1', null, 'user', 'question', 1_000),
    message('a1', 'u1', 'assistant', 'answer', 2_000),
  ])
  const fromForeign = transcriptUpdate(
    await readPiSessionTranscriptUpdate(foreign.sessionPath, 'initial', foreign.directory),
  )
  const crossFile = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, fromForeign.revision, directory),
  )
  assert.equal(crossFile.retainedMessages, 0)
  assert.deepEqual(texts(crossFile.messages), ['question', 'answer', 'after rotation'])
  assert.notEqual(crossFile.revision, fromForeign.revision)
})

test('accepts legacy responses and rejects updates that do not match the held transcript', async (t) => {
  const legacy: SessionTranscript = {
    sessionPath: '/sessions/demo.jsonl',
    updatedAt: 5,
    meta: { model: 'demo' },
    messages: [{ role: 'user', content: 'hello' }],
  }
  let payload: unknown = legacy
  let status = 200
  t.mock.method(globalThis, 'fetch', async () => Response.json(payload, { status }))

  const first = await getSessionTranscript('/sessions/demo.jsonl')
  assert.deepEqual(first, legacy)
  assert.equal(first.revision, undefined)
  const second = await getSessionTranscript('/sessions/demo.jsonl', { previous: first })
  assert.deepEqual(second, legacy)

  payload = { ...legacy, revision: 'revision', retainedMessages: 1 }
  await assert.rejects(getSessionTranscript('/sessions/demo.jsonl'), /does not match/)
  await assert.rejects(
    getSessionTranscript('/sessions/demo.jsonl', { previous: first }),
    /does not match/,
  )
  const versioned = { ...legacy, revision: 'previous' }
  payload = {
    ...legacy,
    sessionPath: '/sessions/other.jsonl',
    revision: 'next',
    retainedMessages: legacy.messages.length,
  }
  await assert.rejects(
    getSessionTranscript('/sessions/demo.jsonl', { previous: versioned }),
    /does not match/,
  )
  payload = { ...legacy, revision: 'next', retainedMessages: -1 }
  await assert.rejects(getSessionTranscript('/sessions/demo.jsonl'), /Invalid session transcript/)

  payload = { error: 'Pi session file must be stored in the Pi session directory' }
  status = 500
  await assert.rejects(
    getSessionTranscript('/sessions/demo.jsonl'),
    /must be stored in the Pi session directory/,
  )
})

test('incremental responses stay small on a large transcript', async () => {
  const body = 'x'.repeat(40_000)
  const lines: string[] = []
  let parentId: string | null = null
  for (let index = 0; index < 20; index += 1) {
    const id = `m${index}`
    lines.push(
      message(
        id,
        parentId,
        index % 2 === 0 ? 'user' : 'assistant',
        `${index}:${body}`,
        1_000 + index,
      ),
    )
    parentId = id
  }
  const { directory, sessionPath } = await fixture(lines)
  const full = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, 'initial', directory),
  )
  const fullBytes = JSON.stringify(full).length

  await appendLine(sessionPath, message('m20', parentId, 'user', 'short suffix', 5_000))
  const appended = transcriptUpdate(
    await readPiSessionTranscriptUpdate(sessionPath, full.revision, directory),
  )
  const appendBytes = JSON.stringify(appended).length
  assert.equal(appended.retainedMessages, 20)
  assert.deepEqual(texts(appended.messages), ['short suffix'])

  const unchanged = await readPiSessionTranscriptUpdate(
    sessionPath,
    appended.revision,
    directory,
  )
  assert.equal(unchanged, 'unchanged')
  const unchangedBytes = unchanged === 'unchanged' ? 0 : JSON.stringify(unchanged).length

  assert.ok(fullBytes > 800_000)
  assert.ok(appendBytes < 1_500)
  assert.ok(appendBytes < fullBytes / 500)
  assert.equal(unchangedBytes, 0)
})
