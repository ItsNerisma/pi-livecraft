import assert from 'node:assert/strict'
import test from 'node:test'
import {
  conversationHistoryStart,
  conversationWindowStart,
  dismissesKeyboardOnUpwardScroll,
  isNearConversationBottom,
  resumesAutoScrollAfterDownwardScroll,
  shouldRevealOlderHistory,
  suspendsAutoScrollAfterUpwardScroll,
} from '../src/features/conversation/conversation-scroll.ts'

test('conversationHistoryStart adds complete user turns in batches', () => {
  const messages = Array.from({ length: 180 }, () => ({ role: 'assistant' }))
  for (const index of [0, 30, 60, 90, 120, 150]) messages[index] = { role: 'user' }

  assert.equal(conversationHistoryStart(messages, messages.length), 120)
  assert.equal(conversationHistoryStart(messages, 120), 60)
  assert.equal(conversationHistoryStart(messages, 60), 0)
})

test('conversationHistoryStart bounds a long turn and history without users', () => {
  const longTurn = Array.from({ length: 120 }, () => ({ role: 'assistant' }))
  longTurn[10] = { role: 'user' }
  const withoutUser = Array.from({ length: 120 }, () => ({ role: 'assistant' }))

  assert.equal(conversationHistoryStart(longTurn, longTurn.length), 70)
  assert.equal(conversationHistoryStart(longTurn, 70), 10)
  assert.equal(conversationHistoryStart(withoutUser, withoutUser.length), 70)
})

test('bounds a growing thread while following but preserves a reader’s range until resume', () => {
  const messages = Array.from({ length: 60 }, () => ({ role: 'assistant' }))
  const pinned = conversationWindowStart(messages)
  assert.equal(pinned, 10)
  messages.push(...Array.from({ length: 500 }, () => ({ role: 'assistant' })))
  assert.equal(conversationWindowStart(messages, pinned), 10)
  assert.equal(conversationWindowStart(messages, 0), 0)
  assert.equal(conversationWindowStart(messages), 510)
  assert.equal(conversationWindowStart(messages.slice(0, 20), pinned), 0)
})

test('reveals hidden history only near the top of the thread', () => {
  assert.equal(shouldRevealOlderHistory(120, 0), true)
  assert.equal(shouldRevealOlderHistory(120, 50), true)
  assert.equal(shouldRevealOlderHistory(120, 51), false)
  assert.equal(shouldRevealOlderHistory(0, 0), false)
})

test('isNearConversationBottom identifies viewport proximity to conversation bottom', () => {
  assert.equal(isNearConversationBottom(1_000, 2_000, 1_000), true)
  assert.equal(isNearConversationBottom(951, 2_000, 1_000), true)
  assert.equal(isNearConversationBottom(950, 2_000, 1_000), false)
  assert.equal(isNearConversationBottom(500, 2_000, 1_000), false)
})

test('suspends automatic scrolling after any upward movement', () => {
  assert.equal(suspendsAutoScrollAfterUpwardScroll(1_000, 999), true)
  assert.equal(suspendsAutoScrollAfterUpwardScroll(1_000, 1_000), false)
  assert.equal(suspendsAutoScrollAfterUpwardScroll(1_000, 1_001), false)
})

test('dismisses the touch keyboard only on upward scroll from a focused text field', () => {
  const textarea = { tagName: 'TEXTAREA' }
  assert.equal(dismissesKeyboardOnUpwardScroll(1_000, 999, true, textarea), true)
  assert.equal(dismissesKeyboardOnUpwardScroll(1_000, 999, false, textarea), false)
  assert.equal(dismissesKeyboardOnUpwardScroll(1_000, 1_000, true, textarea), false)
  assert.equal(dismissesKeyboardOnUpwardScroll(1_000, 1_001, true, textarea), false)
  assert.equal(dismissesKeyboardOnUpwardScroll(1_000, 999, true, null), false)
  assert.equal(dismissesKeyboardOnUpwardScroll(1_000, 999, true, { tagName: 'BUTTON' }), false)
  assert.equal(
    dismissesKeyboardOnUpwardScroll(1_000, 999, true, { tagName: 'DIV', isContentEditable: true }),
    true,
  )
})

test('resumes automatic scrolling only after a downward scroll near the bottom', () => {
  assert.equal(resumesAutoScrollAfterDownwardScroll(950, 940, 2_000, 1_000), false)
  assert.equal(resumesAutoScrollAfterDownwardScroll(900, 940, 2_000, 1_000), false)
  assert.equal(resumesAutoScrollAfterDownwardScroll(900, 960, 2_000, 1_000), true)
})
