import type { JsonObject } from '../../../shared/types.ts'
import { messageText } from './message-display.ts'
import { toolCallsInMessage, type ToolCall } from './tool-protocol.ts'

export type AssistantTurnPart = { kind: 'message'; message: JsonObject } | {
  kind: 'tool'
  call: ToolCall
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
  const leftContent = assistantContentKey(left)
  const rightContent = assistantContentKey(right)
  return leftContent !== null && rightContent !== null && leftContent === rightContent
}

/** Extracts the concatenated text from a user message's content, or null when no text is present. */
function extractUserText(message: JsonObject): string | null {
  if (message.role !== 'user') return null
  return messageText(message.content) || null
}

/**
 * Comparison keys by message object.
 *
 * The thread recomputes reconciliation on every streamed flush while history objects stay
 * identical between snapshots, and a key serializes a whole message content. Messages are
 * treated as immutable throughout the frontend, so an object's key never changes.
 */
const matchKeys = new WeakMap<JsonObject, string | null>()

/** Returns a stable comparison key without reserializing the same message on every flush. */
function messageMatchKey(message: JsonObject): string | null {
  if (matchKeys.has(message)) return matchKeys.get(message) ?? null
  const key = computeMatchKey(message)
  matchKeys.set(message, key)
  return key
}

/** Derives the key that pairs a message with its counterpart in the other source. */
function computeMatchKey(message: JsonObject): string | null {
  const userText = extractUserText(message)
  if (userText !== null) return `user\u0000${userText}`
  const assistantContent = assistantContentKey(message)
  return assistantContent === null ? null : `assistant\u0000${assistantContent}`
}

function assistantContentKey(message: JsonObject): string | null {
  if (message.role !== 'assistant') return null
  const content = message.content ?? message.output
  if (content === undefined) return null
  return JSON.stringify(content) ?? null
}

/** Checks the non-content part of a match after both messages share an index key. */
function sameIndexedMessage(left: JsonObject, right: JsonObject): boolean {
  if (left.role === 'user' && right.role === 'user') return extractUserText(left) !== null
  if (left.role !== 'assistant' || right.role !== 'assistant') return false
  return !(
    typeof left.timestamp === 'number' && typeof right.timestamp === 'number'
    && left.timestamp !== right.timestamp
  )
}

/** Matches messages so optimistic users reconcile with history and assistants retain their identity. */
export function sameMessage(left: JsonObject, right: JsonObject): boolean {
  const leftKey = messageMatchKey(left)
  return leftKey !== null && leftKey === messageMatchKey(right)
    && sameIndexedMessage(left, right)
}

/** Merges history and streamed messages while retaining each streamed message's React identity. */
export function conversationMessageEntries(
  historyMessages: JsonObject[],
  liveMessages: LiveMessage[],
): ConversationMessageEntry[] {
  const liveByKey = new Map<string, LiveMessage[]>()
  for (const live of liveMessages) {
    const key = messageMatchKey(live.message)
    if (key === null) continue
    const bucket = liveByKey.get(key)
    if (bucket) bucket.push(live)
    else liveByKey.set(key, [live])
  }
  const matchedLiveIds = new Set<string>()
  const historyEntries = historyMessages.map((message, historyIndex): ConversationMessageEntry => {
    const key = messageMatchKey(message)
    const candidates = key === null ? undefined : liveByKey.get(key)
    const candidateIndex = candidates
      ?.findIndex((live) => sameIndexedMessage(message, live.message)) ?? -1
    const live = candidateIndex >= 0 ? candidates?.[candidateIndex] : undefined
    if (live) {
      matchedLiveIds.add(live.id)
      candidates?.splice(candidateIndex, 1)
    }
    return {
      key: live?.id ?? `history-${String(message.timestamp ?? '')}-${historyIndex}`,
      message,
      source: 'history',
      historyIndex,
    }
  })
  return [
    ...historyEntries,
    ...liveMessages
      .filter(({ id }) => !matchedLiveIds.has(id))
      .map(({ id, message, streaming }) => ({
        key: id,
        message,
        source: 'live' as const,
        streaming,
      })),
  ]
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
