import assert from 'node:assert/strict'
import test from 'node:test'
import type { RecentSession, SessionSummary } from '../shared/types.ts'
import {
  defaultCollapsedWorkspacePaths,
  filterWorkspaceGroups,
  sessionTreeContains,
  sidebarSessionRows,
  workspaceGroups,
  workspaceName,
} from '../src/features/workspace/workspace-groups.ts'
import { visibleWorkspaceSessionCount } from '../src/features/workspace/workspace-sidebar.ts'

function session(
  cwd: string,
  id: string,
  updatedAt: number,
  parentSessionPath?: string,
): RecentSession {
  return {
    id,
    cwd,
    name: `Session ${id}`,
    sessionPath: `/sessions/${id}.jsonl`,
    ...(parentSessionPath ? { parentSessionPath } : {}),
    updatedAt,
  }
}

function liveSession(
  id: string,
  cwd: string,
  sessionPath: string,
  status: SessionSummary['status'] = 'idle',
): SessionSummary {
  return {
    id,
    cwd,
    name: id,
    sessionPath,
    status,
    pendingUi: [],
  }
}

test('groups sessions by workspace with the newest activity first', () => {
  const groups = workspaceGroups(
    [
      session('/old', 'old', 100),
      session('/recent', 'recent', 500),
      session('/old', 'old-2', 300),
    ],
    [],
    [],
    [],
  )

  assert.deepEqual(groups.map(({ path, latestActivity }) => ({ path, latestActivity })), [
    { path: '/recent', latestActivity: 500 },
    { path: '/old', latestActivity: 300 },
  ])
  assert.deepEqual(groups[1].sessions.map(({ id }) => id), ['old-2', 'old'])
})

test('nests child sessions beneath their parent and keeps orphaned children visible', () => {
  const parent = session('/active', 'parent', 100)
  const groups = workspaceGroups(
    [
      session('/active', 'child', 300, parent.sessionPath),
      parent,
      session('/active', 'sibling', 200, parent.sessionPath),
      session('/active', 'orphan', 150, '/sessions/missing-parent.jsonl'),
    ],
    [],
    [],
    [],
  )

  assert.deepEqual(groups[0].sessionTree.map(({ id }) => id), ['orphan', 'parent'])
  assert.deepEqual(groups[0].sessionTree[1].children.map(({ id }) => id), ['child', 'sibling'])
  assert.equal(groups[0].sessions.length, 4)
})

test('keeps the subtree of a selected delegated session reachable', () => {
  const parent = session('/active', 'parent', 100)
  const child = session('/active', 'child', 300, parent.sessionPath)
  const grandchild = session('/active', 'grandchild', 400, child.sessionPath)
  const sibling = session('/active', 'sibling', 200, parent.sessionPath)
  const [node] = workspaceGroups([parent, child, grandchild, sibling], [], [], [])[0].sessionTree

  assert.equal(sessionTreeContains(node, parent.sessionPath), true, 'the node itself')
  assert.equal(sessionTreeContains(node, child.sessionPath), true, 'a direct child')
  assert.equal(
    sessionTreeContains(node, grandchild.sessionPath),
    true,
    'a nested delegated session',
  )
  const childNode = node.children.find((candidate) => candidate.id === 'child')
  assert.ok(childNode)
  assert.equal(
    sessionTreeContains(childNode, sibling.sessionPath),
    false,
    'a sibling subtree stays out',
  )
  assert.equal(sessionTreeContains(node, '/sessions/missing.jsonl'), false)
})

test('keeps explicitly added workspaces without sessions after active ones', () => {
  const groups = workspaceGroups(
    [session('/active', 'active', 100)],
    [],
    [],
    ['/empty', '/active'],
  )

  assert.deepEqual(groups.map(({ path }) => path), ['/active', '/empty'])
  assert.deepEqual(groups[1].sessions, [])
  assert.equal(groups[1].latestActivity, 0)
})

test('keeps a sent session visible until persistence returns it', () => {
  const pending = session('/active', 'pending', 200)
  const persisted = session('/active', 'persisted', 100)

  assert.deepEqual(
    workspaceGroups([persisted], [pending], [], []).map(({ sessions }) =>
      sessions.map(({ id }) => id)
    ),
    [['pending', 'persisted']],
  )
  assert.deepEqual(
    workspaceGroups([persisted, pending], [pending], [], []).flatMap(({ sessions }) =>
      sessions.map(({ id }) => id)
    ),
    ['pending', 'persisted'],
  )
})

test('keeps a freshly started live session inside its section visible rows', () => {
  const persisted = [
    session('/active', 'a', 500),
    session('/active', 'b', 400),
    session('/active', 'c', 300),
    session('/active', 'd', 200),
    session('/active', 'e', 100),
  ]
  const groups = workspaceGroups(
    persisted,
    [],
    [liveSession('fresh', '/active', '/sessions/fresh.jsonl')],
    [],
  )

  // The section reveals its hidden history for a selected session below that window.
  assert.deepEqual(
    groups[0].sessions.slice(0, visibleWorkspaceSessionCount).map(({ id }) => id),
    ['fresh', 'a', 'b', 'c'],
  )
  assert.equal(groups[0].latestActivity, 500)
})

test('names sections after their folder and qualifies shared basenames', () => {
  const paths = ['/home/ana/dev/app', '/home/ana/tools/app', '/home/ana/dev/pi']
  assert.equal(workspaceName('/home/ana/dev/pi', paths), 'pi')
  assert.equal(workspaceName('/home/ana/dev/app', paths), 'dev/app')
  assert.equal(workspaceName('/home/ana/tools/app', paths), 'tools/app')
})

test('falls back to the full path when parent folders also collide', () => {
  const paths = ['/one/dev/app', '/two/dev/app']
  assert.equal(workspaceName('/one/dev/app', paths), '/one/dev/app')
  assert.equal(workspaceName('/two/dev/app', paths), '/two/dev/app')
})

test('reads Windows workspaces with either separator', () => {
  const paths = ['C:\\dev\\app', 'D:\\dev\\app']
  assert.equal(workspaceName('C:\\dev\\app', paths), 'C:\\dev\\app')
  assert.equal(workspaceName('C:\\dev\\app\\', ['C:\\dev\\app\\']), 'app')
})

test('deduplicates sessions and ignores empty workspace paths', () => {
  const rows = sidebarSessionRows([session('/active', 'a', 1)], [session('/active', 'b', 2)])
  assert.deepEqual(rows.map(({ id }) => id), ['b', 'a'])
  assert.deepEqual(workspaceGroups(rows, [], [], ['']).map(({ path }) => path), ['/active'])
})

test('includes live sessions that have no persisted history and deduplicates persisted rows', () => {
  const persisted = session('/active', 'persisted', 100)
  const groups = workspaceGroups(
    [persisted],
    [],
    [
      liveSession('persisted-live-id', '/active', persisted.sessionPath),
      liveSession('live-only', '/empty', '/sessions/live-only.jsonl'),
      liveSession('exited-only', '/stale', '/sessions/exited-only.jsonl', 'exited'),
    ],
    [],
  )

  assert.deepEqual(groups.map(({ path, latestActivity }) => ({ path, latestActivity })), [
    { path: '/active', latestActivity: 100 },
    { path: '/empty', latestActivity: 0 },
  ])
  assert.deepEqual(groups[0].sessions.map(({ id }) => id), ['persisted'])
  assert.deepEqual(groups[1].sessions.map(({ id }) => id), ['live-only'])
})

test('collapses every section beyond the most recent ones on a fresh launch', () => {
  const groups = workspaceGroups(
    [
      session('/first', 'first', 500),
      session('/second', 'second', 400),
      session('/third', 'third', 300),
      session('/fourth', 'fourth', 200),
      session('/fifth', 'fifth', 100),
    ],
    [],
    [],
    [],
  )

  assert.deepEqual([...defaultCollapsedWorkspacePaths(groups)], ['/fourth', '/fifth'])
  assert.deepEqual([...defaultCollapsedWorkspacePaths(groups, 1)], [
    '/second',
    '/third',
    '/fourth',
    '/fifth',
  ])
  assert.deepEqual(
    [...defaultCollapsedWorkspacePaths(groups.slice(0, 2))],
    [],
    'a short history stays fully unfolded',
  )
})

test('filters sections by name or path and ranks name prefixes first', () => {
  const groups = workspaceGroups(
    [
      session('/home/dev/pi-livecraft', 'a', 500),
      session('/home/dev/pi-livecraft', 'b', 400),
      session('/home/dev/markdown-notes', 'c', 300),
      session('/home/dev/livecraft-ui-kit', 'd', 200),
    ],
    [],
    [],
    [],
  )

  assert.deepEqual(
    filterWorkspaceGroups(groups, '  LIVECRAFT ').map(({ name, sessions }) => ({
      name,
      sessions: sessions.map(({ id }) => id),
    })),
    [
      { name: 'livecraft-ui-kit', sessions: ['d'] },
      { name: 'pi-livecraft', sessions: ['a', 'b'] },
    ],
    'a name prefix ranks above a name that only contains the query, sessions intact',
  )
  assert.deepEqual(filterWorkspaceGroups(groups, 'dev/markdown').map(({ name }) => name), [
    'markdown-notes',
  ])
  assert.deepEqual(
    filterWorkspaceGroups(groups, '').map(({ path }) => path),
    groups.map(({ path }) => path),
    'an empty query keeps every section in order',
  )
  assert.deepEqual(filterWorkspaceGroups(groups, 'missing'), [])
})
