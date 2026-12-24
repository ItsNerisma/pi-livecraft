import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildUsageComparison,
  formatUsageCost,
  formatUsageCostCell,
  formatUsageDuration,
  formatUsageDurationCell,
  formatUsageTokenCell,
  formatUsageTokens,
  usagePeriodLabel,
} from '../src/features/usage/usage-format.ts'
import {
  usageModelLabel,
  type SessionUsageSummary,
  type UsageCounters,
  type UsagePeriod,
  type UsageReport,
} from '../src/features/usage/usage.ts'

function counters(overrides: Partial<UsageCounters> = {}): UsageCounters {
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
    ...overrides,
  }
}

function sessionSummary(
  sessionPath: string,
  name: string,
  periods: Partial<Record<UsagePeriod, UsageCounters>>,
  parentSessionPath?: string,
): SessionUsageSummary {
  const empty = counters()
  return {
    sessionPath,
    name,
    cwd: '/projects/alpha',
    updatedAt: 1_000,
    ...(parentSessionPath ? { parentSessionPath } : {}),
    periods: {
      day: periods.day ?? empty,
      '7d': periods['7d'] ?? empty,
      '30d': periods['30d'] ?? empty,
      all: periods.all ?? empty,
    },
  }
}

test('formats costs, tokens, durations, and missing cells deterministically', () => {
  assert.equal(formatUsageCost(0), '$0.00')
  assert.equal(formatUsageCost(0.000741684), '$0.000742')
  assert.equal(formatUsageCost(0.0123), '$0.0123')
  assert.equal(formatUsageCost(12.5), '$12.50')
  assert.equal(formatUsageCost(Number.NaN), '—')

  assert.equal(formatUsageTokens(0), '0')
  assert.equal(formatUsageTokens(1_234_567), '1,234,567')
  assert.equal(formatUsageTokens(Number.POSITIVE_INFINITY), '—')

  assert.equal(formatUsageDuration(0), '0 ms')
  assert.equal(formatUsageDuration(999), '999 ms')
  assert.equal(formatUsageDuration(1_500), '1.5 s')
  assert.equal(formatUsageDuration(12_340), '12.3 s')
  assert.equal(formatUsageDuration(61_000), '1m 01s')
  assert.equal(formatUsageDuration(3_600_000), '1h 00m')
  assert.equal(formatUsageDuration(-1), '—')

  assert.equal(formatUsageCostCell(counters()), '—')
  assert.equal(formatUsageCostCell(counters({ responses: 2 })), 'Unavailable')
  assert.equal(
    formatUsageCostCell(counters({ responses: 2, usageResponses: 2, cost: 0.0123 })),
    '$0.0123',
  )
  assert.equal(
    formatUsageCostCell(counters({ responses: 3, usageResponses: 2, cost: 0.0123 })),
    '$0.0123 (partial)',
  )

  assert.equal(formatUsageDurationCell(counters({ responses: 2 })), '—')
  assert.equal(
    formatUsageDurationCell(counters({ responses: 2, measuredDurations: 2, durationMs: 1_500 })),
    '1.5 s',
  )
  assert.equal(
    formatUsageDurationCell(counters({ responses: 2, measuredDurations: 1, durationMs: 1_500 })),
    '1.5 s (partial)',
  )

  assert.equal(formatUsageTokenCell(counters({ responses: 2 }), 'cacheRead'), '—')
  assert.equal(
    formatUsageTokenCell(
      counters({ responses: 1, usageResponses: 1, cacheRead: 12_345 }),
      'cacheRead',
    ),
    '12,345',
  )
})

test('formats period and model labels', () => {
  assert.deepEqual(
    (['day', '7d', '30d', 'all'] as const).map(usagePeriodLabel),
    ['Day', '7 days', '30 days', 'All'],
  )
  assert.equal(usageModelLabel('anthropic', 'claude-sonnet'), 'anthropic/claude-sonnet')
  assert.equal(usageModelLabel(undefined, 'gpt-5'), 'gpt-5')
  assert.equal(usageModelLabel('openai', undefined), 'openai')
  assert.equal(usageModelLabel(undefined, undefined), 'Unknown model')
})

test('builds comparison rows for cost, observed duration, and tool calls', () => {
  const left = sessionSummary('/sessions/left.jsonl', 'Left', {
    day: counters({
      responses: 3,
      usageResponses: 2,
      cost: 0.0123,
      tools: 2,
      durationMs: 1_500,
      measuredDurations: 2,
    }),
  })
  const right = sessionSummary('/sessions/right.jsonl', 'Right', {
    day: counters({ responses: 1, tools: 0 }),
  }, left.sessionPath)
  const report: UsageReport = {
    quality: {
      providedSessions: 2,
      uniqueSessions: 2,
      selectedSessions: 2,
      readSessions: 2,
      failedSessions: 0,
      observedResponses: 4,
      countedResponses: 4,
      duplicateResponsesSkipped: 0,
      unidentifiableResponses: 0,
      generatedAt: 2_000,
      truncated: false,
    },
    periods: {
      day: {
        period: 'day',
        totals: counters(),
        projects: [],
        undatedResponses: 0,
        duplicatesSkipped: 0,
      },
      '7d': {
        period: '7d',
        totals: counters(),
        projects: [],
        undatedResponses: 0,
        duplicatesSkipped: 0,
      },
      '30d': {
        period: '30d',
        totals: counters(),
        projects: [],
        undatedResponses: 0,
        duplicatesSkipped: 0,
      },
      all: {
        period: 'all',
        totals: counters(),
        projects: [],
        undatedResponses: 0,
        duplicatesSkipped: 0,
      },
    },
    sessions: [left, right],
    failures: [],
  }

  const comparison = buildUsageComparison(
    report,
    'day',
    left.sessionPath,
    right.sessionPath,
  )
  assert.equal(comparison.left?.name, 'Left')
  assert.equal(comparison.right?.name, 'Right')
  assert.deepEqual(comparison.rows, [
    { label: 'Cost', left: '$0.0123 (partial)', right: 'Unavailable' },
    { label: 'Observed duration', left: '1.5 s (partial)', right: '—' },
    { label: 'Tool calls', left: '2', right: '0' },
  ])
  const missing = buildUsageComparison(report, 'day', '/missing.jsonl', right.sessionPath)
  assert.equal(missing.left, undefined)
  assert.deepEqual(missing.rows.map((row) => row.left), ['—', '—', '—'])
})
