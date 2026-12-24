import type { ConversationMessage, SessionTranscript } from './types.ts'

/** Request header opting into incremental transcripts; its value is a server revision. */
export const sessionTranscriptHeader = 'X-Livecraft-Transcript'

/** Revision value sent before the client holds one from the server. */
export const initialSessionTranscriptRevision = 'initial'

/** Opt-in transcript response whose `messages` contains only the suffix after `retainedMessages`. */
export interface SessionTranscriptUpdate extends SessionTranscript {
  revision: string
  retainedMessages: number
}

/** A complete transcript plus the revision the server issued it with. */
export interface VersionedSessionTranscript extends SessionTranscript {
  revision?: string
}

/**
 * Rebuilds a complete transcript from an opt-in response while keeping retained message objects.
 *
 * A response without `revision` comes from a backend that predates the incremental protocol, so
 * its `messages` is already complete. A suffix response must extend the exact transcript that
 * produced the echoed revision; anything else would mix two histories.
 */
export function rebuildSessionTranscript(
  value: SessionTranscript | SessionTranscriptUpdate,
  previous?: VersionedSessionTranscript,
): VersionedSessionTranscript {
  if (!('revision' in value)) return value
  const { retainedMessages } = value
  if (!Number.isSafeInteger(retainedMessages) || retainedMessages < 0)
    throw new Error('Invalid session transcript update.')
  let messages: ConversationMessage[]
  if (retainedMessages === 0) {
    messages = value.messages
  } else {
    if (
      !previous?.revision || retainedMessages !== previous.messages.length
      || value.sessionPath !== previous.sessionPath
    ) throw new Error('Session transcript update does not match the selected transcript.')
    messages = value.messages.length ? previous.messages.concat(value.messages) : previous.messages
  }
  return {
    sessionPath: value.sessionPath,
    updatedAt: value.updatedAt,
    meta: value.meta,
    messages,
    revision: value.revision,
  }
}
