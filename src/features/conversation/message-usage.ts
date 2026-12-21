import type { JsonObject } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import { toolCallsInMessage } from './tool-protocol.ts'

export interface MessageUsage {
  cacheMiss: number
  cacheRead: number
  cacheWrite: number
  cost: number
  output: number
}

/** Extracts final counters associated with a Pi response or tool result. */
export function messageUsage(message: JsonObject): MessageUsage | null {
  const usage = isObject(message.usage) ? message.usage : null
  const cost = usage && isObject(usage.cost) ? usage.cost : null
  if (
    !usage || !cost || !isNumber(usage.input) || !isNumber(usage.cacheRead) || !isNumber(
      usage.output,
    ) || !isNumber(cost.total)
  ) return null
  return {
    cacheMiss: usage.input,
    cacheRead: usage.cacheRead,
    cacheWrite: isNumber(usage.cacheWrite) ? usage.cacheWrite : 0,
    cost: cost.total,
    output: usage.output,
  }
}

export function formatTurnCost(value: number): string {
  const digits = value < 0.01 ? 4 : 2
  return `$${
    new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
      .format(value)
  }`
}

export function formatTokens(value: number): string {
  return value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)
}

/** Associates each agent turn with the billed counters from its assistant response.
 * When resolvedCallIds is provided, only returns usage for messages whose tool calls
 * have all been resolved (result received). */
export function turnUsageByMessage(
  messages: JsonObject[],
  resolvedCallIds?: ReadonlySet<string>,
): Map<number, MessageUsage> {
  return new Map(messages.flatMap((message, index) => {
    const usage = message.role === 'assistant' ? messageUsage(message) : null
    if (!usage) return []
    if (resolvedCallIds !== undefined) {
      const calls = toolCallsInMessage(message)
      if (calls.length > 0 && calls.some((call) => !resolvedCallIds.has(call.id))) return []
    }
    return [[index, usage] as const]
  }))
}

export interface RequestUsage {
  firstTurn: number
  lastTurn: number
  tools: number
  durationMs?: number
  usage: MessageUsage
}

/** Group billed turns between user prompts without changing the indexes used by plans and analysis. */
export function requestUsageByMessage(
  messages: JsonObject[],
  turns: ReadonlyMap<number, MessageUsage>,
): Map<number, RequestUsage> {
  const summaries = new Map<number, RequestUsage>()
  let current: RequestUsage | undefined
  let lastIndex = -1
  let turnNumber = 0
  messages.forEach((message, index) => {
    if (message.role === 'user') {
      if (current) summaries.set(lastIndex, current)
      current = undefined
      return
    }
    const usage = turns.get(index)
    if (!usage) return
    lastIndex = index
    turnNumber++
    const duration = message.durationMs
    const tools = toolCallsInMessage(message).length
    if (!current) {
      current = {
        firstTurn: turnNumber,
        lastTurn: turnNumber,
        tools,
        durationMs: isNumber(duration) ? duration : undefined,
        usage: { ...usage },
      }
      return
    }
    current.lastTurn = turnNumber
    current.tools += tools
    // A partial duration would look like a measurement of the whole request.
    current.durationMs = current.durationMs !== undefined && isNumber(duration)
      ? current.durationMs + duration
      : undefined
    current.usage.cacheRead += usage.cacheRead
    current.usage.cacheMiss += usage.cacheMiss
    current.usage.cacheWrite += usage.cacheWrite
    current.usage.output += usage.output
    current.usage.cost += usage.cost
  })
  if (current) summaries.set(lastIndex, current)
  return summaries
}

/** Formats a date as a local 24-hour clock time (hh:mm:ss). */
export function formatClockTime(date: Date): string | null {
  if (Number.isNaN(date.getTime())) return null
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** Formats an observed millisecond duration for display. */
export function formatDuration(value: number): string {
  if (value < 1000) return `${Math.round(value)} ms`
  return `${
    new Intl.NumberFormat(navigator.language, { maximumFractionDigits: 1 }).format(value / 1000)
  } s`
}
function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}
