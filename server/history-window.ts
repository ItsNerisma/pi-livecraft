import { conversationHistoryStart } from '../shared/history-window.ts'
import { isObject } from '../shared/is-object.ts'
import { toolContentText } from '../shared/tool-content.ts'
import type { ConversationMessage } from '../shared/types.ts'

/** A collapsed card needs a short preview, not entire files, images or edit diffs. */
export function previewToolResult(message: ConversationMessage): ConversationMessage {
  if (message.role !== 'toolResult' || message.toolName === 'update_plan') return message
  if (JSON.stringify(message).length <= 4096) return message
  const text = toolContentText(message.content)
  return {
    role: message.role,
    timestamp: message.timestamp,
    toolName: message.toolName,
    toolCallId: message.toolCallId,
    isError: message.isError,
    usage: message.usage,
    deferredOutputLength: text.length,
    content: text.length > 400 ? `${text.slice(0, 400)}…` : text,
  }
}

/** Preserve absolute targets, turn boundaries, prompt labels, plans and whole-session usage. */
function indexMessage(message: ConversationMessage, lastAnswer: boolean): ConversationMessage {
  const { role, timestamp, usage, content } = message
  if (role === 'user') {
    return {
      role,
      timestamp,
      content: Array.isArray(content)
        // Keep attachment-only prompts addressable on the rail without sending image data.
        ? content.filter(isObject).map(part =>
          part.type === 'image' && typeof part.data === 'string'
            ? { type: 'image', data: '', mimeType: part.mimeType }
            : part
        )
        : content,
    }
  }
  if (role === 'assistant') {
    const body = content ?? message.output
    const blocks = Array.isArray(body) ? body.filter(isObject) : []
    const calls = blocks.filter(part => part.type === 'toolCall').map(part => ({
      type: 'toolCall',
      id: part.id,
      name: part.name,
      inputLength: (JSON.stringify(part.arguments) ?? String(part.arguments)).length,
    }))
    // Copy last response must still work when a long tool-only turn fills the viewport.
    const text = lastAnswer
      ? blocks.filter(part => part.type === 'text').map(({ type, text }) => ({ type, text }))
      : []
    return {
      role,
      timestamp,
      usage,
      stopReason: message.stopReason,
      content: lastAnswer && typeof body === 'string' ? body : [...text, ...calls],
    }
  }
  if (role === 'toolResult') {
    if (message.toolName === 'update_plan') return message
    return {
      role,
      timestamp,
      usage,
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      isError: message.isError,
      deferredOutputLength: toolContentText(content).length,
    }
  }
  return { role, timestamp, usage }
}

/** Keep one slot per message so an append never renumbers loaded pages or navigation targets. */
export function initialHistory(messages: ConversationMessage[]) {
  const start = conversationHistoryStart(messages, messages.length)
  const lastAnswer = messages.findLastIndex(message => {
    if (message.role !== 'assistant') return false
    const body = message.content ?? message.output
    return typeof body === 'string'
      ? body.trim()
      : Array.isArray(body)
        && body.some(part =>
          isObject(part) && part.type === 'text' && typeof part.text === 'string' && part
            .text
            .trim()
        )
  })
  return {
    start,
    messages: messages.map((message, index) =>
      index < start
        ? indexMessage(message, index === lastAnswer)
        : previewToolResult(message)
    ),
  }
}
