import type { CopilotQuotaWindow, RateWindow } from './types.ts'
import { isObject } from './is-object.ts'

/** Extracts rate-limit windows from OpenAI's opaque quota response. */
export function parseOpenAiUsage(value: unknown): RateWindow[] {
  const root = object(value)
  const rateLimit = object(root?.rate_limit) ?? object(root?.rate_limits)
  if (!rateLimit) return []
  const candidates = [
    object(rateLimit.primary_window) ?? object(rateLimit.primary) ?? object(
      rateLimit.five_hour_limit,
    ) ?? object(rateLimit.five_hour),
    object(rateLimit.secondary_window) ?? object(rateLimit.secondary) ?? object(
      rateLimit.weekly_limit,
    ) ?? object(rateLimit.weekly),
  ]
  return candidates
    .flatMap((window, index): RateWindow[] => {
      if (!window) return []
      const seconds = numberField(window, 'limit_window_seconds')
      const period: RateWindow['period'] = seconds && seconds >= 6 * 24 * 60 * 60
        ? '7d'
        : index === 0
        ? '5h'
        : '7d'
      const used = numberField(window, 'used_percent') ?? percentUsedFromRemaining(window)
      if (used === undefined) return []
      const resetsAt = dateValue(window.reset_at ?? window.reset_time_ms)
      return [{ period, remainingPercent: clamp(100 - used), ...(resetsAt ? { resetsAt } : {}) }]
    })
    .filter((window, index, windows) =>
      windows.findIndex(({ period }) => period === window.period) === index
    )
}

/** Maps each reported window to the flat bucket and the newer `limits` entry that may replace it. */
const claudeWindows: [string, RateWindow['period'], string][] = [
  ['five_hour', '5h', 'session'],
  ['seven_day', '7d', 'weekly_all'],
]

/** Maps each OpenCode Go meter to the plan window it measures. */
const openCodeWindows: [string, RateWindow['period']][] = [
  ['rolling', '5h'],
  ['weekly', '7d'],
  ['monthly', 'month'],
]

/** Extracts the session and weekly windows from Claude's subscription usage response. */
export function parseClaudeUsage(value: unknown): RateWindow[] {
  const root = object(value)
  if (!root) return []
  return claudeWindows.flatMap(([key, period, limitKind]): RateWindow[] => {
    const bucket = object(root[key])
    const limit = claudeLimit(root, limitKind)
    const used = numberField(bucket, 'utilization') ?? numberField(limit, 'percent')
    if (used === undefined) return []
    const resetsAt = dateValue(bucket?.resets_at ?? limit?.resets_at)
    return [{ period, remainingPercent: clamp(100 - used), ...(resetsAt ? { resetsAt } : {}) }]
  })
}

function claudeLimit(
  root: Record<string, unknown>,
  kind: string,
): Record<string, unknown> | undefined {
  const limits = root.limits
  if (!Array.isArray(limits)) return undefined
  return limits.map(object).find((limit) => limit?.kind === kind)
}

/** Extracts the 5-hour, weekly, and monthly meters from OpenCode Go's usage response. */
export function parseOpenCodeGoUsage(value: unknown): RateWindow[] {
  const usage = object(object(value)?.usage)
  if (!usage) return []
  return openCodeWindows.flatMap(([key, period]): RateWindow[] => {
    const meter = object(usage[key])
    const used = numberField(meter, 'percent')
    if (used === undefined) return []
    const resetsAt = dateValue(meter?.resetsAt)
    return [{ period, remainingPercent: clamp(100 - used), ...(resetsAt ? { resetsAt } : {}) }]
  })
}

/** Extracts monthly quota buckets from GitHub Copilot's opaque quota response. */
export function parseCopilotUsage(value: unknown): CopilotQuotaWindow[] {
  const root = object(value)
  const snapshots = object(root?.quota_snapshots)
  const resetsAt = dateValue(
    root?.quota_reset_date ?? root?.quota_reset_date_utc ?? root?.limited_user_reset_date,
  )
  if (snapshots) {
    const labels: [string, string][] = [['premium_interactions', 'Premium interactions'], [
      'chat',
      'Chat',
    ], ['completions', 'Completions']]
    return labels.flatMap(([key, name]) => {
      const quota = object(snapshots[key])
      if (!quota || quota.unlimited === true) return []
      const limit = numberField(quota, 'entitlement')
      const remaining = numberField(quota, 'remaining') ?? numberField(quota, 'quota_remaining')
      return limit && remaining !== undefined
        ? [{ name, used: Math.max(0, limit - remaining), limit, ...(resetsAt ? { resetsAt } : {}) }]
        : []
    })
  }
  const limits = object(root?.monthly_quotas)
  const remaining = object(root?.limited_user_quotas)
  if (!limits || !remaining) return []
  return ([['chat', 'Chat'], ['completions', 'Completions']] as const).flatMap(([key, name]) => {
    const limit = numberField(limits, key)
    const left = numberField(remaining, key)
    return limit && left !== undefined
      ? [{ name, used: Math.max(0, limit - left), limit, ...(resetsAt ? { resetsAt } : {}) }]
      : []
  })
}

function percentUsedFromRemaining(value: Record<string, unknown>): number | undefined {
  const remaining = numberField(value, 'percent_left') ?? numberField(value, 'remaining_percent')
  return remaining === undefined ? undefined : 100 - remaining
}

function dateValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value))
    return value < 10_000_000_000
      ? value * 1000
      : value
  if (typeof value !== 'string' || !value) return undefined
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

function object(value: unknown): Record<string, unknown> | undefined {
  return isObject(value) ? value : undefined
}

function numberField(value: unknown, key: string): number | undefined {
  const raw = object(value)?.[key]
  if (raw === null || raw === '' || raw === undefined) return undefined
  const field = Number(raw)
  return Number.isFinite(field) ? field : undefined
}

function clamp(value: number): number {
  return Math.min(100, Math.max(0, value))
}
