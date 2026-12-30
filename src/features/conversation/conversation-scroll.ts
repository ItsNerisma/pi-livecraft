import { conversationHistoryStart } from '../../../shared/history-window.ts'

export { conversationHistoryStart }

const NEAR_BOTTOM_THRESHOLD = 50
const NEAR_TOP_THRESHOLD = 50

/** Follow the moving tail unless the reader has pinned an older range by scrolling or jumping. */
export function conversationWindowStart(
  messages: readonly { role?: unknown }[],
  readingFrom?: number,
): number {
  const recent = conversationHistoryStart(messages, messages.length)
  return readingFrom === undefined ? recent : Math.min(readingFrom, recent)
}

/** Requests another batch only when older history is hidden and the viewport is near its start. */
export function shouldRevealOlderHistory(historyStart: number, scrollTop: number): boolean {
  return historyStart > 0 && scrollTop <= NEAR_TOP_THRESHOLD
}

/** True when the viewport is within the threshold of the conversation bottom. */
export function isNearConversationBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): boolean {
  return scrollHeight - scrollTop - clientHeight < NEAR_BOTTOM_THRESHOLD
}

/** Minimal focused-field shape needed to recognise a field that summons a keyboard. */
export interface FocusedField {
  tagName: string
  isContentEditable?: boolean
}

/** Identifies any upward movement that should stop following live output. */
export function suspendsAutoScrollAfterUpwardScroll(
  previousScrollTop: number,
  scrollTop: number,
): boolean {
  return scrollTop < previousScrollTop
}

/** Identifies an upward scroll that should dismiss the touch keyboard while typing. */
export function dismissesKeyboardOnUpwardScroll(
  previousScrollTop: number,
  scrollTop: number,
  coarsePointer: boolean,
  focused: FocusedField | null,
): boolean {
  if (!coarsePointer || !suspendsAutoScrollAfterUpwardScroll(previousScrollTop, scrollTop)) {
    return false
  }
  return Boolean(
    focused
      && (focused.isContentEditable
        || focused.tagName === 'TEXTAREA'
        || focused.tagName === 'INPUT'),
  )
}

/** Identifies a manual downward scroll that has returned near the conversation end. */
export function resumesAutoScrollAfterDownwardScroll(
  previousScrollTop: number,
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
): boolean {
  return scrollTop > previousScrollTop
    && isNearConversationBottom(scrollTop, scrollHeight, clientHeight)
}
