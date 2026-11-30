import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { isObject } from '../shared/is-object.ts'
import { parseClaudeUsage, parseCopilotUsage, parseOpenAiUsage } from '../shared/quota-parsers.ts'
import {
  claudeUsageIntervalMs,
  quotaProviderRefreshAllowed,
  quotaRefreshAllowed,
} from '../shared/quota-refresh.ts'
import type {
  CopilotQuotaWindow,
  QuotaProviderReport,
  QuotaReport,
  RateWindow,
} from '../shared/types.ts'

const statusKey = 'pi-livecraft.quotas'
const timeoutMs = 15_000

/** Keeps the last Claude reading so a refresh never breaches that endpoint's request budget. */
interface ClaudeUsageCache {
  fetchedAt: number
  report?: QuotaProviderReport<RateWindow>
}

/** Registers a silent RPC command that publishes only normalized quotas to Pi Livecraft. */
export default function registerQuotas(pi: ExtensionAPI): void {
  let lastRefreshAt = 0
  let lastReport: QuotaReport | undefined
  let pendingRefresh: Promise<void> | undefined
  const claudeUsage: ClaudeUsageCache = { fetchedAt: 0 }

  /** Deduplicates requests and spaces automatic snapshots without limiting manual clicks. */
  function refresh(ctx: ExtensionContext, automatic: boolean): Promise<void> {
    const now = Date.now()
    if (!quotaRefreshAllowed(lastRefreshAt, automatic, now)) {
      if (lastReport) ctx.ui.setStatus(statusKey, JSON.stringify(lastReport))
      return Promise.resolve()
    }
    lastRefreshAt = now
    pendingRefresh ??= publishQuotaReport(ctx, claudeUsage)
      .then((report) => {
        lastReport = report
      })
      .finally(() => {
        pendingRefresh = undefined
      })
    return pendingRefresh
  }

  pi.on('session_start', (_event, ctx) => {
    void refresh(ctx, true)
  })
  pi.registerCommand('livecraft-quotas', {
    description: 'Refresh Pi Livecraft quotas',
    handler: async (args, ctx) => refresh(ctx, args.trim() === 'auto'),
  })
}

async function publishQuotaReport(
  ctx: ExtensionContext,
  claudeUsage: ClaudeUsageCache,
): Promise<QuotaReport> {
  const [claude, openai, copilot] = await Promise.all([
    readClaudeQuotas(ctx, claudeUsage),
    fetchOpenAiQuotas(ctx),
    fetchCopilotQuotas(ctx),
  ])
  const report: QuotaReport = {
    protocol: 'pi-livecraft.quotas',
    version: 2,
    refreshedAt: Date.now(),
    claude,
    openai,
    copilot,
  }
  ctx.ui.setStatus(statusKey, JSON.stringify(report))
  return report
}

/** Reuses the last Claude reading until its own minimum interval has elapsed. */
async function readClaudeQuotas(
  ctx: ExtensionContext,
  cache: ClaudeUsageCache,
): Promise<QuotaProviderReport<RateWindow>> {
  const now = Date.now()
  if (!quotaProviderRefreshAllowed(cache.fetchedAt, claudeUsageIntervalMs, now))
    return cache.report ?? failure('Claude usage has not been read yet.')
  cache.fetchedAt = now
  cache.report = await fetchClaudeQuotas(ctx)
  return cache.report
}

/** Reads subscription windows through the undocumented Claude usage endpoint. */
async function fetchClaudeQuotas(
  ctx: ExtensionContext,
): Promise<QuotaProviderReport<RateWindow>> {
  try {
    const auth = await ctx.modelRegistry.getProviderAuth('anthropic')
    const credential = await oauthCredential(ctx, 'anthropic')
    const token = auth?.auth.apiKey
    if (!credential) return disconnected()
    if (!token) return failure('The Anthropic subscription connection is unavailable in Pi.')
    const data = await fetchJson('https://api.anthropic.com/api/oauth/usage', {
      Authorization: `Bearer ${token}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'User-Agent': 'claude-code/2.0.0',
      Accept: 'application/json',
    })
    return { connected: true, ok: true, data: parseClaudeUsage(data) }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch Claude quotas.'))
  }
}

/** Resolves OAuth through Pi before calling the Codex usage endpoint. */
async function fetchOpenAiQuotas(
  ctx: ExtensionContext,
): Promise<QuotaProviderReport<RateWindow>> {
  try {
    const auth = await ctx.modelRegistry.getProviderAuth('openai-codex')
    const credential = await oauthCredential(ctx, 'openai-codex')
    const token = auth?.auth.apiKey
    const accountId = stringField(credential, 'accountId')
    if (!credential) return disconnected()
    if (!token || !accountId) return failure('OpenAI Codex connection is unavailable in Pi.')
    const data = await fetchJson('https://chatgpt.com/backend-api/wham/usage', {
      Authorization: `Bearer ${token}`,
      'ChatGPT-Account-Id': accountId,
      Accept: 'application/json',
      Origin: 'https://chatgpt.com',
      Referer: 'https://chatgpt.com/',
    })
    return { connected: true, ok: true, data: parseOpenAiUsage(data) }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch OpenAI quotas.'))
  }
}

/** Uses the GitHub OAuth token held by Pi, not the Copilot proxy token. */
async function fetchCopilotQuotas(
  ctx: ExtensionContext,
): Promise<QuotaProviderReport<CopilotQuotaWindow>> {
  try {
    await ctx.modelRegistry.getProviderAuth('github-copilot')
    const credential = await oauthCredential(ctx, 'github-copilot')
    const token = stringField(credential, 'refresh')
    if (!credential) return disconnected()
    if (!token) return failure('GitHub Copilot connection is unavailable in Pi.')
    const data = await fetchJson('https://api.github.com/copilot_internal/user', {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': 'GitHubCopilotChat/0.35.0',
      'Editor-Version': 'vscode/1.107.0',
      'Editor-Plugin-Version': 'copilot-chat/0.35.0',
      'Copilot-Integration-Id': 'vscode-chat',
    })
    return { connected: true, ok: true, data: parseCopilotUsage(data) }
  } catch (error) {
    return failure(fetchError(error, 'Unable to fetch Copilot quotas.'))
  }
}

async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/** Reads the credential held by the Pi runtime without accessing its storage file. */
async function readCredential(ctx: ExtensionContext, provider: string): Promise<unknown> {
  const registry = ctx.modelRegistry as unknown as {
    runtime?: { credentials?: { read?: (providerId: string) => Promise<unknown> } }
  }
  const read = registry.runtime?.credentials?.read
  return read ? read.call(registry.runtime?.credentials, provider) : undefined
}

/** Reads the subscription credential Pi holds, so API-key authentication stays out of quotas. */
async function oauthCredential(
  ctx: ExtensionContext,
  provider: string,
): Promise<Record<string, unknown> | undefined> {
  const credential = object(await readCredential(ctx, provider))
  return credential?.type === 'oauth' ? credential : undefined
}

function object(value: unknown): Record<string, unknown> | undefined {
  return isObject(value) ? value : undefined
}

function stringField(value: unknown, key: string): string | undefined {
  const field = object(value)?.[key]
  return typeof field === 'string' && field ? field : undefined
}

/** A provider Pi holds no subscription credential for, which the interface hides. */
function disconnected<T>(): QuotaProviderReport<T> {
  return { connected: false }
}

function failure<T>(error: string): QuotaProviderReport<T> {
  return { connected: true, ok: false, error }
}

function fetchError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.name === 'TimeoutError') return 'The quota request timed out.'
  if (error instanceof Error && /^HTTP \d{3}$/.test(error.message))
    return `${fallback} (${error.message})`
  return fallback
}
