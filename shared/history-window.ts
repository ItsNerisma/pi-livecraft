const HISTORY_BATCH_SIZE = 50

/** Keep the initial transfer and the mounted window aligned, preferably on a user turn. */
export function conversationHistoryStart(
  messages: readonly { role?: unknown }[],
  beforeIndex: number,
): number {
  const end = Math.min(messages.length, Math.max(0, beforeIndex))
  const tentativeStart = Math.max(0, end - HISTORY_BATCH_SIZE)
  if (tentativeStart === 0) return 0
  const alignmentStart = Math.max(0, tentativeStart - HISTORY_BATCH_SIZE)
  for (let index = tentativeStart; index >= alignmentStart; index -= 1) {
    if (messages[index]?.role === 'user') return index
  }
  return tentativeStart
}
