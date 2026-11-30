import type { QuotaSnapshot, RateWindow } from '../../../shared/types.ts'

export type QuotaProvider = 'claude' | 'opencode' | 'openai' | 'copilot'

export interface RailQuota {
  label: string
  stale: boolean
  value: string
}

const providerLabels: Record<Exclude<QuotaProvider, 'copilot'>, string> = {
  claude: 'Anthropic Claude',
  opencode: 'OpenCode Go',
  openai: 'OpenAI Codex',
}

export function quotaProviderForModel(provider: unknown): QuotaProvider | undefined {
  if (provider === 'anthropic') return 'claude'
  if (provider === 'opencode-go') return 'opencode'
  if (provider === 'openai-codex') return 'openai'
  if (provider === 'github-copilot') return 'copilot'
  return undefined
}

/** Summarizes the main window of the active provider for the compact rail. */
export function railQuota(
  quotas: QuotaSnapshot | null,
  provider: QuotaProvider | undefined,
): RailQuota | undefined {
  if (!quotas || !provider) return undefined
  if (provider === 'copilot') {
    const window = quotas.copilot.data[0]
    if (!window) return undefined
    const remaining = bounded((window.limit - window.used) / window.limit * 100)
    return {
      label: `GitHub Copilot quota: ${formatPercent(remaining)} remaining`,
      stale: quotas.copilot.stale,
      value: `${Math.round(remaining)}%`,
    }
  }

  const report = quotas[provider]
  const window = preferredWindow(report.data)
  if (!window) return undefined
  const remaining = bounded(window.remainingPercent)
  return {
    label: `${providerLabels[provider]} quota: ${formatPercent(remaining)} remaining`,
    stale: report.stale,
    value: `${Math.round(remaining)}%`,
  }
}

/** Prefers the five-hour window and falls back to whichever window the provider reported first. */
function preferredWindow(windows: RateWindow[]): RateWindow | undefined {
  return windows.find(({ period }) => period === '5h') ?? windows[0]
}

function bounded(value: number): number {
  return Math.max(0, Math.min(100, value))
}

function formatPercent(value: number): string {
  return `${
    new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(value)
  } %`
}
