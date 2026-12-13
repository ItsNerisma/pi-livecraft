import type { TodoItem } from '../../../shared/types.ts'
import { getTodos } from '../../api.ts'

interface TodoCacheEntry {
  cwd: string
  todos?: TodoItem[]
  request?: Promise<TodoItem[]>
}

let active: TodoCacheEntry | undefined

/** Shares one workspace todo request between the rail badge and the mounted widget. */
export function loadTodos(cwd: string, force = false): Promise<TodoItem[]> {
  const current = active?.cwd === cwd ? active : undefined
  if (!force && current?.todos) return Promise.resolve(current.todos)
  if (!force && current?.request) return current.request

  const request = getTodos(cwd)
    .then((todos) => {
      // A newer read, a workspace switch or a save supersedes this request.
      if (active?.request === request) active = { cwd, todos }
      return todos
    })
    .finally(() => {
      if (active?.request === request) active = { cwd, todos: active.todos }
    })
  active = { cwd, todos: current?.todos, request }
  return request
}

/** Updates the shared snapshot after a successful todo write. */
export function cacheTodos(cwd: string, todos: TodoItem[]): void {
  if (active?.cwd === cwd) active = { cwd, todos }
}
