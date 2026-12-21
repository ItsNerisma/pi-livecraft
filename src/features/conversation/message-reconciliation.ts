import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { messageText } from './message-display.ts'
import { toolCallsInMessage, type ToolCall } from './tool-protocol.ts'

export type AssistantTurnPart = { kind: 'message'; message: JsonObject } | {
  kind: 'tool'
  call: ToolCall
}

export interface PendingPrompt {
  behavior: 'steer' | 'followUp'
  message: string
  /** Pi's queue events omit attachments. Only a matching local text send can be recalled. */
  localText?: 'sending' | 'queued'
}

/** Keep a dequeued preview until history catches up, but revoke its actions immediately. */
export function reconcilePromptQueue(
  current: PendingPrompt[],
  queue: PendingPrompt[],
): PendingPrompt[] {
  const previous = current[0]
  if (current.length === 1 && previous.localText) {
    if (!queue.length) return [{ behavior: previous.behavior, message: previous.message }]
    if (
      queue.length === 1 && queue[0].behavior === previous.behavior
      && queue[0].message === previous.message
    )
      return previous.localText === 'queued' ? current : [{ ...previous, localText: 'queued' }]
  }
  return queue.length >= current.length ? queue : current
}

/** Pi reports both queues in full and delivers steering before follow-ups. */
export function queuedPrompts(steering: unknown[], followUp: unknown[]): PendingPrompt[] {
  const prompts: PendingPrompt[] = []
  for (const message of steering) {
    if (typeof message === 'string') prompts.push({ behavior: 'steer', message })
  }
  for (const message of followUp) {
    if (typeof message === 'string') prompts.push({ behavior: 'followUp', message })
  }
  return prompts
}

/** Only newly appended user messages can consume a placeholder, once per occurrence. */
export function pendingPromptsAfterSnapshot(
  pending: PendingPrompt[],
  messages: JsonObject[],
  previousLength: number,
): PendingPrompt[] {
  for (let i = previousLength; pending.length && i < messages.length; i++) {
    const message = messages[i]
    if (message.role !== 'user') continue
    const text = messageText(message.content)
    const index = pending.findIndex((prompt) => prompt.message === text)
    if (index >= 0) pending = pending.toSpliced(index, 1)
  }
  return pending
}

export interface LiveMessage {
  id: string
  message: JsonObject
  streaming: boolean
}

export type ConversationMessageEntry =
  | { key: string; message: JsonObject; source: 'history'; historyIndex: number }
  | { key: string; message: JsonObject; source: 'live'; streaming: boolean }

/** Starts a streamed assistant message after settling the previous live message. */
export function startLiveAssistantMessage(
  liveMessages: LiveMessage[],
  id: string,
  message: JsonObject,
): LiveMessage[] {
  const settled = liveMessages.map((live) => live.streaming ? { ...live, streaming: false } : live)
  return [...settled, { id, message, streaming: true }]
}

/** Settles one live message without changing its identity or content. */
export function settleLiveMessage(liveMessages: LiveMessage[], index: number): LiveMessage[] {
  const live = liveMessages[index]
  if (!live?.streaming) return liveMessages
  const settled = [...liveMessages]
  settled[index] = { ...live, streaming: false }
  return settled
}

/** Matches assistant messages by role, timestamp when available, and serialized content. */
export function sameAssistantMessage(left: JsonObject, right: JsonObject): boolean {
  if (left.role !== 'assistant' || right.role !== 'assistant') return false
  if (
    typeof left.timestamp === 'number' && typeof right.timestamp === 'number'
    && left.timestamp !== right.timestamp
  ) return false
  const a = left.content ?? left.output
  const b = right.content ?? right.output
  if (a === undefined || b === undefined) return false
  if (a === b) return true
  if (typeof a === 'string' || typeof b === 'string') return false
  // Without a timestamp, reject unrelated blocks before serializing either payload.
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = a.length - 1; i >= 0; i--) {
      const x = a[i]
      const y = b[i]
      if (!isObject(x) || !isObject(y)) continue
      if (x.type !== y.type) return false
      if (x.type === 'text' && x.text !== y.text) return false
      if (x.type === 'thinking' && x.thinking !== y.thinking) return false
      if (x.type === 'toolCall' && x.id !== y.id) return false
    }
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

/** Extracts the concatenated text from a user message's content, or null when no text is present. */
function extractUserText(message: JsonObject): string | null {
  if (message.role !== 'user') return null
  return messageText(message.content) || null
}

/** Optimistic users match by text because Pi assigns the authoritative timestamp. */
export function sameMessage(left: JsonObject, right: JsonObject): boolean {
  if (left.role === 'assistant') return sameAssistantMessage(left, right)
  const text = extractUserText(left)
  return text !== null && text === extractUserText(right)
}

type HistoryEntry = Extract<ConversationMessageEntry, { source: 'history' }>
type LiveEntry = Extract<ConversationMessageEntry, { source: 'live' }>

/** Index once per snapshot, without retaining serialized copies of assistant content. */
export function indexConversationHistory(messages: JsonObject[]) {
  const users = new Map<string, number[]>()
  const assistants = new Map<number, number[]>()
  const undated: number[] = []
  const entries = messages.map((message, historyIndex): HistoryEntry => {
    const text = extractUserText(message)
    if (text !== null) {
      const indexes = users.get(text) ?? []
      indexes.push(historyIndex)
      users.set(text, indexes)
    } else if (message.role === 'assistant') {
      if (typeof message.timestamp === 'number') {
        const indexes = assistants.get(message.timestamp) ?? []
        indexes.push(historyIndex)
        assistants.set(message.timestamp, indexes)
      } else undated.push(historyIndex)
    }
    return {
      key: `history-${String(message.timestamp ?? '')}-${historyIndex}`,
      message,
      source: 'history',
      historyIndex,
    }
  })
  return { entries, users, assistants, undated }
}

/** Pair duplicates in arrival order. A missing timestamp on either side is a wildcard. */
export function reconcileLiveMessages(
  history: ReturnType<typeof indexConversationHistory>,
  liveMessages: LiveMessage[],
) {
  const matched = new Map<number, string>()
  const pending: LiveEntry[] = []
  for (const { id, message, streaming } of liveMessages) {
    let index: number | undefined
    if (message.role === 'assistant') {
      const matches = (i: number) =>
        !matched.has(i)
        && sameAssistantMessage(history.entries[i].message, message)
      if (typeof message.timestamp === 'number') {
        index = history.assistants.get(message.timestamp)?.find(matches)
        const earlier = history.undated.find((i) =>
          (index === undefined || i < index) && matches(i)
        )
        index = earlier ?? index
      } else {
        const entry = history.entries.find(({ historyIndex }) => matches(historyIndex))
        index = entry?.historyIndex
      }
    } else {
      const text = extractUserText(message)
      if (text !== null) index = history.users.get(text)?.find((i) => !matched.has(i))
    }
    if (index !== undefined) matched.set(index, id)
    else pending.push({ key: id, message, source: 'live', streaming })
  }
  return { matched, pending }
}

/** Materialize only the mounted suffix while preserving the original history indexes. */
export function renderedConversationEntries(
  entries: HistoryEntry[],
  { matched, pending }: ReturnType<typeof reconcileLiveMessages>,
  start: number,
): ConversationMessageEntry[] {
  const rendered: ConversationMessageEntry[] = []
  for (let i = start; i < entries.length; i++) {
    const key = matched.get(i)
    rendered.push(key === undefined ? entries[i] : { ...entries[i], key })
  }
  return rendered.concat(pending)
}

/** Merges history and streamed messages while retaining each streamed message's React identity. */
export function conversationMessageEntries(
  historyMessages: JsonObject[],
  liveMessages: LiveMessage[],
): ConversationMessageEntry[] {
  const history = indexConversationHistory(historyMessages)
  return renderedConversationEntries(
    history.entries,
    reconcileLiveMessages(history, liveMessages),
    0,
  )
}

/** Share settled payloads with the snapshot while preserving live keys and the active stream index. */
export function shareHistoryMessages(
  liveMessages: LiveMessage[],
  entries: ConversationMessageEntry[],
): LiveMessage[] {
  if (!liveMessages.length) return liveMessages
  const byId = new Map(liveMessages.map((live, index) => [live.id, index]))
  let shared = liveMessages
  for (const entry of entries) {
    if (entry.source !== 'history') continue
    const index = byId.get(entry.key)
    if (index === undefined) continue
    const live = liveMessages[index]
    if (live.streaming || live.message === entry.message) continue
    if (shared === liveMessages) shared = [...liveMessages]
    shared[index] = { ...live, message: entry.message }
  }
  return shared
}

/** Returns assistant content before the tool calls belonging to that message. */
export function assistantTurnParts(message: JsonObject): AssistantTurnPart[] {
  return [
    { kind: 'message', message },
    ...toolCallsInMessage(message).map((call) => ({ kind: 'tool' as const, call })),
  ]
}
