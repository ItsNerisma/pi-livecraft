import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseClaudeUsage,
  parseCopilotUsage,
  parseOpenAiUsage,
  parseOpenCodeGoUsage,
} from '../shared/quota-parsers.ts'
import {
  quotaProviderRefreshAllowed,
  quotaRefreshAllowed,
  usageMeterIntervalMs,
} from '../shared/quota-refresh.ts'
import { QuotaCache } from '../server/features/quotas/quota-cache.ts'
import { quotaProviderForModel, railQuota } from '../src/features/quotas/quota-display.ts'

test('normalizes the Codex five-hour and weekly windows', () => {
  assert.deepEqual(
    parseOpenAiUsage({
      rate_limit: {
        primary_window: {
          used_percent: 24.5,
          reset_at: 1_800_000_000,
          limit_window_seconds: 18_000,
        },
        secondary_window: {
          percent_left: 31,
          reset_at: 1_900_000_000,
          limit_window_seconds: 604_800,
        },
      },
    }),
    [
      { period: '5h', remainingPercent: 75.5, resetsAt: 1_800_000_000_000 },
      { period: '7d', remainingPercent: 31, resetsAt: 1_900_000_000_000 },
    ],
  )
})

test('normalizes the Claude session and weekly windows from consumed percentages', () => {
  assert.deepEqual(
    parseClaudeUsage({
      five_hour: { utilization: 33, resets_at: '2026-04-11T07:00:00.528743+00:00' },
      seven_day: { utilization: 13.5, resets_at: '2026-04-17T00:59:59.951713+00:00' },
      seven_day_opus: null,
    }),
    [
      {
        period: '5h',
        remainingPercent: 67,
        resetsAt: Date.parse('2026-04-11T07:00:00.528743+00:00'),
      },
      {
        period: '7d',
        remainingPercent: 86.5,
        resetsAt: Date.parse('2026-04-17T00:59:59.951713+00:00'),
      },
    ],
  )
})

test('falls back to the Claude limits array when the flat windows are empty', () => {
  assert.deepEqual(
    parseClaudeUsage({
      five_hour: null,
      seven_day: null,
      limits: [
        { kind: 'session', percent: 48, resets_at: '2026-09-05T12:59:59.966454+00:00' },
        { kind: 'weekly_all', percent: 64, resets_at: '2026-09-11T20:59:59.966479+00:00' },
        { kind: 'weekly_scoped', percent: 12, scope: { model: { display_name: 'Fable 5' } } },
      ],
    }),
    [
      {
        period: '5h',
        remainingPercent: 52,
        resetsAt: Date.parse('2026-09-05T12:59:59.966454+00:00'),
      },
      {
        period: '7d',
        remainingPercent: 36,
        resetsAt: Date.parse('2026-09-11T20:59:59.966479+00:00'),
      },
    ],
  )
})

test('keeps only finite monthly Copilot quotas', () => {
  assert.deepEqual(
    parseCopilotUsage({
      quota_reset_date: '2030-01-01T00:00:00Z',
      quota_snapshots: {
        premium_interactions: { entitlement: 300, remaining: 125, unlimited: false },
        chat: { entitlement: 0, remaining: 0, unlimited: true },
      },
    }),
    [{
      name: 'Premium interactions',
      used: 175,
      limit: 300,
      resetsAt: Date.parse('2030-01-01T00:00:00Z'),
    }],
  )
})

test('normalizes the OpenCode Go session, weekly, and monthly meters', () => {
  assert.deepEqual(
    parseOpenCodeGoUsage({
      usage: {
        rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
        weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
        monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
      },
    }),
    [
      { period: '5h', remainingPercent: 70, resetsAt: Date.parse('2026-11-21T15:00:00.000Z') },
      { period: '7d', remainingPercent: 0, resetsAt: Date.parse('2026-11-23T00:00:00.000Z') },
      { period: 'month', remainingPercent: 50, resetsAt: Date.parse('2026-12-01T00:00:00.000Z') },
    ],
  )
})

test('throttles automatic quota refreshes for 30 seconds but never manual ones', () => {
  assert.equal(quotaRefreshAllowed(10_000, true, 39_999), false)
  assert.equal(quotaRefreshAllowed(10_000, true, 40_000), true)
  assert.equal(quotaRefreshAllowed(39_999, false, 40_000), true)
})

test('keeps a metered reading until its own longer interval elapses', () => {
  assert.equal(quotaProviderRefreshAllowed(1_000, usageMeterIntervalMs, 180_999), false)
  assert.equal(quotaProviderRefreshAllowed(1_000, usageMeterIntervalMs, 181_000), true)
})

test('shows the primary quota for the provider selected by the model', () => {
  const quotas = {
    claude: {
      data: [{ period: '7d' as const, remainingPercent: 40 }, {
        period: '5h' as const,
        remainingPercent: 62.4,
      }],
      stale: false,
    },
    opencode: {
      data: [{ period: '7d' as const, remainingPercent: 12 }, {
        period: '5h' as const,
        remainingPercent: 44,
      }],
      stale: false,
    },
    openai: {
      data: [{ period: '7d' as const, remainingPercent: 20 }, {
        period: '5h' as const,
        remainingPercent: 74.6,
      }],
      stale: false,
    },
    copilot: { data: [{ name: 'Premium interactions', used: 75, limit: 300 }], stale: true },
    refreshing: false,
    sessionRequired: false,
  }

  assert.equal(quotaProviderForModel('anthropic'), 'claude')
  assert.equal(quotaProviderForModel('opencode-go'), 'opencode')
  assert.equal(quotaProviderForModel('openai-codex'), 'openai')
  assert.equal(quotaProviderForModel('github-copilot'), 'copilot')
  assert.equal(quotaProviderForModel('openrouter'), undefined)
  const formattedPercent = new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 })
  assert.deepEqual(railQuota(quotas, 'claude'), {
    label: `Anthropic Claude quota: ${formattedPercent.format(62.4)} % remaining`,
    stale: false,
    value: '62%',
  })
  assert.deepEqual(railQuota(quotas, 'opencode'), {
    label: `OpenCode Go quota: ${formattedPercent.format(44)} % remaining`,
    stale: false,
    value: '44%',
  })
  assert.deepEqual(railQuota(quotas, 'openai'), {
    label: `OpenAI Codex quota: ${formattedPercent.format(74.6)} % remaining`,
    stale: false,
    value: '75%',
  })
  assert.deepEqual(railQuota(quotas, 'copilot'), {
    label: `GitHub Copilot quota: ${formattedPercent.format(75)} % remaining`,
    stale: true,
    value: '75%',
  })
})

test('retains a stale provider snapshot when its next refresh fails', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent(report({
    openai: { connected: true, ok: true, data: [{ period: '5h', remainingPercent: 80 }] },
  })))
  cache.receiveManagerEvent(statusEvent(report({
    openai: { connected: true, ok: false, error: 'OpenAI indisponible' },
  })))

  assert.deepEqual(cache.snapshot(false).openai, {
    data: [{ period: '5h', remainingPercent: 80 }],
    updatedAt: 100,
    stale: true,
    connected: true,
    error: 'OpenAI indisponible',
  })
})

test('drops a provider reading once Pi reports no subscription credential', () => {
  const cache = new QuotaCache()
  cache.receiveManagerEvent(statusEvent(report({
    claude: { connected: true, ok: true, data: [{ period: '5h', remainingPercent: 60 }] },
  })))
  assert.equal(cache.snapshot(false).claude.connected, true)
  cache.receiveManagerEvent(statusEvent(report({ claude: { connected: false } })))

  assert.deepEqual(cache.snapshot(false).claude, { data: [], stale: false, connected: false })
})

test('rejects a quota payload from another protocol version', () => {
  const cache = new QuotaCache()
  assert.equal(
    cache.receiveManagerEvent(
      statusEvent({ protocol: 'pi-livecraft.quotas', version: 1, refreshedAt: 100 }),
    ),
    false,
  )
})

function report(providers: Record<string, unknown> = {}): unknown {
  return {
    protocol: 'pi-livecraft.quotas',
    version: 2,
    refreshedAt: 100,
    claude: { connected: false },
    opencode: { connected: false },
    openai: { connected: true, ok: true, data: [] },
    copilot: { connected: true, ok: true, data: [] },
    ...providers,
  }
}

function statusEvent(value: unknown): unknown {
  return {
    event: 'pi',
    data: {
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'pi-livecraft.quotas',
      statusText: JSON.stringify(value),
    },
  }
}
