import { useState } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type { QuotaProviderSnapshot, QuotaSnapshot, RateWindow } from '../../../shared/types.ts'
import type { QuotaProvider } from './quota-display.ts'

/** Displays normalized quota readings without deducing absent quota from provider responses. */
export function QuotaWidget(
  { activeProvider, quotas, onRefresh }: {
    activeProvider: QuotaProvider | undefined
    quotas: QuotaSnapshot | null
    onRefresh: () => Promise<void>
  },
) {
  const [refreshing, setRefreshing] = useState(false)
  const providers: QuotaProviderSnapshot<unknown>[] = quotas
    ? [quotas.claude, quotas.opencode, quotas.openai, quotas.copilot]
    : []
  const visibleProviders = providers.filter(({ connected }) => connected !== false)
  const updatedAt = Math.max(0, ...visibleProviders.map(({ updatedAt }) => updatedAt ?? 0))

  /** Keeps the button disabled until the manual refresh completes, whether success or error. */
  async function refresh(): Promise<void> {
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <>
      <header className='widget-header quota-header'>
        <div>
          <strong>Quotas</strong>
          <span>{updatedAt ? `Updated ${formatRelativeDate(updatedAt)}` : 'No reading'}</span>
        </div>
        <Tooltip label='Refresh'>
          <button
            aria-label='Refresh quotas'
            className='git-refresh'
            disabled={refreshing || quotas?.refreshing || quotas?.sessionRequired}
            onClick={() => void refresh()}
            type='button'
          >
            ↻
          </button>
        </Tooltip>
      </header>
      <div className='widget-content quota-content' aria-busy={refreshing || quotas?.refreshing}>
        {!quotas ? <QuotaSkeleton /> : (
          <>
            {quotas.sessionRequired && (
              <p className='quota-empty'>Open a Pi session to read quotas.</p>
            )}
            {visibleProviders.length === 0 && (
              <p className='quota-empty'>Connect a provider in Pi to read quotas.</p>
            )}
            <ProviderSection
              active={activeProvider === 'claude'}
              name='Anthropic Claude'
              provider={quotas.claude}
            >
              <RateWindows windows={quotas.claude.data} />
            </ProviderSection>
            <ProviderSection
              active={activeProvider === 'openai'}
              name='OpenAI Codex'
              provider={quotas.openai}
            >
              <RateWindows windows={quotas.openai.data} />
            </ProviderSection>
            <ProviderSection
              active={activeProvider === 'opencode'}
              name='OpenCode Go'
              provider={quotas.opencode}
            >
              <RateWindows windows={quotas.opencode.data} />
            </ProviderSection>
            <ProviderSection
              active={activeProvider === 'copilot'}
              name='GitHub Copilot'
              provider={quotas.copilot}
            >
              {quotas.copilot.data.map((window) => (
                <div className='quota-row' key={window.name}>
                  <div className='quota-row-copy'>
                    <strong>{window.name}</strong>
                    <b>{formatNumber(window.used)} / {formatNumber(window.limit)}</b>
                  </div>
                  <QuotaBar
                    label={`${formatNumber(window.used)} used of ${formatNumber(window.limit)}`}
                    value={window.used / window.limit * 100}
                  />
                  {window.resetsAt && <small>Reset {formatReset(window.resetsAt)}</small>}
                </div>
              ))}
            </ProviderSection>
          </>
        )}
      </div>
    </>
  )
}

function ProviderSection(
  { active = false, children, name, provider }: {
    active?: boolean
    children: React.ReactNode
    name: string
    provider: QuotaProviderSnapshot<unknown>
  },
) {
  if (provider.connected === false) return null
  return (
    <section
      className={`quota-provider${active ? ' quota-provider-active' : ''}`}
      aria-label={name}
    >
      <div className='quota-provider-heading'>
        <h2>{name}</h2>
        <div className='quota-provider-flags'>
          {active && <span className='quota-flag-current'>Current model</span>}
          {provider.stale && <span className='quota-flag-stale'>Stale reading</span>}
        </div>
      </div>
      {children}
      {provider.data.length === 0 && !provider.error && (
        <p className='quota-provider-empty'>No quota data available.</p>
      )}
      {provider.error && <p className='quota-error' role='status'>{provider.error}</p>}
    </section>
  )
}

function RateWindows({ windows }: { windows: RateWindow[] }) {
  return windows.map((window) => (
    <div className='quota-row' key={window.period}>
      <div className='quota-row-copy'>
        <strong>{periodLabels[window.period]}</strong>
        <b>{formatPercent(window.remainingPercent)} remaining</b>
      </div>
      <QuotaBar
        label={`${formatPercent(window.remainingPercent)} remaining`}
        value={window.remainingPercent}
      />
      {window.resetsAt && <small>Reset {formatReset(window.resetsAt)}</small>}
    </div>
  ))
}

/** Names the plan window a meter measures, shared by every window-based provider. */
const periodLabels: Record<RateWindow['period'], string> = {
  '5h': '5-hour window',
  '7d': '7-day window',
  month: 'Monthly window',
}

function QuotaBar({ label, value }: { label: string; value: number }) {
  const bounded = Math.min(100, Math.max(0, value))
  return (
    <div
      aria-label={label}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(bounded)}
      className='quota-bar'
      role='progressbar'
    >
      <span style={{ width: `${bounded}%` }} />
    </div>
  )
}

function QuotaSkeleton() {
  return (
    <div aria-label='Loading quotas' className='quota-skeleton' role='status'>
      <span />
      <span />
      <span />
    </div>
  )
}

function formatRelativeDate(timestamp: number): string {
  const elapsedMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60_000))
  if (elapsedMinutes < 1) return 'just now'
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`
  return new Intl.DateTimeFormat(navigator.language, { dateStyle: 'short', timeStyle: 'short' })
    .format(timestamp)
}

function formatReset(timestamp: number): string {
  return new Intl.DateTimeFormat(navigator.language, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
    .format(timestamp)
}

function formatPercent(value: number): string {
  return `${
    new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(value)
  } %`
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 0 }).format(value)
}
