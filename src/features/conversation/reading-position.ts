/** Anchor captured when the reader leaves a session with auto-scroll suspended. */
export interface ReadingAnchor {
  /** Absolute history index of the first history message visible in the viewport. */
  index: number
  role: string
  /** Numeric message timestamp, or null when the message has none. */
  timestamp: number | null
  /** Viewport-relative top offset of that message, used to restore the reading position. */
  offset: number
}

/** Vertical extent of one rendered history entry, as measured at departure. */
export interface HistoryElementExtent {
  index: number
  top: number
  bottom: number
}

export const MAX_READING_POSITION_SESSIONS = 30

/** Picks the first history entry visible in the viewport and its top offset. */
export function visibleHistoryAnchor(
  elements: Iterable<HistoryElementExtent>,
  viewportTop: number,
  viewportBottom: number,
): { index: number; offset: number } | undefined {
  if (
    !Number.isFinite(viewportTop) || !Number.isFinite(viewportBottom)
    || viewportBottom <= viewportTop
  ) return
  for (const element of elements) {
    if (!Number.isSafeInteger(element.index) || element.index < 0) continue
    if (
      !Number.isFinite(element.top) || !Number.isFinite(element.bottom)
      || element.bottom <= element.top
    ) continue
    if (element.bottom > viewportTop && element.top < viewportBottom) {
      return { index: element.index, offset: element.top - viewportTop }
    }
  }
  return undefined
}

/** Builds a content-free anchor from message metadata, preserving its viewport offset. */
export function readingAnchorForMessage(
  messages: readonly { role?: unknown; timestamp?: unknown }[],
  index: number,
  offset: number,
): ReadingAnchor | undefined {
  if (!Number.isSafeInteger(index) || index < 0 || index >= messages.length) return
  const message = messages[index]
  if (!message || typeof message.role !== 'string' || !message.role) return
  return {
    index,
    role: message.role,
    timestamp: numericTimestamp(message.timestamp),
    offset: Number.isFinite(offset) ? offset : 0,
  }
}

/** Checks that the history still holds the anchored message at the same index. */
export function matchesReadingAnchor(
  anchor: ReadingAnchor | undefined,
  messages: readonly { role?: unknown; timestamp?: unknown }[],
): boolean {
  if (
    !anchor || !Number.isSafeInteger(anchor.index) || anchor.index < 0
    || anchor.index >= messages.length
  ) return false
  if (typeof anchor.role !== 'string' || !anchor.role) return false
  if (anchor.timestamp !== null && !Number.isFinite(anchor.timestamp)) return false
  if (typeof anchor.offset !== 'number' || !Number.isFinite(anchor.offset)) return false
  const message = messages[anchor.index]
  if (!message || message.role !== anchor.role) return false
  return numericTimestamp(message.timestamp) === anchor.timestamp
}

/** Starts one entry before the anchor so a partially scrolled top offset remains reachable. */
export function readingRestoreStart(anchorIndex: number, renderedStart: number): number {
  return Math.min(renderedStart, Math.max(0, anchorIndex - 1))
}

export interface ReadingPositionStore {
  read(sessionId: string): ReadingAnchor | undefined
  /** Stores a copy of the anchor, or clears the session's anchor with null. */
  remember(sessionId: string, anchor: ReadingAnchor | null): void
  forget(sessionId: string): void
  readonly size: number
}

/** Bounded per-session anchors. Only scalar metadata is retained; eviction drops the oldest session. */
export function createReadingPositionStore(
  limit = MAX_READING_POSITION_SESSIONS,
): ReadingPositionStore {
  const anchors = new Map<string, ReadingAnchor>()
  const capacity = Math.max(1, Math.trunc(limit))
  return {
    read(sessionId) {
      const anchor = anchors.get(sessionId)
      return anchor ? { ...anchor } : undefined
    },
    remember(sessionId, anchor) {
      if (anchor === null) {
        anchors.delete(sessionId)
        return
      }
      anchors.delete(sessionId)
      anchors.set(sessionId, { ...anchor })
      while (anchors.size > capacity) {
        const oldest = anchors.keys().next().value
        if (oldest === undefined) return
        anchors.delete(oldest)
      }
    },
    forget(sessionId) {
      anchors.delete(sessionId)
    },
    get size() {
      return anchors.size
    },
  }
}

const readingPositions = createReadingPositionStore()

/** Reads the anchor saved for a session; the returned copy cannot alter stored state. */
export function readReadingPosition(sessionId: string): ReadingAnchor | undefined {
  return readingPositions.read(sessionId)
}

/** Stores an anchor, or clears the session's anchor with null. */
export function rememberReadingPosition(sessionId: string, anchor: ReadingAnchor | null): void {
  readingPositions.remember(sessionId, anchor)
}

/** Clears the anchor after the reader returns to the live bottom or another navigation. */
export function forgetReadingPosition(sessionId: string): void {
  readingPositions.forget(sessionId)
}

function numericTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
