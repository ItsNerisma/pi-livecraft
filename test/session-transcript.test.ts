import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { readPiSessionTranscript } from '../server/session-transcript.ts'

interface Fixture {
  directory: string
  sessionPath: string
}

async function fixture(lines: string[]): Promise<Fixture> {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'pi-transcript-workspace-')))
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'pi-transcript-sessions-')))
  const sessionPath = join(directory, 'session.jsonl')
  await mkdir(join(directory, 'nested'))
  await writeFile(
    sessionPath,
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'parent-session',
        timestamp: '2024-01-01T00:00:00.000Z',
        cwd: workspace,
        parentSession: '/sessions/parent.jsonl',
      }),
      ...lines,
      '',
    ]
      .join('\n'),
  )
  return { directory, sessionPath }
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

function text(message: unknown): string {
  assert.ok(message && typeof message === 'object' && 'content' in message)
  return String(message.content)
}

test('reads the active branch of a session file without starting Pi', async () => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'first question', 1_000),
    message('a1', 'u1', 'assistant', 'first answer', 2_000),
  ])

  const transcript = await readPiSessionTranscript(sessionPath, directory)

  assert.equal(transcript.sessionPath, sessionPath)
  assert.deepEqual(transcript.messages.map(text), ['first question', 'first answer'])
  assert.ok(transcript.updatedAt > 0)
})

test('follows the leaf entry instead of the last written branch', async () => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'question', 1_000),
    message('a1', 'u1', 'assistant', 'kept answer', 2_000),
    message('u2', 'a1', 'user', 'abandoned branch', 3_000),
    JSON.stringify({
      type: 'leaf',
      id: 'l1',
      parentId: 'u2',
      timestamp: '2024-01-01T00:00:04.000Z',
      targetId: 'a1',
    }),
  ])

  const transcript = await readPiSessionTranscript(sessionPath, directory)

  assert.deepEqual(transcript.messages.map(text), ['question', 'kept answer'])
})

test('tolerates a record that is still being appended', async () => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'question', 1_000),
  ])
  await appendFile(sessionPath, '{"type":"message","id":"a1","par')

  const transcript = await readPiSessionTranscript(sessionPath, directory)

  assert.deepEqual(transcript.messages.map(text), ['question'])
})

test('refuses a file outside the Pi session directory', async () => {
  const { directory, sessionPath } = await fixture([
    message('u1', null, 'user', 'question', 1_000),
  ])

  await assert.rejects(
    readPiSessionTranscript(sessionPath, join(directory, 'nested')),
    /stored in the Pi session directory/,
  )
})
