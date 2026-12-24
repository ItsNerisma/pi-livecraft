import assert from 'node:assert/strict'
import test from 'node:test'
import type { ConversationMessage, RecentSession, SessionTranscript } from '../shared/types.ts'
import {
  maxUsageSessions,
  scanRecentSessionsUsage,
  selectUsageSessions,
  usagePeriodStart,
  type UsageCounters,
  type UsageScanProgress,
} from '../src/features/usage/usage.ts'

function makeSession(
  sessionPath: string,
  overrides: Partial<RecentSession> = {},
): RecentSession {
  return {
    id: sessionPath,
    cwd: '/workspace/alpha',
    name: sessionPath.split('/').pop() ?? 'Session',
    sessionPath,
    updatedAt: 1_000,
    ...overrides,
  }
}

function transcript(
  sessionPath: string,
  messages: ConversationMessage[] = [],
): SessionTranscript {
  return { sessionPath, updatedAt: 1_000, meta: {}, messages }
}

function usage(
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
  cost: number,
) {
  return { input, output, cacheRead, cacheWrite, cost: { total: cost } }
}

function assistant(
  overrides: Record<string, unknown>,
): ConversationMessage {
  return {
    role: 'assistant',
    content: [],
    ...overrides,
  }
}

function toolCall(id: string, name = 'read', args: unknown = { path: 'a.ts' }) {
  return { type: 'toolCall', id, name, arguments: args }
}

function assertClose(actual: number, expected: number): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-12,
    `expected ${actual} to equal ${expected}`,
  )
}

function loaderFor(entries: Record<string, SessionTranscript | Error>) {
  const calls: string[] = []
  return {
    calls,
    load: async (sessionPath: string): Promise<SessionTranscript> => {
      calls.push(sessionPath)
      const entry = entries[sessionPath]
      if (entry instanceof Error) throw entry
      if (!entry) throw new Error(`Missing transcript for ${sessionPath}`)
      return entry
    },
  }
}

test('selects at most 30 recent unique sessions and reports truncation', async () => {
  const sessions: RecentSession[] = []
  for (let index = 0; index < 32; index += 1) {
    sessions.push(
      makeSession(`/sessions/s-${index}.jsonl`, {
        updatedAt: 1_000 + index,
        name: `Session ${index}`,
      }),
    )
  }
  sessions.push(
    makeSession('/sessions/s-31.jsonl', {
      updatedAt: 10,
      name: 'Older duplicate entry',
    }),
  )
  const selection = selectUsageSessions(sessions)
  assert.equal(selection.provided, 33)
  assert.equal(selection.unique, 32)
  assert.equal(selection.selected.length, maxUsageSessions)
  assert.equal(selection.truncated, true)
  assert.equal(selection.selected[0]?.sessionPath, '/sessions/s-31.jsonl')
  assert.equal(selection.selected[0]?.name, 'Session 31')

  const entries = Object.fromEntries(
    selection.selected.map((entry) => [
      entry.sessionPath,
      transcript(entry.sessionPath),
    ]),
  )
  const loader = loaderFor(entries)
  const progress: UsageScanProgress[] = []
  const report = await scanRecentSessionsUsage(sessions, loader.load, {
    now: 10_000,
    onProgress: (update) => progress.push(update),
  })
  assert.ok(report)
  assert.equal(loader.calls.length, 30)
  assert.equal(progress[0]?.total, 30)
  assert.deepEqual(progress.at(-1), { total: 30, processed: 30, failed: 0 })
  assert.equal(report.quality.providedSessions, 33)
  assert.equal(report.quality.uniqueSessions, 32)
  assert.equal(report.quality.selectedSessions, 30)
  assert.equal(report.quality.readSessions, 30)
  assert.equal(report.quality.truncated, true)
})

test('keeps at most two reads in flight and completes after partial failures', async () => {
  const sessions = Array.from({ length: 5 }, (_, index) =>
    makeSession(`/sessions/${index}.jsonl`, {
      updatedAt: 500 - index,
      name: `Session ${index}`,
    }))
  const badPath = '/sessions/2.jsonl'
  let active = 0
  let maxActive = 0
  const seen: string[] = []
  const progress: UsageScanProgress[] = []
  const report = await scanRecentSessionsUsage(
    sessions,
    async (sessionPath) => {
      seen.push(sessionPath)
      active += 1
      maxActive = Math.max(maxActive, active)
      try {
        await new Promise((resolve) => setTimeout(resolve, 10))
        if (sessionPath === badPath) throw new Error('file is unreadable')
        return transcript(sessionPath, [
          assistant({
            responseId: `response-${sessionPath}`,
            provider: 'anthropic',
            model: 'claude-sonnet',
            timestamp: 1_000,
            usage: usage(10, 2, 20, 0, 0.01),
          }),
        ])
      } finally {
        active -= 1
      }
    },
    { now: 2_000, onProgress: (update) => progress.push(update) },
  )

  assert.ok(report)
  assert.equal(maxActive, 2)
  assert.equal(seen.length, 5)
  assert.equal(report.failures.length, 1)
  assert.deepEqual(report.failures[0], {
    sessionPath: badPath,
    name: 'Session 2',
    message: 'file is unreadable',
  })
  assert.equal(report.quality.readSessions, 4)
  assert.equal(report.quality.failedSessions, 1)
  assert.equal(report.sessions.length, 4)
  assert.equal(report.periods.all.totals.responses, 4)
  assert.deepEqual(progress.at(-1), { total: 5, processed: 5, failed: 1 })
})

test('filters responses by local calendar day, 7 days, 30 days, and all', async () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime()
  const dayStart = usagePeriodStart('day', now)
  assert.ok(dayStart !== undefined)
  assert.equal(dayStart, new Date(2026, 5, 15, 0, 0, 0).getTime())
  assert.equal(usagePeriodStart('7d', now), new Date(2026, 5, 9, 0, 0, 0).getTime())
  assert.equal(usagePeriodStart('30d', now), new Date(2026, 4, 17, 0, 0, 0).getTime())
  assert.equal(usagePeriodStart('all', now), undefined)

  const timestamps = [
    dayStart - 1,
    new Date(2026, 5, 15, 9, 0, 0).getTime(),
    dayStart,
    new Date(2026, 5, 12, 9, 0, 0).getTime(),
    new Date(2026, 4, 26, 9, 0, 0).getTime(),
    new Date(2026, 4, 6, 9, 0, 0).getTime(),
    undefined,
  ]
  const session = makeSession('/sessions/periods.jsonl')
  const messages = timestamps.map((timestamp, index) =>
    assistant({
      responseId: `response-${index}`,
      provider: 'openai',
      model: 'gpt-5',
      ...(timestamp === undefined ? {} : { timestamp }),
      durationMs: 100 * (index + 1),
      content: [toolCall(`call-${index}`)],
      usage: usage(10 * (index + 1), index + 1, 100, 2, 0.01 * (index + 1)),
    })
  )
  const report = await scanRecentSessionsUsage(
    [session],
    loaderFor({ [session.sessionPath]: transcript(session.sessionPath, messages) }).load,
    { now },
  )
  assert.ok(report)
  assert.deepEqual(
    {
      day: report.periods.day.totals.responses,
      '7d': report.periods['7d'].totals.responses,
      '30d': report.periods['30d'].totals.responses,
      all: report.periods.all.totals.responses,
    },
    { day: 2, '7d': 4, '30d': 5, all: 7 },
  )
  assert.deepEqual(
    {
      day: report.periods.day.undatedResponses,
      '7d': report.periods['7d'].undatedResponses,
      '30d': report.periods['30d'].undatedResponses,
      all: report.periods.all.undatedResponses,
    },
    { day: 1, '7d': 1, '30d': 1, all: 0 },
  )
  const all = report.periods.all.totals
  assert.equal(all.tools, 7)
  assert.equal(all.measuredDurations, 7)
  assert.equal(all.durationMs, 100 * (1 + 2 + 3 + 4 + 5 + 6 + 7))
  assertClose(all.cost, 0.01 * (1 + 2 + 3 + 4 + 5 + 6 + 7))
  assert.equal(all.cacheMiss, 10 * 28)
  assert.equal(all.output, 28)
  assert.equal(all.cacheRead, 700)
  assert.equal(all.cacheWrite, 14)
  assert.equal(report.periods.day.totals.cost > 0, true)
})

test('groups counters by project and model and keeps missing data visible', async () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime()
  const today = new Date(2026, 5, 15, 9, 0, 0).getTime()
  const alpha = makeSession('/sessions/alpha.jsonl', {
    cwd: '/projects/alpha',
    name: 'Alpha main',
    updatedAt: 300,
  })
  const beta = makeSession('/sessions/beta.jsonl', {
    cwd: '/projects/beta',
    name: 'Beta task',
    updatedAt: 200,
  })
  const alphaMessages: ConversationMessage[] = [
    assistant({
      responseId: 'alpha-1',
      provider: 'anthropic',
      model: 'claude-sonnet',
      timestamp: today,
      durationMs: 1_500,
      content: [toolCall('a-call-1'), toolCall('a-call-2')],
      usage: usage(100, 10, 1_000, 20, 0.02),
    }),
    assistant({
      responseId: 'alpha-2',
      provider: 'openai',
      model: 'gpt-5',
      timestamp: today,
      content: [{ type: 'text', text: 'answer' }],
      usage: usage(200, 20, 500, 0, 0.03),
    }),
    assistant({
      timestamp: today,
      durationMs: 500,
      content: [toolCall('a-call-3')],
      usage: usage(50, 5, 0, 0, 0.001),
    }),
  ]
  const betaMessages: ConversationMessage[] = [
    assistant({
      responseId: 'beta-1',
      provider: 'anthropic',
      model: 'claude-sonnet',
      timestamp: today,
      durationMs: 2_500,
      usage: usage(300, 30, 2_000, 40, 0.05),
    }),
    assistant({
      responseId: 'beta-2',
      provider: 'anthropic',
      model: 'claude-sonnet',
      timestamp: today,
      durationMs: 250,
      content: [toolCall('b-call-1')],
    }),
  ]
  const report = await scanRecentSessionsUsage(
    [beta, alpha],
    loaderFor({
      [alpha.sessionPath]: transcript(alpha.sessionPath, alphaMessages),
      [beta.sessionPath]: transcript(beta.sessionPath, betaMessages),
    })
      .load,
    { now },
  )
  assert.ok(report)
  assert.deepEqual(report.sessions.map((session) => session.name), ['Alpha main', 'Beta task'])
  const all = report.periods.all
  assert.equal(all.totals.responses, 5)
  assert.equal(all.totals.usageResponses, 4)
  assert.equal(all.totals.measuredDurations, 4)
  assert.equal(all.totals.tools, 4)
  assert.equal(all.totals.cacheMiss, 650)
  assert.equal(all.totals.cacheRead, 3_500)
  assert.equal(all.totals.cacheWrite, 60)
  assert.equal(all.totals.output, 65)
  assert.equal(all.totals.durationMs, 4_750)
  assertClose(all.totals.cost, 0.101)

  assert.deepEqual(all.projects.map((project) => project.cwd), [
    '/projects/alpha',
    '/projects/beta',
  ])
  const alphaProject = all.projects[0]
  const betaProject = all.projects[1]
  assert.ok(alphaProject && betaProject)
  assertClose(alphaProject.cost, 0.051)
  assertClose(betaProject.cost, 0.05)
  assert.equal(alphaProject.responses, 3)
  assert.equal(betaProject.responses, 2)
  assert.equal(betaProject.usageResponses, 1)
  assert.deepEqual(alphaProject.models.map((model) => model.label), [
    'openai/gpt-5',
    'anthropic/claude-sonnet',
    'Unknown model',
  ])
  assert.equal(alphaProject.models[2]?.provider, '')
  assert.equal(alphaProject.models[2]?.model, '')
  assertClose(alphaProject.models[0]?.cost ?? 0, 0.03)
  assertClose(betaProject.models[0]?.cost ?? 0, 0.05)
  assert.equal(betaProject.models[0]?.label, 'anthropic/claude-sonnet')

  const alphaSummary = report.sessions[0]
  const betaSummary = report.sessions[1]
  assert.ok(alphaSummary && betaSummary)
  assert.equal(alphaSummary.periods.all.responses, 3)
  assert.equal(alphaSummary.periods.all.tools, 3)
  assert.equal(alphaSummary.periods.all.measuredDurations, 2)
  assert.equal(betaSummary.periods.all.responses, 2)
  assert.equal(betaSummary.periods.all.usageResponses, 1)
})

test('deduplicates provable fork copies in totals and keeps branch comparisons intact', async () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime()
  const today = new Date(2026, 5, 15, 9, 0, 0).getTime()
  const secret = 'PRIVATE-MESSAGE-TEXT'
  const sharedResponse = assistant({
    responseId: 'shared-response',
    provider: 'anthropic',
    model: 'claude-sonnet',
    timestamp: today,
    durationMs: 1_000,
    content: [toolCall('shared-call', 'read', { path: secret })],
    usage: usage(100, 10, 1_000, 0, 0.02),
  })
  const sharedToolIdentity = assistant({
    provider: 'anthropic',
    model: 'claude-sonnet',
    timestamp: today,
    durationMs: 2_000,
    content: [toolCall('shared-tool-call')],
    usage: usage(100, 10, 1_000, 0, 0.03),
  })
  const parentOnly = assistant({
    responseId: 'parent-only',
    provider: 'anthropic',
    model: 'claude-sonnet',
    timestamp: today,
    durationMs: 500,
    usage: usage(50, 5, 0, 0, 0.01),
  })
  const unidentifiable = assistant({
    provider: 'anthropic',
    model: 'claude-sonnet',
    timestamp: today,
    durationMs: 100,
    content: [{ type: 'text', text: secret }],
    usage: usage(50, 5, 0, 0, 0.005),
  })
  const forkOnly = assistant({
    responseId: 'fork-only',
    provider: 'anthropic',
    model: 'claude-sonnet',
    timestamp: today,
    durationMs: 1_500,
    content: [toolCall('fork-call-1'), toolCall('fork-call-2')],
    usage: usage(200, 20, 2_000, 0, 0.04),
  })
  const parent = makeSession('/sessions/parent.jsonl', {
    cwd: '/projects/origin',
    name: 'Parent',
    updatedAt: 100,
  })
  const fork = makeSession('/sessions/fork.jsonl', {
    cwd: '/projects/forked',
    name: 'Fork',
    updatedAt: 200,
    parentSessionPath: parent.sessionPath,
  })
  const report = await scanRecentSessionsUsage(
    [fork, parent],
    loaderFor({
      [parent.sessionPath]: transcript(parent.sessionPath, [
        sharedResponse,
        sharedToolIdentity,
        parentOnly,
        unidentifiable,
      ]),
      [fork.sessionPath]: transcript(fork.sessionPath, [
        sharedResponse,
        sharedToolIdentity,
        parentOnly,
        unidentifiable,
        forkOnly,
      ]),
    })
      .load,
    { now },
  )
  assert.ok(report)
  assert.equal(report.quality.observedResponses, 9)
  assert.equal(report.quality.countedResponses, 6)
  assert.equal(report.quality.duplicateResponsesSkipped, 3)
  assert.equal(report.quality.unidentifiableResponses, 2)
  assert.equal(report.periods.day.duplicatesSkipped, 3)
  const all = report.periods.day.totals
  assert.equal(all.responses, 6)
  assert.equal(all.tools, 4)
  assertClose(all.cost, 0.11)

  const origin = report.periods.day.projects.find((project) => project.cwd === '/projects/origin')
  const forked = report.periods.day.projects.find((project) => project.cwd === '/projects/forked')
  assert.ok(origin && forked)
  assertClose(origin.cost, 0.065)
  assert.equal(origin.responses, 4)
  assertClose(forked.cost, 0.045)
  assert.equal(forked.responses, 2)

  const parentSummary = report.sessions.find((entry) => entry.name === 'Parent')
  const forkSummary = report.sessions.find((entry) => entry.name === 'Fork')
  assert.ok(parentSummary && forkSummary)
  assert.equal(parentSummary.periods.day.responses, 4)
  assertClose(parentSummary.periods.day.cost, 0.065)
  assert.equal(forkSummary.periods.day.responses, 5)
  assertClose(forkSummary.periods.day.cost, 0.105)

  const serialized = JSON.stringify(report)
  assert.equal(serialized.includes(secret), false)
  assert.equal(serialized.includes('shared-call'), false)
  assert.equal(serialized.includes('role'), false)
})

test('ignores responses and stops launching work after cancellation', async () => {
  const sessions = Array.from(
    { length: 3 },
    (_, index) =>
      makeSession(`/sessions/cancel-${index}.jsonl`, {
        updatedAt: 300 - index,
      }),
  )
  const calls: string[] = []
  const resolvers: Array<() => void> = []
  const progress: UsageScanProgress[] = []
  const controller = new AbortController()
  const pending = scanRecentSessionsUsage(
    sessions,
    (sessionPath) => {
      calls.push(sessionPath)
      return new Promise<SessionTranscript>((resolve) => {
        resolvers.push(() =>
          resolve(transcript(sessionPath, [
            assistant({
              responseId: `cancel-${sessionPath}`,
              provider: 'openai',
              model: 'gpt-5',
              timestamp: 1_000,
              usage: usage(10, 1, 0, 0, 0.01),
            }),
          ]))
        )
      })
    },
    {
      now: 2_000,
      signal: controller.signal,
      onProgress: (update) => progress.push(update),
    },
  )
  assert.equal(calls.length, 2)
  controller.abort()
  for (const resolve of resolvers) resolve()
  assert.equal(await pending, null)
  assert.equal(calls.length, 2)
  assert.deepEqual(progress, [{ total: 3, processed: 0, failed: 0 }])
})

test('handles an empty session list without reading anything', async () => {
  let called = false
  const report = await scanRecentSessionsUsage(
    [],
    async () => {
      called = true
      return transcript('/never.jsonl')
    },
    { now: 2_000 },
  )
  assert.ok(report)
  assert.equal(called, false)
  assert.equal(report.quality.selectedSessions, 0)
  assert.deepEqual(report.periods.all.totals, emptyCountersForTest())
})

function emptyCountersForTest(): UsageCounters {
  return {
    responses: 0,
    usageResponses: 0,
    cost: 0,
    cacheMiss: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    tools: 0,
    durationMs: 0,
    measuredDurations: 0,
  }
}
