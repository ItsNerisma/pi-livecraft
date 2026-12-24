import type { SessionUsageSummary, UsageCounters, UsagePeriod, UsageReport } from './usage.ts'

const periodLabels: Record<UsagePeriod, string> = {
  day: 'Day',
  '7d': '7 days',
  '30d': '30 days',
  all: 'All',
}

export const usageTokenFields = ['cacheMiss', 'cacheRead', 'cacheWrite', 'output'] as const
export type UsageTokenField = (typeof usageTokenFields)[number]

export interface UsageComparisonRow {
  label: string
  left: string
  right: string
}

export interface UsageComparison {
  left?: SessionUsageSummary
  right?: SessionUsageSummary
  rows: UsageComparisonRow[]
}

export function usagePeriodLabel(period: UsagePeriod): string {
  return periodLabels[period]
}

export function formatUsageCost(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const normalized = Math.abs(value) < 1e-9 ? 0 : value
  const magnitude = Math.abs(normalized)
  const digits = magnitude === 0 ? 2 : magnitude < 0.01 ? 6 : magnitude < 1 ? 4 : 2
  const text = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
    .format(normalized)
  return `$${text}`
}

export function formatUsageTokens(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return new Intl.NumberFormat('en-US').format(value)
}

export function formatUsageDuration(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value < 1000) return `${Math.round(value)} ms`
  const totalSeconds = value / 1000
  if (totalSeconds < 60) {
    return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(totalSeconds)} s`
  }
  const roundedSeconds = Math.round(totalSeconds)
  if (roundedSeconds >= 3600) {
    const hours = Math.floor(roundedSeconds / 3600)
    const minutes = Math.floor((roundedSeconds % 3600) / 60)
    return `${hours}h ${String(minutes).padStart(2, '0')}m`
  }
  const minutes = Math.floor(roundedSeconds / 60)
  const seconds = roundedSeconds % 60
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

export function formatUsageCostCell(counters: UsageCounters): string {
  if (counters.responses === 0) return '—'
  if (counters.usageResponses === 0) return 'Unavailable'
  const value = formatUsageCost(counters.cost)
  return counters.usageResponses < counters.responses ? `${value} (partial)` : value
}

export function formatUsageDurationCell(counters: UsageCounters): string {
  if (counters.measuredDurations === 0) return '—'
  const value = formatUsageDuration(counters.durationMs)
  return counters.measuredDurations < counters.responses ? `${value} (partial)` : value
}

export function formatUsageTokenCell(
  counters: UsageCounters,
  field: UsageTokenField,
): string {
  if (counters.usageResponses === 0) return '—'
  return formatUsageTokens(counters[field])
}

export function buildUsageComparison(
  report: UsageReport,
  period: UsagePeriod,
  leftPath: string,
  rightPath: string,
): UsageComparison {
  const left = report.sessions.find((session) => session.sessionPath === leftPath)
  const right = report.sessions.find((session) => session.sessionPath === rightPath)
  return {
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    rows: [
      {
        label: 'Cost',
        left: left ? formatUsageCostCell(left.periods[period]) : '—',
        right: right ? formatUsageCostCell(right.periods[period]) : '—',
      },
      {
        label: 'Observed duration',
        left: left ? formatUsageDurationCell(left.periods[period]) : '—',
        right: right ? formatUsageDurationCell(right.periods[period]) : '—',
      },
      {
        label: 'Tool calls',
        left: left ? String(left.periods[period].tools) : '—',
        right: right ? String(right.periods[period].tools) : '—',
      },
    ],
  }
}
