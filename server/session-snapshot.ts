import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import {
  assistantMessageAfterEvent,
  assistantMessageInEvent,
} from '../shared/assistant-message-stream.ts'
import type {
  ConversationMessage,
  HistoryPage,
  JsonObject,
  SessionGoal,
  SessionSnapshot,
  SessionSnapshotUpdate,
} from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'
import { initialHistory, previewToolResult } from './history-window.ts'

export interface SequencedPiEvent {
  data: JsonObject
  sequence: number
}

/** Keeps only the current turn events needed to rebuild transient conversation state. */
export class LiveSessionEvents {
  readonly #events = new Map<string, SequencedPiEvent>()
  #assistantMessage: JsonObject | null = null

  receive(data: JsonObject, sequence: number): void {
    const type = data.type
    if (type === 'agent_settled') {
      this.#events.clear()
      this.#assistantMessage = null
      return
    }
    if (type === 'agent_start') this.#events.set('agent', { data, sequence })
    if (type === 'queue_update') this.#events.set('queue', { data, sequence })
    if (type === 'message_start') {
      this.#deletePrefix('message:')
      this.#assistantMessage = assistantMessageInEvent(data)
      this.#events.set('message:start', { data, sequence })
    }
    if (type === 'message_update') {
      const message = assistantMessageAfterEvent(this.#assistantMessage, data)
      if (message) this.#assistantMessage = message
      // RPC deltas omit cumulative messages; retain one assembled message for snapshot replay.
      const storedData = message ? { ...data, message } : data
      this.#events.set('message:update', { data: storedData, sequence })
      const update = isObject(data.assistantMessageEvent) ? data.assistantMessageEvent : undefined
      if (
        (update?.type === 'toolcall_start' || update?.type === 'toolcall_delta' || update
              ?.type === 'toolcall_end')
        && Number.isSafeInteger(update.contentIndex)
      )
        this.#events.set(`message:tool:${String(update.contentIndex)}`, {
          data: storedData,
          sequence,
        })
    }
    if (type === 'message_end') {
      this.#deletePrefix('message:')
      this.#assistantMessage = null
    }
    if (
      (type === 'tool_execution_start' || type === 'tool_execution_update')
      && typeof data.toolCallId === 'string'
    ) {
      this.#events.set(
        `tool:${data.toolCallId}:${type === 'tool_execution_start' ? 'start' : 'update'}`,
        { data, sequence },
      )
    }
    if (type === 'tool_execution_end' && typeof data.toolCallId === 'string')
      this.#deletePrefix(`tool:${data.toolCallId}:`)
    if (type === 'auto_retry_start') this.#events.set('retry', { data, sequence })
    if (type === 'auto_retry_end') this.#events.delete('retry')
  }

  snapshot(): SequencedPiEvent[] {
    return [...new Map([...this.#events.values()].map((event) => [event.sequence, event])).values()]
      .sort((left, right) => left.sequence - right.sequence)
  }

  #deletePrefix(prefix: string): void {
    for (const key of this.#events.keys()) if (key.startsWith(prefix)) this.#events.delete(key)
  }
}

/**
 * Validate the prefix against the current branch, without retaining a history per browser.
 * Include every visible field (not just entry IDs): fork permissions can change independently.
 */
async function historyRevision(messages: ConversationMessage[], revision: string) {
  const previous = /^(\d{1,10}):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(revision)
  const count = Number(previous?.[1] ?? 0)
  const history = createHash('sha256')
  let retainedMessages = 0
  // Give pending SSE and input requests a turn while verifying long histories.
  const sliceMs = 8
  let deadline = performance.now() + sliceMs
  for (let i = 0; i < messages.length; i++) {
    if (performance.now() >= deadline) {
      await setImmediate()
      deadline = performance.now() + sliceMs
    }
    history.update(JSON.stringify(messages[i])).update('\n')
    if (i + 1 === count && history.copy().digest('hex') === previous?.[2]) retainedMessages = count
  }
  return { retainedMessages, digest: history.digest('hex'), previousCatalog: previous?.[3] }
}

/** Validate the full unprojected branch, even for the fields omitted from a preview. */
export async function snapshotUpdate(
  snapshot: SessionSnapshot,
  revision: string,
  windowed = false,
): Promise<SessionSnapshotUpdate> {
  const { messages, models, commands, promptTemplates, state, stats, liveEvents, goal } = snapshot
  const catalog = { models, commands, promptTemplates }
  const catalogHash = createHash('sha256').update(JSON.stringify(catalog)).digest('hex')
  const { retainedMessages, digest, previousCatalog } = await historyRevision(messages, revision)
  const initial = windowed && !retainedMessages ? initialHistory(messages) : undefined
  const suffix = retainedMessages ? messages.slice(retainedMessages) : messages
  return {
    state,
    stats,
    liveEvents,
    goal,
    revision: `${messages.length}:${digest}:${catalogHash}`,
    retainedMessages,
    ...(initial ? { historyStart: initial.start } : {}),
    messages: initial?.messages ?? (windowed ? suffix.map(previewToolResult) : suffix),
    catalog: catalogHash === previousCatalog ? null : catalog,
  }
}

/** Appends are harmless, but a page from a different branch must never enter the thread. */
export async function historyPage(
  messages: ConversationMessage[],
  revision: string,
  start: number,
  end: number,
  fullOutput: boolean,
): Promise<HistoryPage | null> {
  if (
    !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start
    || end > messages.length
    || (fullOutput && (end !== start + 1 || messages[start].role !== 'toolResult'))
  ) return null
  const { retainedMessages } = await historyRevision(messages, revision)
  if (end > retainedMessages) return null
  const page = messages.slice(start, end)
  return { start, messages: fullOutput ? page : page.map(previewToolResult) }
}

/** Walks the active branch from its leaf back to the root, in transcript order. */
function activeBranchEntries(entries: JsonObject[], leafId: unknown): JsonObject[] {
  if (typeof leafId !== 'string') return []
  const entriesById = new Map(
    entries.flatMap((entry) => typeof entry.id === 'string' ? [[entry.id, entry] as const] : []),
  )
  const branch: JsonObject[] = []
  const visited = new Set<string>()
  let id: string | null = leafId
  while (id && !visited.has(id)) {
    visited.add(id)
    const entry = entriesById.get(id)
    if (!entry) break
    branch.push(entry)
    id = typeof entry.parentId === 'string' ? entry.parentId : null
  }
  return branch.reverse()
}

/** Rebuilds the active conversation without dropping messages hidden from Pi by compaction. */
export function activeSessionMessages(
  entries: JsonObject[],
  leafId: unknown,
  forkEntryIds: ReadonlySet<string> = new Set(),
): ConversationMessage[] {
  return visibleSessionMessages(
    activeBranchEntries(entries, leafId).flatMap((entry) => messageFromEntry(entry, forkEntryIds)),
  )
}

/**
 * Reads the goal pi-goal persisted on the active branch. Its hidden state entry is appended on every
 * change, including a clear during a streaming turn, whereas the visible `pi-goal-event` message
 * can stay queued behind that turn until it is steered into a later run.
 */
export function activeSessionGoal(entries: JsonObject[], leafId: unknown): SessionGoal | null {
  const branch = activeBranchEntries(entries, leafId)
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index]
    if (entry.type !== 'custom' || entry.customType !== 'pi-goal') continue
    const data = isObject(entry.data) ? entry.data : null
    const goal = data && isObject(data.goal) ? data.goal : null
    if (!goal) return null
    const objective = typeof goal.objective === 'string' ? goal.objective.trim() : ''
    if (!objective || goal.status === 'complete') return null
    return {
      objective,
      status: goal.status === 'paused' ? 'paused' : goal.status === 'budget_limited'
        ? 'budget_limited'
        : 'active',
    }
  }
  return null
}

/** Keeps messages useful to the interface without exposing hidden custom messages. */
export function visibleSessionMessages(messages: JsonObject[]): JsonObject[] {
  return messages.filter((message) =>
    message.role === 'user'
    || message.role === 'assistant'
    || message.role === 'toolResult'
    || message.role === 'bashExecution'
    || (message.role === 'custom' && message.display === true
      && typeof message.customType === 'string')
  )
}

function messageFromEntry(
  entry: JsonObject,
  forkEntryIds: ReadonlySet<string>,
): ConversationMessage[] {
  if (entry.type === 'message' && isObject(entry.message)) {
    const forkEntryId = entry.message.role === 'user' && typeof entry.id === 'string'
        && forkEntryIds.has(entry.id)
      ? entry.id
      : undefined
    return [forkEntryId ? { ...entry.message, forkEntryId } : entry.message]
  }
  if (entry.type === 'compaction' && typeof entry.summary === 'string')
    return [{
      role: 'custom',
      customType: 'compaction',
      content: entry.summary,
      display: true,
    }]
  if (entry.type !== 'custom_message' || typeof entry.customType !== 'string') return []
  return [{
    role: 'custom',
    customType: entry.customType,
    content: entry.content,
    display: entry.display,
    details: entry.details,
  }]
}
