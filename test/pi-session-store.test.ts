import assert from 'node:assert/strict'
import { appendFile, mkdtemp, mkdir, realpath, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import { listRecentPiSessions, resolvePiSessionDirectory } from '../server/pi-session-store.ts'

async function fixture(): Promise<{ directory: string; workspace: string }> {
  return {
    directory: await mkdtemp(join(tmpdir(), 'pi-sessions-')),
    workspace: await mkdtemp(join(tmpdir(), 'pi-workspace-')),
  }
}

test('resolves Pi session storage with Pi environment precedence', () => {
  const homeDirectory = join('home', 'user')
  const agentDirectory = join('infrastructure', '.pi', 'agent')
  const sessionDirectory = join('custom', 'sessions')

  assert.equal(
    resolvePiSessionDirectory({
      PI_CODING_AGENT_SESSION_DIR: sessionDirectory,
      PI_CODING_AGENT_DIR: agentDirectory,
    }, homeDirectory),
    sessionDirectory,
  )
  assert.equal(
    resolvePiSessionDirectory({ PI_CODING_AGENT_DIR: agentDirectory }, homeDirectory),
    join(agentDirectory, 'sessions'),
  )
  assert.equal(
    resolvePiSessionDirectory({}, homeDirectory),
    join(homeDirectory, '.pi', 'agent', 'sessions'),
  )
})

test('sorts canonical Pi sessions by their last message timestamp', async () => {
  const { directory, workspace } = await fixture()
  const sessions = join(directory, 'project')
  await mkdir(sessions)
  await writeSession(
    join(sessions, 'older.jsonl'),
    `${workspace}${sep}`,
    'older',
    'Older session',
    undefined,
    '2026-07-19T11:00:00.000Z',
  )
  await writeSession(
    join(sessions, 'newer.jsonl'),
    workspace,
    'newer',
    'Newer session',
    'Renamed session',
  )
  const recent = await listRecentPiSessions(directory)
  assert.deepEqual(recent.map(({ id, name, cwd }) => ({ id, name, cwd })), [
    { id: 'older', name: 'Older session', cwd: workspace },
    { id: 'newer', name: 'Renamed session', cwd: workspace },
  ])
  assert.deepEqual(recent.map(({ sessionPath }) => sessionPath), [
    await realpath(join(sessions, 'older.jsonl')),
    await realpath(join(sessions, 'newer.jsonl')),
  ])
})

test('indexes a session whose first line exceeds the short header read', async () => {
  const { directory, workspace } = await fixture()
  const parent = '/project/' + 'a'.repeat(2048)
  await writeSession(
    join(directory, 'child.jsonl'),
    workspace,
    'child',
    'Child',
    undefined,
    undefined,
    parent,
  )
  const [child] = await listRecentPiSessions(directory)
  assert.equal(child.parentSessionPath, parent)
})

test('retains a child session parent path from the Pi header', async () => {
  const { directory, workspace } = await fixture()
  const parentPath = join(directory, 'parent.jsonl')
  const childPath = join(directory, 'child.jsonl')
  await writeSession(parentPath, workspace, 'parent', 'Parent session')
  await writeSession(
    childPath,
    workspace,
    'child',
    'Child session',
    undefined,
    undefined,
    parentPath,
  )

  const recent = await listRecentPiSessions(directory)
  const parent = recent.find((session) => session.id === 'parent')
  const child = recent.find((session) => session.id === 'child')

  assert.ok(parent)
  assert.ok(child)
  assert.equal(parent.parentSessionPath, undefined)
  assert.equal(child.parentSessionPath, await realpath(parentPath))
})

test('returns sessions from every workspace and omits stale cwd records', async () => {
  const { directory, workspace } = await fixture()
  const otherWorkspace = await mkdtemp(join(tmpdir(), 'pi-workspace-'))
  await Promise.all(
    Array.from({ length: 11 }, (_, index) =>
      writeSession(
        join(directory, `${index}.jsonl`),
        workspace,
        String(index),
        `Session ${index}`,
      )),
  )
  await writeSession(join(directory, 'other.jsonl'), otherWorkspace, 'other', 'Other session')
  await writeSession(join(directory, 'stale.jsonl'), join(directory, 'missing'), 'stale', 'Stale')
  const recent = await listRecentPiSessions(directory)
  assert.equal(recent.length, 12)
  assert.deepEqual(
    new Set(recent.map(({ cwd }) => cwd)),
    new Set([workspace, otherWorkspace]),
  )
})

test('applies the recent-session limit independently to each workspace', async () => {
  const { directory, workspace } = await fixture()
  const otherWorkspace = await mkdtemp(join(tmpdir(), 'pi-workspace-'))
  const baseMtime = Date.now() - 1_000_000
  for (
    const [cwd, prefix, total, mtimeOffset] of [
      [workspace, 'first', 31, 0],
      [otherWorkspace, 'second', 100, 31],
    ] as const
  ) {
    for (let index = 0; index < total; index += 1) {
      const id = prefix + '-' + index
      const path = join(directory, id + '.jsonl')
      await writeSession(path, cwd, id, 'Session ' + id)
      const mtime = new Date(baseMtime + (mtimeOffset + index) * 1_000)
      await utimes(path, mtime, mtime)
    }
  }

  const recent = await listRecentPiSessions(directory)
  const workspaceCounts = recent.reduce((counts, session) => {
    counts.set(session.cwd, (counts.get(session.cwd) ?? 0) + 1)
    return counts
  }, new Map<string, number>())
  assert.equal(recent.length, 60)
  assert.equal(workspaceCounts.size, 2)
  assert.equal(workspaceCounts.get(workspace), 30)
  assert.equal(workspaceCounts.get(otherWorkspace), 30)
})

test('uses the first non-command user prompt and hides sessions without messages', async () => {
  const { directory, workspace } = await fixture()
  await writeFile(
    join(directory, 'unnamed.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'unnamed',
        timestamp: '2026-07-19T10:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: '/agent' } }),
      JSON.stringify({
        type: 'message',
        message: { role: 'user', content: 'One two three four five six seven eight nine' },
      }),
    ]
      .join('\n'),
  )
  await writeFile(
    join(directory, 'empty.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'empty',
        timestamp: '2026-07-19T10:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({ type: 'session_info', name: 'New session' }),
    ]
      .join('\n'),
  )
  const recent = await listRecentPiSessions(directory)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].name, 'One two three four five six seven eight…')
})

test('reads the newest entry of a large session file even when it exceeds one tail chunk', async () => {
  const { directory, workspace } = await fixture()
  // Middle history large enough that the head+tail path is taken and real bytes are skipped.
  const padding = JSON.stringify({
    type: 'message',
    timestamp: '2026-07-19T10:00:00.000Z',
    message: { role: 'assistant', content: 'x'.repeat(150 * 1024) },
  })
  // The final record is larger than one 64 KiB tail chunk: the backward scan must keep going
  // past the first chunk to capture its start, otherwise the newest entry would be dropped.
  const finalEntry = JSON.stringify({
    type: 'message',
    timestamp: '2026-07-19T11:00:00.000Z',
    message: { role: 'user', content: 'y'.repeat(70 * 1024) },
  })
  await writeFile(
    join(directory, 'big.jsonl'),
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: 'big',
        timestamp: '2026-07-19T09:00:00.000Z',
        cwd: workspace,
      }),
      JSON.stringify({ type: 'session_info', name: 'Big session' }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-07-19T09:00:00.000Z',
        message: { role: 'user', content: 'first prompt' },
      }),
      padding,
      finalEntry,
    ]
      .join('\n') + '\n',
  )
  const recent = await listRecentPiSessions(directory)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].name, 'Big session')
  // updatedAt reflects the final entry's timestamp; if it were ignored, this would fall back to 09:00.
  assert.equal(recent[0].updatedAt, Date.parse('2026-07-19T11:00:00.000Z'))
})

test('rereads a session whose name changed after it was listed', async () => {
  const { directory, workspace } = await fixture()
  const path = join(directory, 'live.jsonl')
  await writeSession(path, workspace, 'live', 'First name')
  assert.equal((await listRecentPiSessions(directory))[0].name, 'First name')

  await appendFile(path, `\n${JSON.stringify({ type: 'session_info', name: 'Renamed' })}\n`)

  const [renamed] = await listRecentPiSessions(directory)
  assert.equal(renamed.name, 'Renamed')
})

test('finds a title and first prompt behind large early entries in a long session', async () => {
  const { directory, workspace } = await fixture()
  await writeFile(
    join(directory, 'agent.jsonl'),
    [
      headerEntry('agent', workspace),
      // Agent system prompts easily exceed the head budget, pushing the first user message,
      // the title and their session_info entry far past the first 64 KiB of the file.
      JSON.stringify({
        type: 'custom',
        customType: 'nerisma-agents/system-prompt',
        data: { prompt: 'p'.repeat(100 * 1024) },
      }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: 'first prompt' } }),
      JSON.stringify({ type: 'session_info', name: 'Titre caché derrière le prompt système' }),
      bigAssistantEntry(150 * 1024),
      finalUserEntry('2026-07-19T11:00:00.000Z', 70 * 1024),
    ]
      .join('\n') + '\n',
  )

  const [session] = await listRecentPiSessions(directory)
  assert.equal(session.name, 'Titre caché derrière le prompt système')
  assert.equal(session.updatedAt, Date.parse('2026-07-19T11:00:00.000Z'))
})

test('keeps a rename that sits in the middle of a long session', async () => {
  const { directory, workspace } = await fixture()
  await writeFile(
    join(directory, 'renamed.jsonl'),
    [
      headerEntry('renamed', workspace),
      JSON.stringify({ type: 'session_info', name: 'Titre initial' }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: 'first prompt' } }),
      bigAssistantEntry(150 * 1024),
      JSON.stringify({ type: 'session_info', name: 'Titre renommé au milieu' }),
      bigAssistantEntry(150 * 1024),
      finalUserEntry('2026-07-19T11:00:00.000Z'),
    ]
      .join('\n') + '\n',
  )

  const [session] = await listRecentPiSessions(directory)
  assert.equal(session.name, 'Titre renommé au milieu')
})

test('falls back to the first prompt of a long untitled session', async () => {
  const { directory, workspace } = await fixture()
  await writeFile(
    join(directory, 'untitled.jsonl'),
    [
      headerEntry('untitled', workspace),
      JSON.stringify({
        type: 'custom',
        customType: 'nerisma-agents/system-prompt',
        data: { prompt: 'p'.repeat(100 * 1024) },
      }),
      JSON.stringify({
        type: 'message',
        message: { role: 'user', content: 'One two three four five six seven eight nine' },
      }),
      bigAssistantEntry(150 * 1024),
      finalUserEntry('2026-07-19T11:00:00.000Z'),
    ]
      .join('\n') + '\n',
  )

  const [session] = await listRecentPiSessions(directory)
  assert.equal(session.name, 'One two three four five six seven eight…')
})

function headerEntry(id: string, cwd: string): string {
  return JSON.stringify({
    type: 'session',
    version: 3,
    id,
    timestamp: '2026-07-19T09:00:00.000Z',
    cwd,
  })
}

function bigAssistantEntry(size: number): string {
  return JSON.stringify({
    type: 'message',
    timestamp: '2026-07-19T10:00:00.000Z',
    message: { role: 'assistant', content: 'x'.repeat(size) },
  })
}

function finalUserEntry(timestamp: string, size = 0): string {
  return JSON.stringify({
    type: 'message',
    timestamp,
    message: {
      role: 'user',
      content: size > 0 ? 'y'.repeat(size) : 'last prompt',
    },
  })
}

async function writeSession(
  path: string,
  cwd: string,
  id: string,
  name: string,
  renamedName?: string,
  lastMessageTimestamp?: string,
  parentSession?: string,
): Promise<void> {
  const timestamp = id === 'newer' ? '2026-07-19T10:00:00.000Z' : '2026-07-19T09:00:00.000Z'
  await writeFile(
    path,
    [
      JSON.stringify({
        type: 'session',
        version: 3,
        id,
        timestamp,
        cwd,
        ...(parentSession ? { parentSession } : {}),
      }),
      JSON.stringify({ type: 'session_info', name }),
      JSON.stringify({
        type: 'message',
        timestamp: lastMessageTimestamp ?? timestamp,
        message: { role: 'user', content: name },
      }),
      ...(renamedName ? [JSON.stringify({ type: 'session_info', name: renamedName })] : []),
    ]
      .join('\n'),
  )
}

test('reports pending work from the newest session entry', async () => {
  const { directory, workspace } = await fixture()
  const header = (id: string): string =>
    JSON.stringify({
      type: 'session',
      version: 3,
      id,
      timestamp: '2026-07-19T10:00:00.000Z',
      cwd: workspace,
    })
  const entry = (id: string, message: unknown): string =>
    JSON.stringify({
      type: 'message',
      id,
      parentId: null,
      timestamp: '2026-07-19T10:00:01.000Z',
      message,
    })
  const files: Record<string, unknown[]> = {
    answered: [
      { role: 'user', content: 'question' },
      { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    ],
    awaiting: [{ role: 'user', content: 'question' }],
    tooling: [{ role: 'assistant', content: [{ type: 'toolCall', id: 'call' }] }],
    result: [{ role: 'toolResult', toolCallId: 'call', content: 'output' }],
  }

  await Promise.all(
    Object.entries(files).map(([name, messages]) =>
      writeFile(
        join(directory, `${name}.jsonl`),
        [header(name), ...messages.map((message, index) => entry(String(index), message))].join(
          '\n',
        ),
      )
    ),
  )

  const recent = await listRecentPiSessions(directory)
  const pending = Object.fromEntries(
    recent.map((session) => [session.id, session.pendingWork]),
  )

  assert.equal(pending.answered, false)
  assert.equal(pending.awaiting, true)
  assert.equal(pending.tooling, true)
  assert.equal(pending.result, true)
})
