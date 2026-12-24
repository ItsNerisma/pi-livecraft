import { createHash, randomBytes } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import type { SessionTranscriptUpdate } from '../shared/session-transcript.ts'
import type {
  ConversationMessage,
  SessionTranscript,
  SessionTranscriptMeta,
} from '../shared/types.ts'

/** Identifies this backend run, so revisions from before a restart force a full replacement. */
const processEpoch = randomBytes(8).toString('hex')
const revisionPattern = /^(\d{1,10}):([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64})$/
const sliceMs = 8

export interface SessionTranscriptVersion {
  transcript: SessionTranscript
  /** Device and inode of the file read; replacing the file changes this identity. */
  fileId: string
}

interface ParsedRevision {
  count: number
  digest: string
  state: string
  scope: string
}

/** Full message digests keyed by the cached messages array, so unchanged polls hash nothing. */
const fullDigests = new WeakMap<ConversationMessage[], string>()

/**
 * Decides what an opt-in client still needs from the current transcript version.
 *
 * A revision commits to the backend process, the canonical file path, the file's device and
 * inode, the number of messages, a SHA-256 digest over their serialized forms, and a digest of
 * the metadata. Equal count, message digest and metadata mean the client already holds the
 * transcript. A matching prefix digest returns only the appended suffix; every other case
 * replaces the whole transcript. Revisions are self-contained, so the server keeps no per-client
 * state and a fresh process or a rotated file cannot reuse them.
 *
 * `epoch` defaults to this backend run; another value represents a restarted backend.
 */
export async function sessionTranscriptUpdate(
  version: SessionTranscriptVersion,
  revision: string,
  epoch = processEpoch,
): Promise<SessionTranscriptUpdate | 'unchanged'> {
  const { transcript, fileId } = version
  const { messages, meta, sessionPath, updatedAt } = transcript
  const scope = scopeDigest(epoch, sessionPath, fileId)
  const state = stateDigest(updatedAt, meta)
  const parsed = parseRevision(revision)
  const previous = parsed?.scope === scope && parsed.count <= messages.length ? parsed : undefined

  if (previous?.count === messages.length) {
    const { full } = await messageDigests(messages)
    if (full === previous.digest) {
      if (previous.state === state) return 'unchanged'
      return buildUpdate(transcript, scope, state, messages.length, [], full)
    }
  } else if (previous && previous.count > 0) {
    const { full, prefix } = await messageDigests(messages, previous.count)
    if (prefix === previous.digest)
      return buildUpdate(
        transcript,
        scope,
        state,
        previous.count,
        messages.slice(previous.count),
        full,
      )
    return buildUpdate(transcript, scope, state, 0, messages, full)
  }

  const { full } = await messageDigests(messages)
  return buildUpdate(transcript, scope, state, 0, messages, full)
}

function buildUpdate(
  transcript: SessionTranscript,
  scope: string,
  state: string,
  retainedMessages: number,
  messages: ConversationMessage[],
  digest: string,
): SessionTranscriptUpdate {
  return {
    sessionPath: transcript.sessionPath,
    updatedAt: transcript.updatedAt,
    meta: transcript.meta,
    retainedMessages,
    messages,
    revision: `${transcript.messages.length}:${digest}:${state}:${scope}`,
  }
}

function parseRevision(value: string): ParsedRevision | undefined {
  const match = revisionPattern.exec(value)
  if (!match) return undefined
  return {
    count: Number(match[1]),
    digest: match[2],
    state: match[3],
    scope: match[4],
  }
}

async function messageDigests(
  messages: ConversationMessage[],
  prefixCount?: number,
): Promise<{ full: string; prefix?: string }> {
  const cached = fullDigests.get(messages)
  if (cached !== undefined) {
    if (prefixCount === undefined) return { full: cached }
    if (prefixCount === messages.length) return { full: cached, prefix: cached }
    const { digest } = await hashMessages(messages, prefixCount)
    return { full: cached, prefix: digest }
  }
  const hashed = prefixCount === undefined
    ? await hashMessages(messages, messages.length)
    : await hashMessages(messages, messages.length, prefixCount)
  fullDigests.set(messages, hashed.digest)
  return { full: hashed.digest, prefix: hashed.captured }
}

/** Serializes and hashes the first `count` messages, yielding between slices on long histories. */
async function hashMessages(
  messages: ConversationMessage[],
  count: number,
  captureAt?: number,
): Promise<{ digest: string; captured?: string }> {
  const hash = createHash('sha256')
  let captured: string | undefined
  let deadline = performance.now() + sliceMs
  for (let index = 0; index < count; index += 1) {
    if (performance.now() >= deadline) {
      await setImmediate()
      deadline = performance.now() + sliceMs
    }
    hash.update(JSON.stringify(messages[index])).update('\n')
    if (captureAt !== undefined && index + 1 === captureAt)
      captured = hash.copy().digest('hex')
  }
  return { digest: hash.digest('hex'), captured }
}

/** Canonical metadata digest, independent of object property insertion order. */
function stateDigest(updatedAt: number, meta: SessionTranscriptMeta): string {
  return createHash('sha256')
    .update(JSON.stringify([
      updatedAt,
      meta.agent ?? null,
      meta.provider ?? null,
      meta.model ?? null,
      meta.thinkingLevel ?? null,
    ]))
    .digest('hex')
}

/** Binds a revision to one backend run, one canonical path, and one file instance. */
function scopeDigest(epoch: string, sessionPath: string, fileId: string): string {
  return createHash('sha256')
    .update(JSON.stringify(['pi-livecraft.transcript.v1', epoch, sessionPath, fileId]))
    .digest('hex')
}
