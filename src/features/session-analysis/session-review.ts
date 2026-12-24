import { isObject } from '../../../shared/is-object.ts'
import { toolFilePath } from '../conversation/tool-presentation.ts'

export interface ToolTarget {
  kind: 'tool'
  id: string
}

export interface MessageTarget {
  kind: 'message'
  index: number
}

export type ReviewTarget = ToolTarget | MessageTarget

export type ToolOutcome = 'pending' | 'failed' | 'completed' | 'unknown'

export interface ReviewedFile {
  path: string
  target: ToolTarget
  exactDiff: boolean
}

export interface ReviewedCommand {
  command?: string
  outcome: ToolOutcome
  target: ReviewTarget
  exitCode?: number
  cancelled: boolean
}

export interface ReviewedFailure {
  name: string
  label?: string
  target: ToolTarget
}

export interface ReviewedRequest {
  number: number
  requestMessageIndex: number
  title: string
  cost: number
  costAvailable: boolean
  durationMs?: number
  modelCallCount: number
  toolCallCount: number
  failedToolCalls: number
  complete: boolean
  filesRead: ReviewedFile[]
  filesModified: ReviewedFile[]
  commands: ReviewedCommand[]
  failures: ReviewedFailure[]
  missingDetails: number
  deferredResults: number
  partial: boolean
}

export interface SessionReview {
  requests: ReviewedRequest[]
  partial: boolean
  missingDetails: number
  deferredResults: number
  unobservedToolCalls: number
}

export interface CountComparison {
  a: number
  b: number
  delta: number
}

export interface ValueComparison {
  a?: number
  b?: number
  delta?: number
}

export interface ReviewComparison {
  cost: ValueComparison
  durationMs: ValueComparison
  filesRead: CountComparison
  filesModified: CountComparison
  commands: CountComparison
  toolCalls: CountComparison
  failures: CountComparison
  /** Paths read or modified in B and absent from A's scope, sorted. */
  addedFiles: string[]
  partial: boolean
}

export interface ReviewRequestSource {
  messageIndex: number
  number: number
  title: string
  cost: number
  costAvailable: boolean
  durationMs?: number
  modelCallCount: number
  toolCallCount: number
  failedToolCalls: number
  complete: boolean
}

export interface ReviewToolSource {
  sequence: number
  requestMessageIndex: number
  id: string
  name: string
  args: unknown
  outcome: Exclude<ToolOutcome, 'unknown'>
  exactDiff: boolean
  resultDeferred: boolean
}

export interface ReviewBashExecutionSource {
  sequence: number
  requestMessageIndex: number
  messageIndex: number
  command?: string
  exitCode?: number
  cancelled: boolean
}

interface MutableModifiedFile {
  path: string
  latestTarget: ToolTarget
  diffTarget?: ToolTarget
}

interface SequencedCommand extends ReviewedCommand {
  sequence: number
}

interface ReviewAccumulator {
  source: ReviewRequestSource
  readFiles: Map<string, ReviewedFile>
  modifiedFiles: Map<string, MutableModifiedFile>
  commands: SequencedCommand[]
  failures: ReviewedFailure[]
  missingDetails: number
  deferredResults: number
}

const fileTools = new Set(['read', 'edit', 'write'])

/**
 * Builds read-only per-request checkpoints from observed tool calls and shell entries.
 * Only successful edit/write calls count as file modifications, and exact diffs come
 * from Pi's recorded result details rather than reconstructed changes.
 */
export function buildSessionReview(
  requests: readonly ReviewRequestSource[],
  tools: readonly ReviewToolSource[],
  bashExecutions: readonly ReviewBashExecutionSource[],
  totalToolCalls: number,
): SessionReview {
  const accumulators = new Map<number, ReviewAccumulator>()
  const ordered: ReviewAccumulator[] = []
  for (const source of requests) {
    const accumulator: ReviewAccumulator = {
      source,
      readFiles: new Map(),
      modifiedFiles: new Map(),
      commands: [],
      failures: [],
      missingDetails: 0,
      deferredResults: 0,
    }
    accumulators.set(source.messageIndex, accumulator)
    ordered.push(accumulator)
  }
  for (const tool of tools) {
    const accumulator = accumulators.get(tool.requestMessageIndex)
    if (accumulator) recordTool(accumulator, tool)
  }
  for (const execution of bashExecutions) {
    const accumulator = accumulators.get(execution.requestMessageIndex)
    if (accumulator) recordBashExecution(accumulator, execution)
  }

  const reviewed = ordered.map((accumulator): ReviewedRequest => ({
    number: accumulator.source.number,
    requestMessageIndex: accumulator.source.messageIndex,
    title: accumulator.source.title,
    cost: accumulator.source.cost,
    costAvailable: accumulator.source.costAvailable,
    durationMs: accumulator.source.durationMs,
    modelCallCount: accumulator.source.modelCallCount,
    toolCallCount: accumulator.source.toolCallCount,
    failedToolCalls: accumulator.source.failedToolCalls,
    complete: accumulator.source.complete,
    filesRead: [...accumulator.readFiles.values()].sort(comparePath),
    filesModified: [...accumulator.modifiedFiles.values()]
      .map((file) => ({
        path: file.path,
        target: file.diffTarget ?? file.latestTarget,
        exactDiff: file.diffTarget !== undefined,
      }))
      .sort(comparePath),
    commands: [...accumulator.commands]
      .sort((left, right) => left.sequence - right.sequence)
      .map((command) => ({
        command: command.command,
        outcome: command.outcome,
        target: command.target,
        exitCode: command.exitCode,
        cancelled: command.cancelled,
      })),
    failures: accumulator.failures,
    missingDetails: accumulator.missingDetails,
    deferredResults: accumulator.deferredResults,
    partial: accumulator.missingDetails > 0 || accumulator.deferredResults > 0,
  }))
  const missingDetails = reviewed.reduce((total, request) => total + request.missingDetails, 0)
  const deferredResults = reviewed.reduce((total, request) => total + request.deferredResults, 0)
  const unobservedToolCalls = Math.max(0, totalToolCalls - tools.length)
  return {
    requests: reviewed,
    partial: reviewed.some((request) => request.partial) || unobservedToolCalls > 0,
    missingDetails,
    deferredResults,
    unobservedToolCalls,
  }
}

function recordTool(accumulator: ReviewAccumulator, tool: ReviewToolSource): void {
  if (tool.resultDeferred) accumulator.deferredResults += 1
  const path = fileTools.has(tool.name) ? toolFilePath(tool.args) : null
  const command = tool.name === 'bash' ? bashCommand(tool.args) : undefined
  const settled = tool.outcome !== 'pending'
  const detailMissing = !isObject(tool.args)
    || (settled && fileTools.has(tool.name) && !path)
    || (settled && tool.name === 'bash' && !command)
  if (detailMissing) accumulator.missingDetails += 1
  const target: ToolTarget = { kind: 'tool', id: tool.id }

  if (tool.name === 'read') {
    if (tool.outcome === 'completed' && path)
      accumulator.readFiles.set(path, { path, target, exactDiff: false })
    else if (tool.outcome === 'failed')
      accumulator.failures.push({ name: tool.name, label: path ?? undefined, target })
    return
  }
  if (tool.name === 'edit' || tool.name === 'write') {
    if (tool.outcome === 'completed' && path) {
      const modified = accumulator.modifiedFiles.get(path) ?? { path, latestTarget: target }
      modified.latestTarget = target
      if (tool.exactDiff) modified.diffTarget = target
      accumulator.modifiedFiles.set(path, modified)
    } else if (tool.outcome === 'failed') {
      accumulator.failures.push({ name: tool.name, label: path ?? undefined, target })
    }
    return
  }
  if (tool.name === 'bash') {
    accumulator.commands.push({
      sequence: tool.sequence,
      command,
      outcome: tool.outcome,
      target,
      cancelled: false,
    })
    return
  }
  if (tool.outcome === 'failed')
    accumulator.failures.push({
      name: tool.name,
      label: toolFilePath(tool.args) ?? undefined,
      target,
    })
}

function recordBashExecution(
  accumulator: ReviewAccumulator,
  execution: ReviewBashExecutionSource,
): void {
  const outcome: ToolOutcome = execution.cancelled
    ? 'failed'
    : execution.exitCode === undefined
    ? 'unknown'
    : execution.exitCode === 0
    ? 'completed'
    : 'failed'
  if (
    execution.command === undefined
    || (!execution.cancelled && execution.exitCode === undefined)
  ) accumulator.missingDetails += 1
  accumulator.commands.push({
    sequence: execution.sequence,
    command: execution.command,
    outcome,
    target: { kind: 'message', index: execution.messageIndex },
    exitCode: execution.exitCode,
    cancelled: execution.cancelled,
  })
}

/** Formats a command's observed outcome without turning missing exit data into success. */
export function commandStatusLabel(command: ReviewedCommand): string {
  if (command.cancelled) return 'Cancelled'
  if (command.outcome === 'pending') return 'In progress'
  if (command.outcome === 'failed')
    return command.exitCode === undefined ? 'Failed' : `Failed · exit ${command.exitCode}`
  if (command.outcome === 'completed')
    return command.exitCode === undefined ? 'Completed' : `Completed · exit ${command.exitCode}`
  return 'Status unavailable'
}

/** Builds the readable request label shared by comparison selectors and tests. */
export function requestOptionLabel(request: ReviewedRequest): string {
  return `#${request.number} · ${request.title}`
}

/** Explains which parts of the review are incomplete, or returns undefined for complete data. */
export function partialReviewSummary(review: SessionReview): string | undefined {
  if (!review.partial) return undefined
  const parts: string[] = []
  if (review.missingDetails > 0)
    parts.push(
      review.missingDetails === 1
        ? '1 recorded action has incomplete details in this snapshot'
        : `${review.missingDetails} recorded actions have incomplete details in this snapshot`,
    )
  if (review.deferredResults > 0)
    parts.push(
      review.deferredResults === 1
        ? '1 tool result is a preview without full output or diff details'
        : `${review.deferredResults} tool results are previews without full output or diff details`,
    )
  if (review.unobservedToolCalls > 0)
    parts.push(
      review.unobservedToolCalls === 1
        ? '1 tool call is missing from the analyzed history'
        : `${review.unobservedToolCalls} tool calls are missing from the analyzed history`,
    )
  return parts.length > 0 ? `${parts.join('; ')}.` : 'Some recorded details are incomplete.'
}

/** Compares two observed requests; deltas exist only when both sides were measured. */
export function compareRequestReviews(a: ReviewedRequest, b: ReviewedRequest): ReviewComparison {
  const aCost = a.costAvailable ? a.cost : undefined
  const bCost = b.costAvailable ? b.cost : undefined
  return {
    cost: {
      a: aCost,
      b: bCost,
      ...(aCost !== undefined && bCost !== undefined ? { delta: bCost - aCost } : {}),
    },
    durationMs: {
      a: a.durationMs,
      b: b.durationMs,
      ...(a.durationMs !== undefined && b.durationMs !== undefined
        ? { delta: b.durationMs - a.durationMs }
        : {}),
    },
    filesRead: countComparison(a.filesRead.length, b.filesRead.length),
    filesModified: countComparison(a.filesModified.length, b.filesModified.length),
    commands: countComparison(a.commands.length, b.commands.length),
    toolCalls: countComparison(a.toolCallCount, b.toolCallCount),
    failures: countComparison(a.failedToolCalls, b.failedToolCalls),
    addedFiles: addedPaths(a, b),
    partial: a.partial || b.partial,
  }
}

function countComparison(a: number, b: number): CountComparison {
  return { a, b, delta: b - a }
}

function addedPaths(a: ReviewedRequest, b: ReviewedRequest): string[] {
  const aScope = new Set([...a.filesRead, ...a.filesModified].map((file) => file.path))
  return [...new Set([...b.filesRead, ...b.filesModified].map((file) => file.path))]
    .filter((path) => !aScope.has(path))
    .sort((left, right) => left.localeCompare(right))
}

function bashCommand(args: unknown): string | undefined {
  return isObject(args) && typeof args.command === 'string' && args.command.trim().length > 0
    ? args.command
    : undefined
}

function comparePath(a: { path: string }, b: { path: string }): number {
  return a.path.localeCompare(b.path)
}
