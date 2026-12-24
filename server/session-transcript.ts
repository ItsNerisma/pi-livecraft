import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { isObject } from '../shared/is-object.ts'
import type {
  ConversationMessage,
  JsonObject,
  SessionTranscript,
  SessionTranscriptMeta,
} from '../shared/types.ts'
import type { SessionTranscriptUpdate } from '../shared/session-transcript.ts'
import { loadPiSession } from './pi-session-store.ts'
import { activeSessionMessages } from './session-snapshot.ts'
import {
  sessionTranscriptUpdate,
  type SessionTranscriptVersion,
} from './session-transcript-update.ts'

interface CachedTranscript {
  size: number
  modifiedAt: number
  /** Device and inode of the file, so replacing it invalidates the cache and revisions. */
  fileId: string
  messages: ConversationMessage[]
  meta: SessionTranscriptMeta
  /** The task the delegating call passed to its sub-agent; Pi writes it as the first prompt. */
  task?: string
}

interface ParentDelegations {
  size: number
  modifiedAt: number
  /** Agent names by the child session file name their `delegate` result preserved. */
  resolved: Map<string, string>
  /** Delegate calls that have no result yet, in the order they were made. */
  pending: Array<{ id: string; task: string; agent: string }>
}

/** Parsed transcripts keyed by canonical path, reused while the append-only file is unchanged. */
const transcriptCache = new Map<string, CachedTranscript>()
/** Agent names by child session path; a delegation's agent never changes. */
const agentByChild = new Map<string, string>()
const parentDelegations = new Map<string, ParentDelegations>()
/** Per-child timestamp of the last parent lookup, bounding rescans while a run is unresolved. */
const agentLookupAt = new Map<string, number>()
const agentLookupIntervalMs = 5_000
/** Bounds keep parsed conversations from accumulating for every session ever followed. */
const maxCachedTranscripts = 8
const maxParentDelegations = 16
const maxAgentLookups = 512

/**
 * Reads the active conversation from a Pi session file without starting Pi.
 *
 * A delegated session is written by the process that started the delegation, so
 * consulting one must not open a second Pi client: this replays the JSONL the
 * way Pi loads it, follows the active leaf, and treats an unfinished trailing
 * record as normal. Files are append-only, so size and modification time
 * identify a version without parsing it again.
 */
export async function readPiSessionTranscript(
  path: string,
  directory?: string,
): Promise<SessionTranscript> {
  return (await readPiSessionTranscriptVersion(path, directory)).transcript
}

/** Reads a transcript together with the file identity its incremental revision binds to. */
async function readPiSessionTranscriptVersion(
  path: string,
  directory?: string,
): Promise<SessionTranscriptVersion> {
  const session = await loadPiSession(path, directory)
  const stats = await stat(session.sessionPath)
  const fileId = `${stats.dev}:${stats.ino}`
  let cached = recall(transcriptCache, session.sessionPath)
  if (
    !cached || cached.size !== stats.size || cached.modifiedAt !== stats.mtimeMs
    || cached.fileId !== fileId
  ) {
    cached = await readTranscript(session.sessionPath, stats.size, stats.mtimeMs, fileId)
    remember(transcriptCache, session.sessionPath, cached, maxCachedTranscripts)
  }
  const agent = await delegatedAgent(
    session.sessionPath,
    cached.task,
    session.parentSessionPath,
  )
  return {
    fileId,
    transcript: {
      sessionPath: session.sessionPath,
      updatedAt: stats.mtimeMs,
      meta: agent ? { ...cached.meta, agent } : cached.meta,
      messages: cached.messages,
    },
  }
}

/** Resolves an opt-in transcript request to a suffix update, full replacement, or `unchanged`. */
export async function readPiSessionTranscriptUpdate(
  path: string,
  revision: string,
  directory?: string,
): Promise<SessionTranscriptUpdate | 'unchanged'> {
  return sessionTranscriptUpdate(await readPiSessionTranscriptVersion(path, directory), revision)
}

/** Replays entries like Pi does, ignoring records that are not valid JSON yet. */
function sessionEntries(text: string): { entries: JsonObject[]; leafId: string | null } {
  const lines = text.split('\n')
  const entries: JsonObject[] = []
  let leafId: string | null = null
  for (let index = 1; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue
    let value: unknown
    try {
      value = JSON.parse(lines[index])
    } catch {
      continue
    }
    if (!isObject(value) || typeof value.id !== 'string') continue
    entries.push(value)
    if (value.type !== 'leaf') leafId = value.id
    else leafId = typeof value.targetId === 'string' ? value.targetId : null
  }
  return { entries, leafId }
}

async function readTranscript(
  path: string,
  size: number,
  modifiedAt: number,
  fileId: string,
): Promise<CachedTranscript> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new Error('Pi session file could not be read')
  }
  const { entries, leafId } = sessionEntries(text)
  return {
    size,
    modifiedAt,
    fileId,
    messages: activeSessionMessages(entries, leafId),
    meta: transcriptMeta(entries),
    task: firstUserText(entries),
  }
}

/**
 * Reads the model and thinking level the session ran with.
 *
 * Pi records both when a session starts and whenever they change, and assistant
 * messages name them again, so the newest mention wins.
 */
function transcriptMeta(entries: JsonObject[]): SessionTranscriptMeta {
  const meta: SessionTranscriptMeta = {}
  for (const entry of entries) {
    if (entry.type === 'model_change') {
      if (typeof entry.provider === 'string') meta.provider = entry.provider
      if (typeof entry.modelId === 'string') meta.model = entry.modelId
      continue
    }
    if (entry.type === 'thinking_level_change') {
      if (typeof entry.thinkingLevel === 'string') meta.thinkingLevel = entry.thinkingLevel
      continue
    }
    if (entry.type !== 'message' || !isObject(entry.message)) continue
    if (typeof entry.message.model === 'string') meta.model = entry.message.model
    if (typeof entry.message.provider === 'string') meta.provider = entry.message.provider
    if (typeof entry.message.thinkingLevel === 'string')
      meta.thinkingLevel = entry.message.thinkingLevel
  }
  return meta
}

/** Returns the first prompt, which the delegating call records as its task. */
function firstUserText(entries: JsonObject[]): string | undefined {
  for (const entry of entries) {
    if (entry.type !== 'message' || !isObject(entry.message)) continue
    if (entry.message.role !== 'user') continue
    const content = entry.message.content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return undefined
    return content
      .flatMap((block) => isObject(block) && typeof block.text === 'string' ? [block.text] : [])
      .join('')
  }
  return undefined
}

/**
 * Resolves the agent that ran a delegated session.
 *
 * Pi does not write the agent name into the child file: the delegating session
 * records it with the `delegate` call and its result, which also names the child
 * file. A run that has no result yet is still identifiable by the task it was
 * given, which the child stores as its first prompt.
 */
async function delegatedAgent(
  childPath: string,
  task: string | undefined,
  parentPath: string | undefined,
): Promise<string | undefined> {
  const known = recall(agentByChild, childPath)
  if (known) return known
  if (!parentPath || !task) return undefined
  const attemptedAt = recall(agentLookupAt, childPath)
  if (attemptedAt !== undefined && Date.now() - attemptedAt < agentLookupIntervalMs)
    return undefined
  remember(agentLookupAt, childPath, Date.now(), maxAgentLookups)
  const delegations = await readParentDelegations(parentPath)
  if (!delegations) return undefined
  const resolved = delegations.resolved.get(basename(childPath))
  if (resolved) {
    remember(agentByChild, childPath, resolved, maxAgentLookups)
    return resolved
  }
  // A run in progress has no result yet; the newest call with this task is its own.
  return delegations.pending.findLast((call) => call.task === task)?.agent
}

async function readParentDelegations(path: string): Promise<ParentDelegations | undefined> {
  let size: number
  let modifiedAt: number
  try {
    const stats = await stat(path)
    size = stats.size
    modifiedAt = stats.mtimeMs
  } catch {
    return undefined
  }
  const cached = recall(parentDelegations, path)
  if (cached && cached.size === size && cached.modifiedAt === modifiedAt) return cached

  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return undefined
  }
  const calls = new Map<string, { task: string; agent: string }>()
  const resolved = new Map<string, string>()
  const answered = new Set<string>()
  for (const line of text.split('\n')) {
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!isObject(entry) || entry.type !== 'message' || !isObject(entry.message)) continue
    const message = entry.message
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!isObject(block) || block.type !== 'toolCall' || block.name !== 'delegate') continue
        const id = typeof block.id === 'string' ? block.id : undefined
        const args = isObject(block.arguments) ? block.arguments : undefined
        if (!id || typeof args?.task !== 'string') continue
        calls.set(id, {
          task: args.task,
          agent: typeof args.agent === 'string' ? args.agent : 'subagent',
        })
      }
      continue
    }
    if (message.role !== 'toolResult' || message.toolName !== 'delegate') continue
    if (typeof message.toolCallId === 'string') answered.add(message.toolCallId)
    const details = isObject(message.details) ? message.details : undefined
    if (typeof details?.sessionFile !== 'string') continue
    resolved.set(
      basename(details.sessionFile),
      typeof details.agent === 'string' ? details.agent : 'subagent',
    )
  }
  const delegations: ParentDelegations = {
    size,
    modifiedAt,
    resolved,
    pending: [...calls]
      .filter(([id]) => !answered.has(id))
      .map(([id, call]) => ({ id, ...call })),
  }
  remember(parentDelegations, path, delegations, maxParentDelegations)
  return delegations
}

/** Inserts a value and evicts the least recently used entry once the map exceeds its limit. */
function remember<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size <= limit) return
  const oldest = map.keys().next().value
  if (oldest !== undefined) map.delete(oldest)
}

/** Reads a cached value and marks it most recently used. */
function recall<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key)
  if (value === undefined) return undefined
  map.delete(key)
  map.set(key, value)
  return value
}
