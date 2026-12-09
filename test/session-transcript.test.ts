import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { readPiSessionTranscript } from '../server/session-transcript.ts'

interface Fixture {
  directory: string
  sessionPath: string
}

interface FixtureOptions {
  parentSession?: string
  /** Entries Pi writes before the conversation, such as model and thinking records. */
  preamble?: string[]
}

async function fixture(lines: string[], options: FixtureOptions = {}): Promise<Fixture> {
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
        id: 'delegated-session',
        timestamp: '2024-01-01T00:00:00.000Z',
        cwd: workspace,
        parentSession: options.parentSession ?? '/sessions/parent.jsonl',
      }),
      ...(options.preamble ?? []),
      ...lines,
      '',
    ]
      .join('\n'),
  )
  return { directory, sessionPath }
}

/** A path for a delegating session file, written once the child path is known. */
async function parentPath(): Promise<string> {
  return join(
    await realpath(await mkdtemp(join(tmpdir(), 'pi-transcript-parent-'))),
    'parent.jsonl',
  )
}

async function writeParent(path: string, lines: string[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(
    path,
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'parent-session',
        timestamp: '2024-01-01T00:00:00.000Z',
        cwd: '/workspace',
      }),
      ...lines,
      '',
    ]
      .join('\n'),
  )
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

function modelChange(provider: string, modelId: string): string {
  return JSON.stringify({
    type: 'model_change',
    id: 'model-1',
    parentId: null,
    timestamp: '2024-01-01T00:00:00.000Z',
    provider,
    modelId,
  })
}

function thinkingChange(thinkingLevel: string): string {
  return JSON.stringify({
    type: 'thinking_level_change',
    id: 'thinking-1',
    parentId: null,
    timestamp: '2024-01-01T00:00:00.000Z',
    thinkingLevel,
  })
}

function delegateCall(id: string, task: string, agent?: string): string {
  return JSON.stringify({
    type: 'message',
    id: `${id}-call`,
    parentId: null,
    timestamp: '2024-01-01T00:00:01.000Z',
    message: {
      role: 'assistant',
      content: [{ type: 'toolCall', id, name: 'delegate', arguments: { task, agent } }],
    },
  })
}

function delegateResult(callId: string, sessionFile: string, agent: string): string {
  return JSON.stringify({
    type: 'message',
    id: `${callId}-result`,
    parentId: null,
    timestamp: '2024-01-01T00:00:02.000Z',
    message: {
      role: 'toolResult',
      toolCallId: callId,
      toolName: 'delegate',
      content: [],
      isError: false,
      details: { agent, sessionFile },
    },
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

test('reads the model and thinking level the session recorded', async () => {
  const { directory, sessionPath } = await fixture(
    [message('u1', null, 'user', 'question', 1_000)],
    { preamble: [modelChange('anthropic', 'claude-opus-4-6'), thinkingChange('high')] },
  )

  const transcript = await readPiSessionTranscript(sessionPath, directory)

  assert.deepEqual(transcript.meta, {
    provider: 'anthropic',
    model: 'claude-opus-4-6',
    thinkingLevel: 'high',
  })
})

test('names the agent recorded by the delegation result', async () => {
  const parent = await parentPath()
  const { directory, sessionPath } = await fixture(
    [message('u1', null, 'user', 'Summarize the firmware', 1_000)],
    { parentSession: parent },
  )
  await writeParent(parent, [
    delegateCall('call-1', 'Summarize the firmware', 'switch2-re'),
    delegateResult('call-1', sessionPath, 'switch2-re'),
  ])

  const transcript = await readPiSessionTranscript(sessionPath, directory)

  assert.equal(transcript.meta.agent, 'switch2-re')
})

test('names the agent of a delegation that has no result yet', async () => {
  const parent = await parentPath()
  const { directory, sessionPath } = await fixture(
    [message('u1', null, 'user', 'Summarize the firmware', 1_000)],
    { parentSession: parent },
  )
  await writeParent(parent, [delegateCall('call-1', 'Summarize the firmware')])

  const transcript = await readPiSessionTranscript(sessionPath, directory)

  assert.equal(transcript.meta.agent, 'subagent')
})

test('leaves the agent unknown when the delegating call has another task', async () => {
  const parent = await parentPath()
  const { directory, sessionPath } = await fixture(
    [message('u1', null, 'user', 'Summarize the firmware', 1_000)],
    { parentSession: parent },
  )
  await writeParent(parent, [delegateCall('call-1', 'Review the parser', 'switch2-re')])

  const transcript = await readPiSessionTranscript(sessionPath, directory)

  assert.equal(transcript.meta.agent, undefined)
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
