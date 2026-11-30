import { isObject } from '../../../shared/is-object.ts'
import type {
  CopilotQuotaWindow,
  JsonObject,
  QuotaProviderReport,
  QuotaProviderSnapshot,
  QuotaReport,
  QuotaSnapshot,
  RateWindow,
} from '../../../shared/types.ts'

const emptyProvider = <T>(): QuotaProviderSnapshot<T> => ({ data: [], stale: false })

/** Keeps each provider's last valid snapshot when the next one fails. */
export class QuotaCache {
  #claude = emptyProvider<RateWindow>()
  #opencode = emptyProvider<RateWindow>()
  #openai = emptyProvider<RateWindow>()
  #copilot = emptyProvider<CopilotQuotaWindow>()
  #refreshing = false

  snapshot(sessionRequired: boolean): QuotaSnapshot {
    return {
      claude: this.#claude,
      opencode: this.#opencode,
      openai: this.#openai,
      copilot: this.#copilot,
      refreshing: this.#refreshing,
      sessionRequired,
    }
  }

  setRefreshing(refreshing: boolean): void {
    this.#refreshing = refreshing
  }

  /** Accepts only the private, versioned status emitted by the quota extension. */
  receiveManagerEvent(event: unknown): boolean {
    const data = object(object(event)?.data)
    if (
      object(event)?.event !== 'pi' || data?.type !== 'extension_ui_request' || data
          .method !== 'setStatus'
      || data.statusKey !== 'pi-livecraft.quotas' || typeof data.statusText !== 'string'
    ) return false
    let parsed: unknown
    try {
      parsed = JSON.parse(data.statusText)
    } catch {
      return false
    }
    const report = parseQuotaReport(parsed)
    if (!report) return false
    this.#claude = mergeProvider(this.#claude, report.claude, report.refreshedAt)
    this.#opencode = mergeProvider(this.#opencode, report.opencode, report.refreshedAt)
    this.#openai = mergeProvider(this.#openai, report.openai, report.refreshedAt)
    this.#copilot = mergeProvider(this.#copilot, report.copilot, report.refreshedAt)
    this.#refreshing = false
    return true
  }
}

function mergeProvider<T>(
  current: QuotaProviderSnapshot<T>,
  report: QuotaProviderReport<T>,
  updatedAt: number,
): QuotaProviderSnapshot<T> {
  if (!report.connected) return { data: [], stale: false, connected: false }
  if (report.ok) return { data: report.data, updatedAt, stale: false, connected: true }
  return {
    ...current,
    stale: current.updatedAt !== undefined,
    connected: true,
    error: report.error,
  }
}

function parseQuotaReport(value: unknown): QuotaReport | undefined {
  const report = object(value)
  if (
    report?.protocol !== 'pi-livecraft.quotas' || report.version !== 2
    || !finiteNumber(report.refreshedAt)
  ) return undefined
  const claude = parseProvider(report.claude, parseRateWindow)
  const opencode = parseProvider(report.opencode, parseRateWindow)
  const openai = parseProvider(report.openai, parseRateWindow)
  const copilot = parseProvider(report.copilot, parseCopilotWindow)
  if (!claude || !opencode || !openai || !copilot) return undefined
  return {
    protocol: 'pi-livecraft.quotas',
    version: 2,
    refreshedAt: report.refreshedAt,
    claude,
    opencode,
    openai,
    copilot,
  }
}

function parseProvider<T>(
  value: unknown,
  parseItem: (value: unknown) => T | undefined,
): QuotaProviderReport<T> | undefined {
  const provider = object(value)
  if (provider?.connected === false) return { connected: false }
  if (provider?.connected !== true) return undefined
  if (provider.ok === false && typeof provider.error === 'string')
    return { connected: true, ok: false, error: provider.error.slice(0, 300) }
  if (provider.ok !== true || !Array.isArray(provider.data)) return undefined
  const data = provider.data.map(parseItem)
  return data.every((item): item is T => item !== undefined)
    ? { connected: true, ok: true, data }
    : undefined
}

function parseRateWindow(value: unknown): RateWindow | undefined {
  const window = object(value)
  if (
    (window?.period !== '5h' && window?.period !== '7d' && window?.period !== 'month')
    || !finiteNumber(window.remainingPercent)
  ) return undefined
  const resetsAt = finiteNumber(window.resetsAt) ? window.resetsAt : undefined
  return {
    period: window.period,
    remainingPercent: Math.min(100, Math.max(0, window.remainingPercent)),
    ...(resetsAt ? { resetsAt } : {}),
  }
}

function parseCopilotWindow(value: unknown): CopilotQuotaWindow | undefined {
  const window = object(value)
  if (
    typeof window?.name !== 'string' || !finiteNumber(window.used) || !finiteNumber(window.limit)
    || window.limit <= 0
  ) return undefined
  const resetsAt = finiteNumber(window.resetsAt) ? window.resetsAt : undefined
  return {
    name: window.name.slice(0, 80),
    used: Math.max(0, window.used),
    limit: window.limit,
    ...(resetsAt ? { resetsAt } : {}),
  }
}

function object(value: unknown): JsonObject | undefined {
  return isObject(value) ? value : undefined
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
