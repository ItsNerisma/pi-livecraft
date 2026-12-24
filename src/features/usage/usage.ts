import type {
  ConversationMessage,
  RecentSession,
  SessionTranscript,
} from '../../../shared/types.ts'
import { messageUsage, type MessageUsage } from '../conversation/message-usage.ts'
import { toolCallsInMessage } from '../conversation/tool-protocol.ts'

export type UsagePeriod = 'day' | '7d' | '30d' | 'all'

export const usagePeriods: readonly UsagePeriod[] = ['day', '7d', '30d', 'all']
export const maxUsageSessions = 30
export const usageConcurrency = 2

export interface UsageCounters {
  /** Assistant responses included in this bucket, including responses without usage data. */
  responses: number
  /** Assistant responses whose Pi usage record was complete enough to aggregate. */
  usageResponses: number
  cost: number
  cacheMiss: number
  cacheRead: number
  cacheWrite: number
  output: number
  tools: number
  durationMs: number
  /** Responses that carried a finite non-negative `durationMs`. */
  measuredDurations: number
}

export interface ModelUsage extends UsageCounters {
  provider: string
  model: string
  label: string
}

export interface ProjectUsage extends UsageCounters {
  cwd: string
  models: ModelUsage[]
}

export interface PeriodUsage {
  period: UsagePeriod
  totals: UsageCounters
  projects: ProjectUsage[]
  /** Counted responses excluded from this window because they had no timestamp. */
  undatedResponses: number
  /** Inherited copies skipped from the aggregate totals for this period. */
  duplicatesSkipped: number
}

export interface SessionUsageSummary {
  sessionPath: string
  name: string
  cwd: string
  updatedAt: number
  parentSessionPath?: string
  /** The session's own active branch; inherited messages remain included here. */
  periods: Record<UsagePeriod, UsageCounters>
}

export interface UsageFailure {
  sessionPath: string
  name: string
  message: string
}

export interface UsageQuality {
  providedSessions: number
  uniqueSessions: number
  selectedSessions: number
  readSessions: number
  failedSessions: number
  observedResponses: number
  countedResponses: number
  duplicateResponsesSkipped: number
  /** Observed responses that had neither a response ID nor tool-call IDs to prove identity. */
  unidentifiableResponses: number
  generatedAt: number
  truncated: boolean
}

export interface UsageReport {
  quality: UsageQuality
  periods: Record<UsagePeriod, PeriodUsage>
  sessions: SessionUsageSummary[]
  failures: UsageFailure[]
}

export interface UsageScanProgress {
  total: number
  processed: number
  failed: number
}

export interface ScanUsageOptions {
  now?: number
  signal?: AbortSignal
  onProgress?: (progress: UsageScanProgress) => void
}

export type SessionTranscriptLoader = (sessionPath: string) => Promise<SessionTranscript>

interface ExtractedResponse {
  timestamp?: number
  provider?: string
  model?: string
  identity?: string
  usage: MessageUsage | null
  durationMs?: number
  toolCount: number
}

interface SessionScanResult {
  session: RecentSession
  responses?: ExtractedResponse[]
  failure?: string
}

interface ProjectAccumulator {
  cwd: string
  counters: UsageCounters
  models: Map<string, ModelUsage>
}

interface PeriodAccumulator {
  period: UsagePeriod
  totals: UsageCounters
  projects: Map<string, ProjectAccumulator>
  undatedResponses: number
  duplicatesSkipped: number
}

interface PeriodStarts {
  day: number | undefined
  '7d': number | undefined
  '30d': number | undefined
  all: number | undefined
}

/** Latest local midnight of the current day, or the first day of the requested window. */
export function usagePeriodStart(period: UsagePeriod, now: number): number | undefined {
  if (period === 'all') return undefined
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  if (period === 'day') return start.getTime()
  start.setDate(start.getDate() - (period === '7d' ? 6 : 29))
  return start.getTime()
}

/** Keeps the most recent occurrence of each session path and caps the scan. */
export function selectUsageSessions(sessions: readonly RecentSession[]): {
  provided: number
  unique: number
  selected: RecentSession[]
  truncated: boolean
} {
  const byPath = new Map<string, RecentSession>()
  for (const session of sessions) {
    if (!session.sessionPath) continue
    const existing = byPath.get(session.sessionPath)
    if (!existing || session.updatedAt > existing.updatedAt) {
      byPath.set(session.sessionPath, session)
    }
  }
  const uniqueSessions = [...byPath.values()].sort((left, right) =>
    right.updatedAt - left.updatedAt
    || left.name.localeCompare(right.name)
    || left.sessionPath.localeCompare(right.sessionPath)
  )
  const selected = uniqueSessions.slice(0, maxUsageSessions)
  return {
    provided: sessions.length,
    unique: uniqueSessions.length,
    selected,
    truncated: uniqueSessions.length > selected.length,
  }
}

/** Formats the provider/model pair used for grouping and display. */
export function usageModelLabel(provider?: string, model?: string): string {
  if (provider && model) return `${provider}/${model}`
  return model || provider || 'Unknown model'
}

/**
 * Reads at most 30 recent unique sessions and aggregates their assistant responses.
 *
 * Each transcript is reduced to compact usage metadata before the next one is
 * requested; messages and text never enter the returned report. Callers get `null`
 * when the signal aborts, and progress stops being reported from that point on.
 */
export async function scanRecentSessionsUsage(
  sessions: readonly RecentSession[],
  loadTranscript: SessionTranscriptLoader,
  options: ScanUsageOptions = {},
): Promise<UsageReport | null> {
  const now = options.now ?? Date.now()
  const selection = selectUsageSessions(sessions)
  const ordered = parentFirstOrder(selection.selected)
  const total = ordered.length
  const progress: UsageScanProgress = { total, processed: 0, failed: 0 }
  const emitProgress = (): void => {
    options.onProgress?.({ ...progress })
  }
  if (options.signal?.aborted) return null
  emitProgress()

  const results: Array<SessionScanResult | undefined> = new Array(total)
  let nextIndex = 0
  let aborted = false

  async function worker(): Promise<void> {
    while (!aborted) {
      if (options.signal?.aborted) {
        aborted = true
        return
      }
      const index = nextIndex
      nextIndex += 1
      if (index >= total) return
      const session = ordered[index]
      try {
        const transcript = await loadTranscript(session.sessionPath)
        if (options.signal?.aborted) {
          aborted = true
          return
        }
        results[index] = {
          session,
          responses: extractResponses(transcript.messages),
        }
      } catch (cause) {
        if (options.signal?.aborted) {
          aborted = true
          return
        }
        results[index] = { session, failure: failureMessage(cause) }
        progress.failed += 1
      }
      progress.processed += 1
      emitProgress()
    }
  }

  const workerCount = Math.min(usageConcurrency, total)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  if (aborted || options.signal?.aborted) return null

  const completed = results.filter((result): result is SessionScanResult => result !== undefined)
  return aggregateResponses(selection, ordered, completed, now)
}

function extractResponses(messages: readonly ConversationMessage[]): ExtractedResponse[] {
  const responses: ExtractedResponse[] = []
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    const calls = toolCallsInMessage(message)
    const toolIds = calls.flatMap((call) => call.id.trim() ? [call.id] : [])
    const toolIdsComplete = calls.length > 0 && toolIds.length === calls.length
    const provider = nonEmptyString(message.provider)
    const model = nonEmptyString(message.model)
    const responseId = nonEmptyString(message.responseId)
    const timestamp = finiteNumber(message.timestamp)
    const durationMs = nonNegativeNumber(message.durationMs)
    let identity: string | undefined
    if (responseId) {
      identity = `response:${provider ?? ''}\u0000${responseId}`
    } else if (toolIdsComplete) {
      identity = `tools:${provider ?? ''}\u0000${model ?? ''}\u0000${timestamp ?? ''}\u0000${
        toolIds.join('\u0000')
      }`
    }
    responses.push({
      ...(timestamp !== undefined ? { timestamp } : {}),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(identity ? { identity } : {}),
      usage: messageUsage(message),
      ...(durationMs !== undefined ? { durationMs } : {}),
      toolCount: calls.length,
    })
  }
  return responses
}

function parentFirstOrder(sessions: readonly RecentSession[]): RecentSession[] {
  const byPath = new Map(sessions.map((session) => [session.sessionPath, session] as const))
  const ordered: RecentSession[] = []
  const visited = new Set<string>()
  const visiting = new Set<string>()
  function visit(session: RecentSession): void {
    if (visited.has(session.sessionPath) || visiting.has(session.sessionPath)) return
    visiting.add(session.sessionPath)
    const parent = session.parentSessionPath
      ? byPath.get(session.parentSessionPath)
      : undefined
    if (parent) visit(parent)
    visiting.delete(session.sessionPath)
    visited.add(session.sessionPath)
    ordered.push(session)
  }
  for (const session of sessions) visit(session)
  return ordered
}

function aggregateResponses(
  selection: ReturnType<typeof selectUsageSessions>,
  ordered: readonly RecentSession[],
  completed: readonly SessionScanResult[],
  now: number,
): UsageReport {
  const starts: PeriodStarts = {
    day: usagePeriodStart('day', now),
    '7d': usagePeriodStart('7d', now),
    '30d': usagePeriodStart('30d', now),
    all: usagePeriodStart('all', now),
  }
  const accumulators: Record<UsagePeriod, PeriodAccumulator> = {
    day: createPeriodAccumulator('day'),
    '7d': createPeriodAccumulator('7d'),
    '30d': createPeriodAccumulator('30d'),
    all: createPeriodAccumulator('all'),
  }
  const summaries = new Map<string, SessionUsageSummary>()
  const failuresByPath = new Map<string, UsageFailure>()
  const seenIdentities = new Set<string>()
  let observedResponses = 0
  let countedResponses = 0
  let duplicateResponsesSkipped = 0
  let unidentifiableResponses = 0

  const resultByPath = new Map(completed.map((result) => [result.session.sessionPath, result]))
  for (const session of ordered) {
    const result = resultByPath.get(session.sessionPath)
    if (!result) continue
    if (result.failure !== undefined) {
      failuresByPath.set(session.sessionPath, {
        sessionPath: session.sessionPath,
        name: session.name,
        message: result.failure,
      })
      continue
    }
    const summary = createSessionSummary(session)
    summaries.set(session.sessionPath, summary)
    for (const response of result.responses ?? []) {
      observedResponses += 1
      const matchedPeriods = periodsForTimestamp(response.timestamp, starts)
      for (const period of matchedPeriods) {
        addResponse(summary.periods[period], response)
      }
      if (response.identity === undefined) unidentifiableResponses += 1
      const duplicate = response.identity !== undefined && seenIdentities.has(response.identity)
      if (duplicate) {
        duplicateResponsesSkipped += 1
        for (const period of matchedPeriods) {
          accumulators[period].duplicatesSkipped += 1
        }
        continue
      }
      if (response.identity !== undefined) seenIdentities.add(response.identity)
      countedResponses += 1
      if (response.timestamp === undefined) {
        for (const period of usagePeriods) {
          if (period !== 'all') accumulators[period].undatedResponses += 1
        }
      }
      for (const period of matchedPeriods) {
        addToPeriod(accumulators[period], session.cwd, response)
      }
    }
  }

  const periods: Record<UsagePeriod, PeriodUsage> = {
    day: finalizePeriod(accumulators.day),
    '7d': finalizePeriod(accumulators['7d']),
    '30d': finalizePeriod(accumulators['30d']),
    all: finalizePeriod(accumulators.all),
  }
  const sessions = selection.selected.flatMap((session) => {
    const summary = summaries.get(session.sessionPath)
    return summary ? [summary] : []
  })
  const failures = selection.selected.flatMap((session) => {
    const failure = failuresByPath.get(session.sessionPath)
    return failure ? [failure] : []
  })

  return {
    quality: {
      providedSessions: selection.provided,
      uniqueSessions: selection.unique,
      selectedSessions: selection.selected.length,
      readSessions: sessions.length,
      failedSessions: failures.length,
      observedResponses,
      countedResponses,
      duplicateResponsesSkipped,
      unidentifiableResponses,
      generatedAt: now,
      truncated: selection.truncated,
    },
    periods,
    sessions,
    failures,
  }
}

function periodsForTimestamp(
  timestamp: number | undefined,
  starts: PeriodStarts,
): UsagePeriod[] {
  if (timestamp === undefined) return ['all']
  return usagePeriods.filter((period) => {
    const start = starts[period]
    return start === undefined || timestamp >= start
  })
}

function createPeriodAccumulator(period: UsagePeriod): PeriodAccumulator {
  return {
    period,
    totals: emptyCounters(),
    projects: new Map(),
    undatedResponses: 0,
    duplicatesSkipped: 0,
  }
}

function createSessionSummary(session: RecentSession): SessionUsageSummary {
  return {
    sessionPath: session.sessionPath,
    name: session.name,
    cwd: session.cwd,
    updatedAt: session.updatedAt,
    ...(session.parentSessionPath ? { parentSessionPath: session.parentSessionPath } : {}),
    periods: {
      day: emptyCounters(),
      '7d': emptyCounters(),
      '30d': emptyCounters(),
      all: emptyCounters(),
    },
  }
}

function addToPeriod(
  accumulator: PeriodAccumulator,
  cwd: string,
  response: ExtractedResponse,
): void {
  addResponse(accumulator.totals, response)
  let project = accumulator.projects.get(cwd)
  if (!project) {
    project = { cwd, counters: emptyCounters(), models: new Map() }
    accumulator.projects.set(cwd, project)
  }
  addResponse(project.counters, response)
  const provider = response.provider ?? ''
  const model = response.model ?? ''
  const key = `${provider}\u0000${model}`
  let modelUsage = project.models.get(key)
  if (!modelUsage) {
    modelUsage = {
      ...emptyCounters(),
      provider,
      model,
      label: usageModelLabel(response.provider, response.model),
    }
    project.models.set(key, modelUsage)
  }
  addResponse(modelUsage, response)
}

function addResponse(target: UsageCounters, response: ExtractedResponse): void {
  target.responses += 1
  target.tools += response.toolCount
  if (response.usage) {
    target.usageResponses += 1
    target.cost += response.usage.cost
    target.cacheMiss += response.usage.cacheMiss
    target.cacheRead += response.usage.cacheRead
    target.cacheWrite += response.usage.cacheWrite
    target.output += response.usage.output
  }
  if (response.durationMs !== undefined) {
    target.measuredDurations += 1
    target.durationMs += response.durationMs
  }
}

function finalizePeriod(accumulator: PeriodAccumulator): PeriodUsage {
  const projects = [...accumulator.projects.values()]
    .sort(compareCostThenResponsesThenLabel(
      (project) => project.counters,
      (project) => project.cwd,
    ))
    .map((project) => ({
      cwd: project.cwd,
      ...project.counters,
      models: [...project.models.values()]
        .sort(compareCostThenResponsesThenLabel(
          (model) => model,
          (model) => model.label,
        ))
        .map((model) => ({ ...model })),
    }))
  return {
    period: accumulator.period,
    totals: { ...accumulator.totals },
    projects,
    undatedResponses: accumulator.undatedResponses,
    duplicatesSkipped: accumulator.duplicatesSkipped,
  }
}

function compareCostThenResponsesThenLabel<T>(
  counters: (value: T) => UsageCounters,
  label: (value: T) => string,
): (left: T, right: T) => number {
  return (left, right) => {
    const leftCounters = counters(left)
    const rightCounters = counters(right)
    return rightCounters.cost - leftCounters.cost
      || rightCounters.responses - leftCounters.responses
      || label(left).localeCompare(label(right))
  }
}

function emptyCounters(): UsageCounters {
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

function failureMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message.trim()
  return 'Unable to read session transcript.'
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}
