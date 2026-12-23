import { useCallback, useEffect, useRef, useState } from 'react'
import { getSnapshot, type VersionedSnapshot } from '../../api.ts'
import {
  assistantMessageAfterEvent,
  assistantMessageInEvent,
} from '../../../shared/assistant-message-stream.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject, SessionSnapshot } from '../../../shared/types.ts'
import { agentTurnFromSnapshot, piSessionBusy } from './agent-turn.ts'
import { runConversationBash } from './bash-execution.ts'
import { activityForPiEvent, type Activity } from './activity.ts'
import { advanceEventSequence } from './event-sequence.ts'
import {
  conversationMessageEntries,
  pendingPromptsAfterSnapshot,
  queuedPrompts,
  reconcilePromptQueue,
  settleLiveMessage,
  shareHistoryMessages,
  startLiveAssistantMessage,
  type PendingPrompt,
} from './message-reconciliation.ts'
import {
  keepAdvancedPlan,
  planFromMessages,
  planStateFromDetails,
  updatePlanToolName,
  type PlanState,
} from '../plan/plan-state.ts'
import { clearPlanTiming } from '../plan/plan-clock-store.ts'
import {
  applyToolCallUpdate,
  applyToolExecutionUpdate,
  interruptToolCallGeneration,
  pendingHistoryExecutions,
  toolCallInUpdate,
  toolExecutionUpdateInEvent,
  type ToolResult,
} from './tool-protocol.ts'
import { createConversationStream } from './conversation-stream.ts'
import { createLiveFlushScheduler } from './live-flush-scheduler.ts'

const emptySnapshot: SessionSnapshot = {
  state: null,
  messages: [],
  goal: null,
  models: [],
  commands: [],
  promptTemplates: [],
  stats: null,
  liveEvents: [],
}

const snapshotRefreshDelayMs = 100
// Intermediate tool results are already visible in the stream. Coalesce full-history reads
// during bursts, without postponing a final settle, a reconnect or a user-initiated refresh.
const intermediateRefreshWindowMs = 400
const browserTimer = {
  setTimeout: (callback: () => void, delayMs: number) => window.setTimeout(callback, delayMs),
  clearTimeout: (handle: number) => window.clearTimeout(handle),
}

interface SnapshotRefreshRequest {
  sessionId: string
  needsRefresh: boolean
  controller: AbortController
  promise: Promise<SessionSnapshot | undefined>
}

/** Owns the selected conversation snapshot, live stream, replay, tools, and timing state. */
export function useConversationRuntime(
  selectedId: string,
  onError: (cause: unknown) => void,
  replayEvent: (sessionId: string, event: JsonObject, sequence?: number) => void,
) {
  const [snapshot, setSnapshot] = useState<VersionedSnapshot>(emptySnapshot)
  const [snapshotSessionId, setSnapshotSessionId] = useState('')
  const [pendingPrompts, setPendingPrompts] = useState<PendingPrompt[]>([])
  const [activity, setActivity] = useState<Activity | null>(null)
  const [agentTurnRunning, setAgentTurnRunning] = useState(false)
  const [pendingBash, setPendingBash] = useState<Record<string, string>>({})
  const [plan, setPlan] = useState<PlanState | undefined>()
  const [observedToolDurations, setObservedToolDurations] = useState<ReadonlyMap<string, number>>(
    new Map(),
  )
  const [observedRequestDurations, setObservedRequestDurations] = useState<
    ReadonlyMap<number, number>
  >(new Map())
  const selectedIdRef = useRef(selectedId)
  const snapshotBase = useRef<{ sessionId: string; snapshot: VersionedSnapshot } | undefined>(
    undefined,
  )
  const snapshotRefreshVersionRef = useRef(0)
  const snapshotRefreshRef = useRef<SnapshotRefreshRequest | undefined>(undefined)
  const appliedPiEventSequenceRef = useRef(0)
  const toolStartedAtRef = useRef(new Map<string, number>())
  const requestStartedAtRef = useRef<number | undefined>(undefined)
  const queueUpdateVersionRef = useRef(0)
  /** Instant the newest agent lifecycle event was applied; 0 before any event this session view. */
  const agentEventAppliedAtRef = useRef(0)
  const liveMessageIndexRef = useRef(-1)
  const [stream] = useState(() => createConversationStream(browserTimer))
  const [intermediateRefresh] = useState(() =>
    createLiveFlushScheduler(browserTimer, intermediateRefreshWindowMs)
  )
  selectedIdRef.current = selectedId

  const resetStream = useCallback(() => {
    liveMessageIndexRef.current = -1
    stream.reset()
  }, [stream])

  /** Synchronizes the selected snapshot and replays newer buffered manager events. */
  const refreshSnapshot = useCallback((sessionId: string): Promise<SessionSnapshot | undefined> => {
    intermediateRefresh.cancel()
    if (!sessionId) {
      snapshotRefreshRef.current?.controller.abort()
      snapshotBase.current = undefined
      setSnapshot(emptySnapshot)
      setSnapshotSessionId('')
      return Promise.resolve(undefined)
    }
    const current = snapshotRefreshRef.current
    if (current?.sessionId === sessionId && !current.controller.signal.aborted) {
      current.needsRefresh = true
      return current.promise
    }
    // Drop the response body too, rather than parsing a large snapshot for a session we left.
    current?.controller.abort()
    const controller = new AbortController()
    const { signal } = controller
    const request = {
      sessionId,
      needsRefresh: false,
      controller,
    } as SnapshotRefreshRequest
    request.promise = (async () => {
      let nextSnapshot: VersionedSnapshot | undefined
      // Fetch a newly selected session immediately, while retaining debounce for later refreshes.
      let delayNextRefresh = snapshotBase.current?.sessionId === sessionId
      do {
        if (delayNextRefresh)
          await new Promise<void>((resolve) => window.setTimeout(resolve, snapshotRefreshDelayMs))
        if (signal.aborted) return undefined
        delayNextRefresh = true
        request.needsRefresh = false
        const version = ++snapshotRefreshVersionRef.current
        const fetchedAt = performance.now()
        try {
          const base = snapshotBase.current
          nextSnapshot = await getSnapshot(
            sessionId,
            signal,
            base?.sessionId === sessionId ? base.snapshot : undefined,
          )
          if (signal.aborted) return undefined
          if (version !== snapshotRefreshVersionRef.current || sessionId !== selectedIdRef.current)
            return nextSnapshot
          // Keep the accepted snapshot as the next request's base, never its replay buffer.
          const accepted = { ...nextSnapshot, liveEvents: [] }
          snapshotBase.current = { sessionId, snapshot: accepted }
          setSnapshot(accepted)
          setSnapshotSessionId(sessionId)
          const { messages } = nextSnapshot
          if (base?.sessionId === sessionId && messages.length > base.snapshot.messages.length) {
            setPendingPrompts((current) =>
              pendingPromptsAfterSnapshot(current, messages, base.snapshot.messages.length)
            )
          }
          let displayedMessages: JsonObject[] = messages
          if (stream.messages.length) {
            const entries = conversationMessageEntries(messages, stream.messages)
            stream.setMessages(shareHistoryMessages(stream.messages, entries))
            displayedMessages = entries.map(({ message }) => message)
          }
          const refreshedPlan = planFromMessages(displayedMessages)
          if (displayedMessages.at(-1)?.role === 'user') setPlan(undefined)
          else if (refreshedPlan)
            setPlan((current) => keepAdvancedPlan(current, refreshedPlan))
          // Events lost while the backend or manager was down are never replayed, so a snapshot
          // fetched after the newest applied agent event is the only witness of a missed settle.
          const agentTurn = agentTurnFromSnapshot(
            piSessionBusy(nextSnapshot.state),
            agentEventAppliedAtRef.current,
            fetchedAt,
          )
          if (agentTurn !== undefined) setAgentTurnRunning(agentTurn)
          const latestLiveSequence = nextSnapshot.liveEvents.at(-1)?.sequence ?? 0
          if (latestLiveSequence > appliedPiEventSequenceRef.current) {
            resetStream()
            setActivity(null)
            appliedPiEventSequenceRef.current = 0
            for (const liveEvent of nextSnapshot.liveEvents) {
              replayEvent(
                sessionId,
                liveEvent.data,
                liveEvent.sequence,
              )
            }
          }
          stream.updateTools((current) => pendingHistoryExecutions(current, messages))
          stream.flush()
        } catch (cause) {
          if (
            !signal.aborted
            && version === snapshotRefreshVersionRef.current
            && sessionId === selectedIdRef.current
          ) onError(cause)
          return signal.aborted ? undefined : nextSnapshot
        }
      } while (request.needsRefresh && !signal.aborted)
      return nextSnapshot
    })()
      .finally(() => {
        if (snapshotRefreshRef.current === request) snapshotRefreshRef.current = undefined
      })
    snapshotRefreshRef.current = request
    return request.promise
  }, [intermediateRefresh, onError, replayEvent, resetStream, stream])

  /** Applies a selected-session Pi event once, preserving stream sequence and replay order. */
  const handlePiEvent = useCallback(
    (sessionId: string, event: JsonObject, sequence?: number): void => {
      if (sessionId !== selectedIdRef.current) return
      const nextSequence = advanceEventSequence(appliedPiEventSequenceRef.current, sequence)
      if (nextSequence === null) return
      appliedPiEventSequenceRef.current = nextSequence
      if (event.type === 'queue_update' && Array.isArray(event.steering)) {
        const queue = queuedPrompts(
          event.steering,
          Array.isArray(event.followUp) ? event.followUp : [],
        )
        const version = ++queueUpdateVersionRef.current
        setPendingPrompts((current) => reconcilePromptQueue(current, queue))
        // A dequeue can precede the history write. Keep the placeholder until delivery,
        // then prune cancelled prompts without restoring any the snapshot already consumed.
        void refreshSnapshot(sessionId).finally(() => {
          if (version === queueUpdateVersionRef.current && sessionId === selectedIdRef.current)
            setPendingPrompts((current) => queue.length < current.length ? queue : current)
        })
      }
      if (event.type === 'agent_start') {
        setAgentTurnRunning(true)
        agentEventAppliedAtRef.current = performance.now()
        requestStartedAtRef.current = performance.now()
      }
      const streamedToolCall = toolCallInUpdate(event)
      if (streamedToolCall) {
        stream.updateTools((current) =>
          applyToolCallUpdate(current, streamedToolCall, crypto.randomUUID())
        )
      }
      const toolExecutionUpdate = toolExecutionUpdateInEvent(event)
      if (toolExecutionUpdate)
        stream.updateTools((current) => applyToolExecutionUpdate(current, toolExecutionUpdate))
      if (
        event.type === 'tool_execution_start' && typeof event.toolCallId === 'string'
        && typeof event.toolName === 'string'
      ) {
        const { args, toolCallId: id, toolName: name } = event
        toolStartedAtRef.current.set(id, performance.now())
        stream.updateTools((current) => [
          ...current.filter((execution) => execution.id !== id),
          { id, name, args, status: 'running' },
        ])
      }
      if (
        event.type === 'tool_execution_end' && typeof event.toolCallId === 'string' && typeof event
            .toolName === 'string'
      ) {
        const id = event.toolCallId
        const startedAt = toolStartedAtRef.current.get(id)
        if (startedAt !== undefined) {
          setObservedToolDurations((current) =>
            new Map(current).set(id, performance.now() - startedAt)
          )
          toolStartedAtRef.current.delete(id)
        }
        const details = isObject(event.result) ? event.result.details : undefined
        const result: ToolResult = {
          toolCallId: id,
          toolName: event.toolName,
          content: event.result,
          isError: event.isError === true,
          details,
        }
        stream.updateTools((current) =>
          current.map((execution) =>
            execution.id === id ? { ...execution, partialResult: undefined, result } : execution
          )
        )
        if (event.toolName === updatePlanToolName && !result.isError) {
          const committed = planStateFromDetails(details)
          if (committed) setPlan(committed)
        }
      }
      if (event.type === 'tool_execution_end' || event.type === 'message_end') {
        intermediateRefresh.schedule(() => void refreshSnapshot(sessionId))
      }
      setActivity((current) => {
        const next = activityForPiEvent(current, event)
        return next?.kind === current?.kind ? current : next
      })
      if (event.type === 'message_start') {
        stream.updateTools(interruptToolCallGeneration)
        const message = assistantMessageInEvent(event)
        if (message) {
          const next = startLiveAssistantMessage(
            stream.messages,
            crypto.randomUUID(),
            message,
          )
          liveMessageIndexRef.current = next.length - 1
          stream.setMessages(next)
        }
      }
      if (event.type === 'message_update' || event.type === 'message_end') {
        const index = liveMessageIndexRef.current
        const live = stream.messages[index]
        if (live) {
          const message = assistantMessageAfterEvent(live.message, event)
          if (message && message !== live.message)
            stream.setMessages(stream.messages.with(index, { ...live, message }))
        }
        if (isObject(event.assistantMessageEvent) && event.assistantMessageEvent.type === 'error')
          stream.updateTools(interruptToolCallGeneration)
      }
      const settledRequestDuration = event
              .type === 'agent_settled' && requestStartedAtRef.current !== undefined
        ? performance.now() - requestStartedAtRef.current
        : undefined
      if (event.type === 'message_end' || event.type === 'agent_settled') {
        stream.setMessages(settleLiveMessage(stream.messages, liveMessageIndexRef.current))
        stream.updateTools(interruptToolCallGeneration)
      }
      if (event.type === 'agent_settled') {
        setAgentTurnRunning(false)
        agentEventAppliedAtRef.current = performance.now()
        requestStartedAtRef.current = undefined
        void refreshSnapshot(sessionId).then((nextSnapshot) => {
          if (
            !nextSnapshot || sessionId !== selectedIdRef.current
            || settledRequestDuration === undefined
          ) return
          const requestTimestamp = lastUserTimestamp(nextSnapshot.messages)
          if (requestTimestamp !== undefined)
            setObservedRequestDurations((current) =>
              new Map(current).set(requestTimestamp, settledRequestDuration)
            )
        })
      }
      if (event.type === 'message_update' || event.type === 'tool_execution_update')
        stream.schedule()
      else if (
        event.type === 'message_start' || event.type === 'message_end'
        || event.type === 'tool_execution_start' || event.type === 'tool_execution_end'
        || event.type === 'agent_settled'
      ) stream.flush()
    },
    [intermediateRefresh, refreshSnapshot, stream],
  )

  useEffect(() => {
    resetStream()
    appliedPiEventSequenceRef.current = 0
    snapshotBase.current = undefined
    setSnapshot(emptySnapshot)
    setSnapshotSessionId('')
    setPendingPrompts([])
    queueUpdateVersionRef.current += 1
    setActivity(null)
    setAgentTurnRunning(false)
    agentEventAppliedAtRef.current = 0
    setPlan(undefined)
    setObservedToolDurations(new Map())
    setObservedRequestDurations(new Map())
    toolStartedAtRef.current.clear()
    requestStartedAtRef.current = undefined
    void refreshSnapshot(selectedId)
  }, [refreshSnapshot, resetStream, selectedId])

  useEffect(() => () => {
    stream.cancel()
    intermediateRefresh.cancel()
    snapshotRefreshRef.current?.controller.abort()
    snapshotRefreshRef.current = undefined
  }, [intermediateRefresh, stream])

  const addPendingPrompt = useCallback((prompt: PendingPrompt): void => {
    queueUpdateVersionRef.current += 1
    setPendingPrompts((current) => [...current, prompt])
  }, [])

  /** Roll back only the failed send, not an earlier prompt with the same text. */
  const removePendingPrompt = useCallback((prompt: PendingPrompt): void => {
    setPendingPrompts((current) => {
      const index = current.lastIndexOf(prompt)
      return index < 0 ? current : current.toSpliced(index, 1)
    })
  }, [])

  /** Adds an optimistic user message and returns its removable identity. */
  const addOptimisticUserMessage = useCallback((message: string): string => {
    const id = crypto.randomUUID()
    const next = [...stream.messages, {
      id,
      message: { role: 'user', content: message, timestamp: Date.now() },
      streaming: false,
    }]
    stream.setMessages(next)
    stream.flush()
    // A new turn ends the previous plan, matching the plan tool's commit-per-task contract.
    setPlan(undefined)
    clearPlanTiming(selectedIdRef.current)
    return id
  }, [stream])

  const removeLiveMessage = useCallback((id: string): void => {
    const index = stream.messages.findIndex((message) => message.id === id)
    if (index < 0) return
    if (index < liveMessageIndexRef.current) liveMessageIndexRef.current--
    stream.setMessages(stream.messages.toSpliced(index, 1))
    stream.flush()
  }, [stream])

  const clearActivity = useCallback((): void => setActivity(null), [])
  const runBash = useCallback(async (command: string) => {
    setPendingBash((pending) => ({ ...pending, [selectedId]: command }))
    try {
      await runConversationBash(selectedId, command)
    } finally {
      setPendingBash((pending) => {
        const next = { ...pending }
        delete next[selectedId]
        return next
      })
      if (selectedIdRef.current === selectedId) await refreshSnapshot(selectedId)
    }
  }, [refreshSnapshot, selectedId])

  const resetEventSequence = useCallback((): void => {
    // Do not queue the reconnect snapshot behind a read stranded on the old connection.
    snapshotRefreshRef.current?.controller.abort()
    appliedPiEventSequenceRef.current = 0
  }, [])

  return {
    activity,
    agentTurnRunning,
    addOptimisticUserMessage,
    addPendingPrompt,
    clearActivity,
    flushLiveUpdates: stream.flush,
    handlePiEvent,
    observedRequestDurations,
    observedToolDurations,
    pendingBash: pendingBash[selectedId],
    pendingPrompts,
    plan,
    runBash,
    refreshSnapshot,
    removeLiveMessage,
    removePendingPrompt,
    resetEventSequence,
    snapshot,
    snapshotSessionId,
    stream,
  }
}

/** Returns the timestamp of the most recent user message, if any. */
function lastUserTimestamp(messages: JsonObject[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'user' && typeof message.timestamp === 'number') return message.timestamp
  }
  return undefined
}
