import assert from 'node:assert/strict'
import test from 'node:test'
import type { RecentSession, SessionSummary } from '../shared/types.ts'
import {
  defaultCollapsedWorkspacePaths,
  filterWorkspaceGroups,
  pinWorkspaceGroups,
  sessionTreeContains,
  sidebarSessionRows,
  type WorkspaceSessionNode,
  workspaceGroups,
  workspaceName,
  workspaceSectionView,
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

interface TreeShape {
  children: TreeShape[]
  id: string
}

function treeShape(nodes: readonly WorkspaceSessionNode[]): TreeShape[] {
  return nodes.map(({ id, children }) => ({ id, children: treeShape(children) }))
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

test('matches loaded session titles case-insensitively and keeps required parents', () => {
  const parent = { ...session('/active', 'parent', 100), name: 'Deploy checklist' }
  const child = { ...session('/active', 'child', 300, parent.sessionPath), name: 'Review tests' }
  const grandchild = {
    ...session('/active', 'grandchild', 350, child.sessionPath),
    name: 'Review tests follow-up',
  }
  const sibling = {
    ...session('/active', 'sibling', 200, parent.sessionPath),
    name: 'Unrelated work',
  }
  const other = { ...session('/other', 'other', 400), name: 'Nothing to see' }
  const groups = workspaceGroups([parent, child, grandchild, sibling, other], [], [], [])
  const before = structuredClone(groups)

  const results = filterWorkspaceGroups(groups, '  REVIEW ')

  assert.deepEqual(results.map(({ path, matchedBy }) => ({ path, matchedBy })), [
    { path: '/active', matchedBy: 'session' },
  ])
  assert.deepEqual(results[0].sessions.map(({ id }) => id), ['grandchild', 'child'])
  assert.deepEqual(treeShape(results[0].sessionTree), [
    {
      id: 'parent',
      children: [{ id: 'child', children: [{ id: 'grandchild', children: [] }] }],
    },
  ])
  assert.deepEqual(groups, before, 'filtering never mutates the application groups')
})

test('a matching parent title keeps only its matching descendants', () => {
  const parent = { ...session('/active', 'parent', 100), name: 'Deploy checklist' }
  const child = {
    ...session('/active', 'child', 200, parent.sessionPath),
    name: 'Review tests',
  }
  const notes = {
    ...session('/active', 'notes', 300, parent.sessionPath),
    name: 'Deploy notes',
  }
  const groups = workspaceGroups([parent, child, notes], [], [], [])

  const [result] = filterWorkspaceGroups(groups, 'DEPLOY')

  assert.equal(result.matchedBy, 'session')
  assert.deepEqual(result.sessions.map(({ id }) => id), ['notes', 'parent'])
  assert.deepEqual(treeShape(result.sessionTree), [
    { id: 'parent', children: [{ id: 'notes', children: [] }] },
  ])
})

test('ranks workspace matches before session-title matches without reordering each rank', () => {
  const groups = workspaceGroups(
    [
      session('/workspaces/alpha-tools', 'prefix', 500),
      session('/workspaces/my-alpha-app', 'contains', 400),
      { ...session('/workspaces/zeta', 'title-a', 300), name: 'Alpha notes' },
      { ...session('/workspaces/omega', 'title-b', 200), name: 'Alpha archive' },
    ],
    [],
    [],
    [],
  )

  assert.deepEqual(
    filterWorkspaceGroups(groups, 'ALPHA').map(({ name, matchedBy, sessions }) => ({
      name,
      matchedBy,
      sessions: sessions.map(({ id }) => id),
    })),
    [
      { name: 'alpha-tools', matchedBy: 'workspace', sessions: ['prefix'] },
      { name: 'my-alpha-app', matchedBy: 'workspace', sessions: ['contains'] },
      { name: 'zeta', matchedBy: 'session', sessions: ['title-a'] },
      { name: 'omega', matchedBy: 'session', sessions: ['title-b'] },
    ],
  )
})

test('orders pinned workspaces first while keeping relative order and the input intact', () => {
  const groups = workspaceGroups(
    [
      session('/a', 'a', 500),
      session('/b', 'b', 400),
      session('/c', 'c', 300),
      session('/d', 'd', 200),
    ],
    [],
    [],
    [],
  )
  const before = structuredClone(groups)

  const arranged = pinWorkspaceGroups(groups, new Set(['/c', '/a']), new Set())

  assert.deepEqual(arranged.map(({ path }) => path), ['/a', '/c', '/b', '/d'])
  assert.deepEqual(groups, before)
  assert.deepEqual(
    pinWorkspaceGroups(groups, new Set(), new Set()).map(({ path }) => path),
    groups.map(({ path }) => path),
  )
})

test('pins sibling sessions first without moving children out of their tree', () => {
  const rootOne = session('/active', 'root-one', 500)
  const rootTwo = session('/active', 'root-two', 400)
  const rootThree = session('/active', 'root-three', 300)
  const childOne = session('/active', 'child-one', 250, rootOne.sessionPath)
  const childTwo = session('/active', 'child-two', 200, rootOne.sessionPath)
  const grandchildOne = session('/active', 'grandchild-one', 150, childOne.sessionPath)
  const grandchildTwo = session('/active', 'grandchild-two', 100, childOne.sessionPath)
  const groups = workspaceGroups(
    [rootOne, rootTwo, rootThree, childOne, childTwo, grandchildOne, grandchildTwo],
    [],
    [],
    [],
  )
  const before = structuredClone(groups)
  const arranged = pinWorkspaceGroups(
    groups,
    new Set(['/active']),
    new Set([rootThree.sessionPath, childTwo.sessionPath, grandchildTwo.sessionPath]),
  )

  assert.deepEqual(treeShape(arranged[0].sessionTree), [
    { id: 'root-three', children: [] },
    {
      id: 'root-one',
      children: [
        { id: 'child-two', children: [] },
        {
          id: 'child-one',
          children: [
            { id: 'grandchild-two', children: [] },
            { id: 'grandchild-one', children: [] },
          ],
        },
      ],
    },
    { id: 'root-two', children: [] },
  ])
  assert.deepEqual(
    arranged[0].sessions.map(({ id }) => id),
    [
      'root-one',
      'root-two',
      'root-three',
      'child-one',
      'child-two',
      'grandchild-one',
      'grandchild-two',
    ],
    'the flat section list keeps its original activity order',
  )
  assert.deepEqual(groups, before, 'the application groups stay in their original order')
})

test('keeps search relevance while pinning sections inside the same rank', () => {
  const groups = workspaceGroups(
    [
      session('/workspaces/alpha-dev', 'prefix', 100),
      session('/workspaces/my-alpha-one', 'one', 500),
      session('/workspaces/my-alpha-two', 'two', 400),
    ],
    [],
    [],
    [],
  )
  const arranged = pinWorkspaceGroups(
    groups,
    new Set(['/workspaces/my-alpha-two']),
    new Set(),
  )

  assert.deepEqual(
    filterWorkspaceGroups(arranged, 'alpha').map(({ path }) => path),
    ['/workspaces/alpha-dev', '/workspaces/my-alpha-two', '/workspaces/my-alpha-one'],
  )
})

test('reveals title matches through collapse, pagination, and folded children', () => {
  const roots = [
    session('/active', 'root-one', 600),
    session('/active', 'root-two', 500),
    session('/active', 'root-three', 400),
    session('/active', 'root-four', 300),
    session('/active', 'root-five', 200),
  ]
  const hiddenChild = {
    ...session('/active', 'child', 100, roots[4].sessionPath),
    name: 'Needle result',
  }
  const groups = workspaceGroups([...roots, hiddenChild], [], [], [])
  const collapsed = new Set(['/active'])
  const expanded = new Set<string>()

  const [titleResult] = filterWorkspaceGroups(groups, 'needle')
  const titleView = workspaceSectionView(titleResult, collapsed, expanded)
  assert.equal(titleView.collapsed, false, 'title matches open a collapsed section temporarily')
  assert.equal(titleView.expanded, true)
  assert.equal(titleView.revealChildren, true)
  assert.deepEqual(treeShape(titleView.visibleSessions), [
    {
      id: 'root-five',
      children: [{ id: 'child', children: [] }],
    },
  ])
  assert.equal(titleView.hiddenSessionCount, 0, 'pagination never hides a title match')
  assert.deepEqual([...collapsed], ['/active'], 'search does not rewrite the collapse state')
  assert.deepEqual([...expanded], [])

  const [cleared] = filterWorkspaceGroups(groups, '')
  const restoredView = workspaceSectionView(cleared, collapsed, expanded)
  assert.equal(restoredView.collapsed, true, 'clearing the query restores the previous layout')
  assert.equal(restoredView.expanded, false)
  assert.equal(restoredView.revealChildren, false)
  assert.deepEqual(restoredView.visibleSessions.map(({ id }) => id), [
    'root-one',
    'root-two',
    'root-three',
    'root-four',
  ])
  assert.equal(restoredView.hiddenSessionCount, 1)
})

test('keeps workspace matches in their small mode and respects expansion', () => {
  const rows = Array.from(
    { length: 5 },
    (_, index) => session('/workspaces/needle-app', `s${index}`, 500 - index * 100),
  )
  const groups = workspaceGroups(rows, [], [], [])
  const groupPath = groups[0].path
  const [workspaceResult] = filterWorkspaceGroups(groups, 'needle')

  const smallView = workspaceSectionView(
    workspaceResult,
    new Set([groupPath]),
    new Set(),
  )
  assert.equal(smallView.collapsed, true)
  assert.equal(smallView.expanded, false)
  assert.equal(smallView.revealChildren, false)
  assert.equal(smallView.visibleSessions.length, visibleWorkspaceSessionCount)
  assert.equal(smallView.hiddenSessionCount, 1)

  const expandedView = workspaceSectionView(
    workspaceResult,
    new Set([groupPath]),
    new Set([groupPath]),
  )
  assert.equal(expandedView.collapsed, true)
  assert.equal(expandedView.expanded, true)
  assert.equal(expandedView.visibleSessions.length, 5)
  assert.equal(expandedView.hiddenSessionCount, 0)
})
