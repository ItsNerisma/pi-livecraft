import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject } from '../../../shared/types.ts'

export interface ToolCall {
  id: string
  name: string
  args: unknown
  inputLength?: number
}

export interface ToolResult {
  toolCallId: string
  toolName: string
  content: unknown
  isError: boolean
  details?: unknown
  deferredOutputLength?: number
}

export interface ToolExecutionUpdate {
  toolCallId: string
  toolName: string
  partialResult: ToolResult
}

export interface ToolCallUpdate {
  call: ToolCall
  contentIndex: number
  delta: string
  phase: 'start' | 'delta' | 'end'
}

export interface ToolExecution extends ToolCall {
  contentIndex?: number
  /** Retains delta-only JSON while public RPC omits partial assistant messages. */
  rawArguments?: string
  partialResult?: ToolResult
  result?: ToolResult
  status: 'generating' | 'running' | 'interrupted'
}

/** Extracts every tool call embedded in an assistant message's content array. */
export function toolCallsInMessage(message: JsonObject): ToolCall[] {
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return []

  return message.content.flatMap((part) => {
    const call = toolCallFromValue(part)
    return call ? [call] : []
  })
}

// Delta-only RPC updates have no structured arguments until their JSON is complete.
const emptyArguments = Object.freeze({})

/** Extracts each step of a tool call to track its raw arguments while they are generated. */
export function toolCallInUpdate(event: JsonObject): ToolCallUpdate | null {
  if (event.type !== 'message_update' || !isObject(event.assistantMessageEvent)) return null
  const update = event.assistantMessageEvent
  if (
    update.type !== 'toolcall_start' && update.type !== 'toolcall_delta'
    && update.type !== 'toolcall_end'
  ) return null
  if (!Number.isSafeInteger(update.contentIndex) || (update.contentIndex as number) < 0) return null

  const call = update.type === 'toolcall_end'
    ? toolCallFromValue(update.toolCall)
    : toolCallFromPartial(update.partial, update.contentIndex as number) ?? {
      id: '',
      name: '',
      args: emptyArguments,
    }
  if (!call) return null

  return {
    call,
    contentIndex: update.contentIndex as number,
    delta: update.type === 'toolcall_delta' && typeof update.delta === 'string' ? update.delta : '',
    phase: update.type === 'toolcall_start'
      ? 'start'
      : update.type === 'toolcall_delta'
      ? 'delta'
      : 'end',
  }
}

/** Applies a streaming step while preserving raw JSON and the call's final identity. */
export function applyToolCallUpdate(
  executions: ToolExecution[],
  update: ToolCallUpdate,
  draftId: string,
): ToolExecution[] {
  if (update.phase === 'start') {
    const previousInterrupted = executions.map((execution) =>
      execution.status === 'generating' && execution.contentIndex === update.contentIndex
        ? { ...execution, status: 'interrupted' as const }
        : execution
    )
    return [...previousInterrupted, {
      ...update.call,
      contentIndex: update.contentIndex,
      id: update.call.id || draftId,
      status: 'generating',
    }]
  }

  let matched = false
  const updated = executions.map((execution) => {
    if (
      matched || execution.status !== 'generating' || execution.contentIndex !== update.contentIndex
    ) return execution
    matched = true
    if (update.phase === 'end') return { ...execution, ...update.call, status: 'running' as const }

    const rawArguments = `${execution.rawArguments ?? ''}${update.delta}`
    const parsedArguments = parseToolArguments(rawArguments)
    return {
      ...execution,
      ...update.call,
      id: update.call.id || execution.id,
      args: parsedArguments ?? update.call.args,
      rawArguments,
    }
  })
  if (matched) return updated

  const rawArguments = update.phase === 'delta' ? update.delta : undefined
  return [...executions, {
    ...update.call,
    args: rawArguments ? parseToolArguments(rawArguments) ?? update.call.args : update.call.args,
    contentIndex: update.contentIndex,
    id: update.call.id || draftId,
    rawArguments,
    status: update.phase === 'end' ? 'running' : 'generating',
  }]
}

/** Keep live output until history can render both the call and its result without it. */
export function pendingHistoryExecutions(
  executions: ToolExecution[],
  messages: JsonObject[],
): ToolExecution[] {
  if (!executions.some((execution) => execution.result)) return executions
  const calls = new Set<string>()
  const results = new Set<string>()
  for (const message of messages) {
    for (const call of toolCallsInMessage(message)) calls.add(call.id)
    const result = toolResultInMessage(message)
    if (result) results.add(result.toolCallId)
  }
  const pending = executions.filter(({ id, result }) =>
    !result || !calls.has(id) || !results.has(id)
  )
  return pending.length === executions.length ? executions : pending
}

/** Freezes calls whose generation produced no end event. */
export function interruptToolCallGeneration(executions: ToolExecution[]): ToolExecution[] {
  if (!executions.some((execution) => execution.status === 'generating')) return executions
  return executions.map((execution) =>
    execution.status === 'generating'
      ? { ...execution, status: 'interrupted' }
      : execution
  )
}

/** Extracts a validated tool execution update that carries a partial result from Pi. */
export function toolExecutionUpdateInEvent(event: JsonObject): ToolExecutionUpdate | null {
  if (
    event.type !== 'tool_execution_update' || typeof event.toolCallId !== 'string'
    || typeof event.toolName !== 'string'
  ) return null
  const partial = event.partialResult
  if (!isObject(partial)) return null
  return {
    toolCallId: event.toolCallId,
    toolName: event.toolName,
    partialResult: {
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      content: partial.content,
      isError: false,
      details: isObject(partial.details) ? partial.details : undefined,
    },
  }
}

/** Keep the streamed preview in place while Pi starts the call with its final arguments. */
export function startToolExecution(executions: ToolExecution[], call: ToolCall): ToolExecution[] {
  const previous = executions.find(execution => execution.id === call.id)
  return [
    ...executions.filter(execution => execution.id !== call.id),
    { ...call, status: 'running', rawArguments: previous?.rawArguments },
  ]
}

/** Replaces the matching execution's partial result without touching executions that are already settled. */
export function applyToolExecutionUpdate(
  executions: ToolExecution[],
  update: ToolExecutionUpdate,
): ToolExecution[] {
  return executions.map((execution) => {
    if (execution.id !== update.toolCallId || execution.status !== 'running' || execution.result)
      return execution
    return { ...execution, partialResult: update.partialResult }
  })
}

/** Picks out a validated tool result from a toolResult message, or returns null. */
export function toolResultInMessage(message: JsonObject): ToolResult | null {
  if (
    message.role !== 'toolResult' || typeof message.toolCallId !== 'string'
    || typeof message.toolName !== 'string'
  ) return null
  return {
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    content: message.content,
    isError: message.isError === true,
    details: message.details,
    ...(typeof message.deferredOutputLength === 'number'
      ? { deferredOutputLength: message.deferredOutputLength }
      : {}),
  }
}

export function isToolCallPending(result: ToolResult | undefined): boolean {
  return result === undefined
}

export { toolContentText } from '../../../shared/tool-content.ts'

function toolCallFromValue(value: unknown): ToolCall | null {
  if (
    !isObject(value) || value.type !== 'toolCall' || typeof value.id !== 'string'
    || typeof value.name !== 'string'
  ) return null
  return {
    id: value.id,
    name: value.name,
    args: value.arguments,
    ...(typeof value.inputLength === 'number' ? { inputLength: value.inputLength } : {}),
  }
}

function toolCallFromPartial(value: unknown, contentIndex: number): ToolCall | null {
  if (!isObject(value) || !Array.isArray(value.content)) return null
  return toolCallFromValue(value.content[contentIndex])
}

function parseToolArguments(value: string): unknown | undefined {
  if (!value) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}
