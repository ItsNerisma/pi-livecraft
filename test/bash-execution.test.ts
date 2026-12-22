import assert from 'node:assert/strict'
import test from 'node:test'
import { activeSessionMessages } from '../server/session-snapshot.ts'
import {
  bashCommand,
  bashOutput,
  runConversationBash,
} from '../src/features/conversation/bash-execution.ts'
import { isVisibleConversationMessage } from '../src/features/conversation/message-display.ts'

test('offers only complete shell blocks and preserves the script before highlighting', () => {
  const command = '  echo "$HOME"\nprintf "a & b"\n'
  for (const tag of ['bash', 'SH', 'shell']) {
    assert.equal(bashCommand(tag, `${command}\n`, `~~~${tag}\n${command}\n~~~`), command)
  }
  assert.equal(bashCommand('bash', 'ls\n', '```bash\nls\n```'), 'ls')
  for (const tag of ['zsh', 'console', 'text', '']) {
    assert.equal(bashCommand(tag, 'ls\n', `\`\`\`${tag}\nls\n\`\`\``), undefined)
  }
  assert.equal(bashCommand('bash', '  \n', '```bash\n  \n```'), undefined)
  assert.equal(bashCommand('bash', 'echo ```\n', '```bash\necho ```'), undefined)
  assert.equal(bashCommand('bash', 'ls\n```\n', '````bash\nls\n```'), undefined)
})

test('shows native Bash entries even for silent commands and reports failed exits', () => {
  const message = { role: 'bashExecution', command: 'false', output: '', exitCode: 1 }
  const [entry] = activeSessionMessages(
    [{ type: 'message', id: 'run', parentId: null, message }],
    'run',
  )
  assert.ok(isVisibleConversationMessage(entry))
  assert.equal(bashOutput(entry), 'Command exited with code 1.')
  assert.equal(bashOutput({ ...entry, cancelled: true }), 'Command cancelled.')
  assert.equal(bashOutput({ ...entry, exitCode: 0, output: '**raw**' }), '**raw**')
})

test('waits for Bash in the same session and starts one turn without pasting output', async (t) => {
  const requests: { url: string; body: Record<string, unknown> }[] = []
  const result = Response.json({ success: true, data: { output: 'terminal output', exitCode: 1 } })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init.body)) })
    return requests.length === 1 ? result : Response.json({ success: true })
  })
  const pending = runConversationBash('original', 'exit 1')
  const url = '/api/sessions/original/commands'
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0], { url, body: { type: 'bash', command: 'exit 1' } })
  await pending
  assert.equal(requests.length, 2)
  assert.equal(requests[1].url, url)
  assert.equal(requests[1].body.type, 'prompt')
  assert.doesNotMatch(String(requests[1].body.message), /terminal output/)
})

test('does not start a turn after cancellation or an RPC failure', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => Response.json({ data: { cancelled: true } }),
  )
  await runConversationBash('session', 'sleep 10')
  assert.equal(fetch.mock.callCount(), 1)
  fetch.mock.mockImplementation(async () => Response.json({ error: 'Offline' }, { status: 503 }))
  await assert.rejects(runConversationBash('session', 'ls'), /Offline/)
  assert.equal(fetch.mock.callCount(), 2)
})
