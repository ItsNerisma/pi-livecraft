import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject } from '../../../shared/types.ts'
import { queuedPrompts, type PendingPrompt } from '../conversation/message-reconciliation.ts'

/** Makes technical values readable in composer labels without changing RPC values. */
export function capitalizeLabel(value: string): string {
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : value
}

export { isObject }

export function formatTokens(value: number): string {
  return value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)
}

/** Returns true when the draft starts with a slash command exposed by Pi. */
export function isCommandDraft(text: string, commands: JsonObject[]): boolean {
  const name = /^\/([^\s]+)/.exec(text.trim())?.[1].toLowerCase()
  return name !== undefined
    && commands.some((command) => String(command.name).toLowerCase() === name)
}

/** Returns true when the trimmed draft is exactly the /compact slash command with no arguments. */
export function isCompactCommandDraft(text: string): boolean {
  return text.trim() === '/compact'
}

/** How the composer delivers the next message to a running Pi session. */
export type MessageBehavior = 'steer' | 'interrupt' | 'followUp'

/**
 * Maps a behavior to the RPC sequence Pi expects. `interrupt` sends `abort` first, so the
 * following prompt starts a fresh run instead of queueing behind the interrupted turn.
 */
export function promptDelivery(
  behavior: MessageBehavior,
  streaming: boolean,
): { abort: boolean; streamingBehavior?: 'steer' | 'followUp' } {
  if (!streaming) return { abort: false }
  if (behavior === 'interrupt') return { abort: true }
  return { abort: false, streamingBehavior: behavior }
}

/** Pi only clears both queues together. Check the live count and trust the actual removal, not the preview. */
export async function clearQueuedPrompt(
  prompt: PendingPrompt,
  send: (command: JsonObject) => Promise<JsonObject>,
  stillCurrent: () => boolean,
): Promise<'removed' | 'delivered' | PendingPrompt[]> {
  const state = await send({ type: 'get_state' })
  if (!isObject(state.data) || state.success === false || !stillCurrent())
    throw new Error('Could not confirm the queued message. Check the queue and try again.')
  if (state.data.pendingMessageCount === 0) return 'delivered'
  if (state.data.pendingMessageCount !== 1)
    throw new Error('Only a single queued message can be edited or cancelled.')

  const { data, success, error } = await send({ type: 'clear_queue' })
  if (
    success === false || !isObject(data) || !Array.isArray(data.steering)
    || !Array.isArray(data.followUp)
  )
    throw new Error(
      typeof error === 'string' ? error : 'Could not confirm removal of the queued message.',
    )
  const removed = queuedPrompts(data.steering, data.followUp)
  if (!removed.length) return 'delivered'
  if (
    removed.length === 1 && removed[0].behavior === prompt.behavior
    && removed[0].message === prompt.message
  )
    return 'removed'
  // Another client changed the queue between the two RPCs. Recover its text rather than silently discarding it.
  return removed
}

/** Prepends the local compact command when Pi does not already expose it in the snapshot. */
export function ensureCompactCommand(commands: JsonObject[]): JsonObject[] {
  return commands.some((cmd) => String(cmd.name).toLowerCase() === 'compact')
    ? commands
    : [{ name: 'compact' }, ...commands]
}

/** Inserts a transcript at the caret, spacing it away from the surrounding draft. */
export function insertTranscript(
  draft: string,
  transcript: string,
  start: number,
  end: number,
): { text: string; caret: number } {
  const dictation = transcript.trim()
  if (!dictation) return { text: draft, caret: end }
  const before = draft.slice(0, start)
  const after = draft.slice(end)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^\s/.test(after) ? ' ' : ''
  const text = `${before}${lead}${dictation}${trail}${after}`
  return { text, caret: before.length + lead.length + dictation.length }
}

/** Returns a short language code a recogniser accepts, or undefined for anything else. */
export function normalizeLanguage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().toLowerCase()
  return /^[a-z]{2,3}$/.test(trimmed) ? trimmed : undefined
}

/** Restores the draft for one session from local storage. */
export function readComposerDraft(storageKey: string): string {
  try {
    const storage = (globalThis as typeof globalThis & {
      localStorage?: { getItem: (key: string) => string | null }
    })
      .localStorage
    return storage?.getItem(storageKey) ?? ''
  } catch {
    return ''
  }
}

/** Audio container candidates, most compact first; the browser decides what it supports. */
const dictationMimeCandidates = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  // Mobile Safari records AAC in an MP4 container; the backend already maps audio/mp4 to m4a.
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
]

/** Selects the first supported recording format, or undefined to use the browser default. */
export function selectDictationMimeType(
  isTypeSupported: (mimeType: string) => boolean,
): string | undefined {
  return dictationMimeCandidates.find((candidate) => isTypeSupported(candidate))
}
