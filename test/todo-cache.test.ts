import assert from 'node:assert/strict'
import test from 'node:test'
import { cacheTodos, loadTodos } from '../src/features/todo/todo-cache.ts'

test('shares the active todo request and ignores superseded reads and saves', async (t) => {
  const requests: Array<(response: Response) => void> = []
  t.mock.method(
    globalThis,
    'fetch',
    () => new Promise<Response>((resolve) => requests.push(resolve)),
  )

  const first = loadTodos('/first')
  assert.equal(loadTodos('/first'), first)
  const second = loadTodos('/second')
  requests[1](Response.json([{ text: 'second' }]))
  const current = await second
  requests[0](Response.json([{ text: 'old' }]))
  await first
  cacheTodos('/first', [])
  assert.equal(await loadTodos('/second'), current)

  const reopened = loadTodos('/first')
  assert.equal(requests.length, 3)
  cacheTodos('/first', [])
  requests[2](Response.json([{ text: 'before save' }]))
  await reopened
  assert.deepEqual(await loadTodos('/first'), [])
})
