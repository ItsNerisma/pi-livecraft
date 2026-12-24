import assert from 'node:assert/strict'
import test from 'node:test'
import type { RecentSession, SessionSummary } from '../shared/types.ts'
import { performanceReport } from '../src/features/notifications/performance-report.ts'
import { readLayout, saveLayout } from '../src/features/workspace/layout-profile.ts'
import { messageExcerpt, sessionEntries } from '../src/features/workspace/session-finder.ts'
import {
  recordVisit,
  trailTarget,
  type SessionTrail,
} from '../src/features/workspace/session-navigation.ts'
import { watchSessionHistory } from '../src/features/workspace/session-watch.ts'
import { workspaceGroups } from '../src/features/workspace/workspace-groups.ts'

function row(id: string): RecentSession {
  return { id, name: id, cwd: '/repo', sessionPath: `/${id}`, updatedAt: Date.now() }
}

const live: SessionSummary[] = [
  { ...row('a'), status: 'running', pendingUi: [] },
  { ...row('b'), status: 'idle', pendingUi: [] },
  { ...row('c'), status: 'idle', pendingUi: [{ method: 'confirm', id: '1', title: 'Continue?' }] },
  { ...row('d'), status: 'idle', pendingUi: [] },
]

test('history skips missing targets, ignores transient selections, revisits and branches', () => {
  let trail: SessionTrail = { paths: [], index: -1 }
  for (const path of ['/a', '/missing', '/b', '', '/b']) trail = recordVisit(trail, path)
  const rows = new Map([['/a', row('a')], ['/b', row('b')]])
  const back = trailTarget(trail, -1, rows)
  assert.equal(back?.index, 0)
  trail = recordVisit(trail, '/a', back?.index)
  assert.equal(trailTarget(trail, 1, rows)?.row.id, 'b')
  trail = recordVisit(trail, '/c')
  assert.deepEqual(trail.paths, ['/a', '/c'])
  assert.equal(trailTarget(trail, 1, rows), undefined)
  for (let i = 0; i < 70; i++) trail = recordVisit(trail, String(i))
  assert.equal(trail.paths.length, 50)
  assert.equal(trail.index, 49)
})

test('activity prioritizes questions and unseen completions without any agent metadata', () => {
  const groups = workspaceGroups(live.map(s => row(s.id)), [], live, [])
  const entries = sessionEntries(groups, live, 'a', new Set(), new Set(['/b']), true)
  assert.deepEqual(entries.map(e => e.label), ['Needs input', 'Completed', 'Working'])
  assert.equal(sessionEntries(groups, live, 'a', new Set(), new Set(), false).length, 4)
})

test('a nested session stays read-only and no longer appears as active after settling', () => {
  const child = { ...row('child'), pendingWork: true, parentSessionPath: '/a' }
  const activity = () =>
    sessionEntries(
      workspaceGroups([row('a'), child], [], [], []),
      [],
      '',
      new Set(),
      new Set(),
      true,
    )
  assert.match(activity()[0].detail, /Read-only/)
  child.pendingWork = false
  assert.equal(activity().length, 0)
})

test('content search keeps just the latest bounded visible answer or prompt, not tool output or reasoning', () => {
  const messages = [
    { role: 'user', content: 'early TEST' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Latest Test ' + 'x'.repeat(1000) }, {
        type: 'thinking',
        thinking: 'secret',
      }],
    },
    { role: 'toolResult', content: 'Test secret' },
  ]
  const result = messageExcerpt(messages, '  test  ')
  assert.ok(result?.startsWith('Latest Test') && result.length <= 132)
  assert.equal(messageExcerpt(messages, 'secret'), undefined)
  assert.equal(messageExcerpt(messages, ''), undefined)
})

test('a hidden tab suspends scanning, catches up once and never overlaps an in-flight read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const visibility = Object.assign(new EventTarget(), { hidden: true })
  let calls = 0
  let resolve!: () => void
  const stop = watchSessionHistory(() => {
    calls++
    return new Promise<void>(done => {
      resolve = done
    })
  }, visibility)
  t.mock.timers.tick(10000)
  assert.equal(calls, 0)
  visibility.hidden = false
  visibility.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(0)
  t.mock.timers.tick(10000)
  assert.equal(calls, 1)
  resolve()
  await Promise.resolve()
  t.mock.timers.tick(3000)
  assert.equal(calls, 2)
  stop()
  resolve()
  await Promise.resolve()
  t.mock.timers.tick(10000)
  assert.equal(calls, 2)
})

test('layout snapshots are opt-in, workspace scoped and defensive about malformed preferences', () => {
  const values = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  saveLayout(localStorage, '/a', { view: 'simple', widgets: ['todo', 'todo'] })
  assert.deepEqual(readLayout(localStorage, '/a'), { view: 'simple', widgets: ['todo'] })
  assert.equal(readLayout(localStorage, '/b'), undefined)
  for (const key of values.keys()) values.set(key, '{"view":"simple","widgets":["invalid"]}')
  assert.equal(readLayout(localStorage, '/a'), undefined)
  saveLayout(localStorage, '/a')
  assert.equal(values.size, 0)
})

test('diagnostics only aggregate local API bodies and omit every session identifier', () => {
  const names = [
    'http://localhost/api/sessions/private/snapshot',
    'http://localhost/api/sessions/transcript?path=private',
    'http://other/api/sessions/recent',
  ]
  const report = performanceReport(
    live,
    names.map(name => ({ name, duration: 20, encodedBodySize: 1024, decodedBodySize: 5000 })),
    'http://localhost',
  )
  assert.match(report, /Conversations : 1 · 1 → 5 Kio · 20 ms/)
  assert.match(report, /Transcriptions : 1/)
  assert.doesNotMatch(report, /private|localhost|other|Sessions : 1/)
})
