import { useCallback, useEffect, useRef, useState } from 'react'
import { getSnapshot } from '../../api.ts'
import {
  assistantMessageAfterEvent,
  assistantMessageInEvent,
} from '../../../shared/assistant-message-stream.ts'
import { isObject } from '../../../shared/is-object.ts'
import type { JsonObject, SessionSnapshot } from '../../../shared/types.ts'
import { agentTurnFromSnapshot, piSessionBusy } from './agent-turn.ts'
import { activityForPiEvent, type Activity } from './activity.ts'
import { advanceEventSequence } from './event-sequence.ts'
import {
  conversationMessageEntries,
  settleLiveMessage,
  shareHistoryMessages,
  startLiveAssistantMessage,
  type LiveMessage,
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
  type ToolExecution,
  type ToolResult,
} from './tool-protocol.ts'
import { createLiveFlushScheduler } from './live-flush-scheduler.ts'

const emptySnapshot: SessionSnapshot = {
  state: null,
  messages: [],
  models: [],
  commands: [],
  promptTemplates: [],
  stats: null,
  liveEvents: [],
}

const snapshotRefreshDelayMs = 100

interface SnapshotRefreshRequest {
  sessionId: string
  needsRefresh: boolean
  cancelled: boolean
  promise: Promise<SessionSnapshot | undefined>
}

/** Owns the selected conversation snapshot, live stream, replay, tools, and timing state. */
export function useConversationRuntime(
  selectedId: string,
  onError: (cause: unknown) => void,
  replayEvent: (sessionId: string, event: JsonObject, sequence?: number) => void,
) {
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(emptySnapshot)
  const [snapshotSessionId, setSnapshotSessionId] = useState('')
  const [liveMessages, setLiveMessages] = useState<LiveMessage[]>([])
  const [pendingSteering, setPendingSteering] = useState<string[]>([])
  const [activity, setActivity] = useState<Activity | null>(null)
  const [agentTurnRunning, setAgentTurnRunning] = useState(false)
  const [plan, setPlan] = useState<PlanState | undefined>()
  const [toolExecutions, setToolExecutions] = useState<ToolExecution[]>([])
  const [observedToolDurations, setObservedToolDurations] = useState<ReadonlyMap<string, number>>(
    new Map(),
  )
  const [observedRequestDurations, setObservedRequestDurations] = useState<
    ReadonlyMap<number, number>
  >(new Map())
  const selectedIdRef = useRef(selectedId)
  const snapshotSessionIdRef = useRef('')
  const snapshotRefreshVersionRef = useRef(0)
  const snapshotRefreshRef = useRef<SnapshotRefreshRequest | undefined>(undefined)
  const appliedPiEventSequenceRef = useRef(0)
  const toolStartedAtRef = useRef(new Map<string, number>())
  const requestStartedAtRef = useRef<number | undefined>(undefined)
  const queueUpdateVersionRef = useRef(0)
  /** Instant the newest agent lifecycle event was applied; 0 before any event this session view. */
  const agentEventAppliedAtRef = useRef(0)
  const liveMessagesRef = useRef<LiveMessage[]>([])
  const liveMessageIndexRef = useRef(-1)
  const pendingLiveMessagesRef = useRef<LiveMessage[] | undefined>(undefined)
  const [liveFlushScheduler] = useState(() =>
    createLiveFlushScheduler({
      setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimeout: (handle) => window.clearTimeout(handle),
    })
  )
  selectedIdRef.current = selectedId

  /** Applies the latest streamed assistant messages after cancelling their scheduled flush. */
  const flushLiveUpdates = useCallback(() => {
    liveFlushScheduler.cancel()
    const pending = pendingLiveMessagesRef.current
    pendingLiveMessagesRef.current = undefined
    if (pending) {
      liveMessagesRef.current = pending
      setLiveMessages(pending)
    }
  }, [liveFlushScheduler])

  /** Queues assistant message updates and renders the latest at most every 16 ms. */
  const queueLiveMessage = useCallback((message: JsonObject) => {
    const index = liveMessageIndexRef.current
    if (index < 0) return
    const next = [...(pendingLiveMessagesRef.current ?? liveMessagesRef.current)]
    next[index] = { ...next[index], message }
    pendingLiveMessagesRef.current = next
    liveFlushScheduler.schedule(flushLiveUpdates)
  }, [flushLiveUpdates, liveFlushScheduler])

  /** Clears streamed assistant messages when the displayed session changes. */
  const clearLiveMessages = useCallback(() => {
    liveFlushScheduler.cancel()
    pendingLiveMessagesRef.current = undefined
    liveMessagesRef.current = []
    liveMessageIndexRef.current = -1
    setLiveMessages([])
  }, [liveFlushScheduler])

  /** Synchronizes the selected snapshot and replays newer buffered manager events. */
  const refreshSnapshot = useCallback((sessionId: string): Promise<SessionSnapshot | undefined> => {
    if (!sessionId) {
      const current = snapshotRefreshRef.current
      if (current) current.cancelled = true
      snapshotSessionIdRef.current = ''
      setSnapshot(emptySnapshot)
      setSnapshotSessionId('')
      return Promise.resolve(undefined)
    }
    const current = snapshotRefreshRef.current
    if (current?.sessionId === sessionId) {
      current.needsRefresh = true
      return current.promise
    }
    if (current) current.cancelled = true
    const request = {
      sessionId,
      needsRefresh: false,
      cancelled: false,
    } as SnapshotRefreshRequest
    request.promise = (async () => {
      let nextSnapshot: SessionSnapshot | undefined
      // Fetch a newly selected session immediately, while retaining debounce for later refreshes.
      let delayNextRefresh = snapshotSessionIdRef.current === sessionId
      do {
        if (delayNextRefresh)
          await new Promise<void>((resolve) => window.setTimeout(resolve, snapshotRefreshDelayMs))
        if (request.cancelled) return nextSnapshot
        delayNextRefresh = true
        request.needsRefresh = false
        const version = ++snapshotRefreshVersionRef.current
        const fetchedAt = performance.now()
        try {
          nextSnapshot = await getSnapshot(sessionId)
          if (request.cancelled) return nextSnapshot
          if (version !== snapshotRefreshVersionRef.current || sessionId !== selectedIdRef.current)
            return nextSnapshot
          flushLiveUpdates()
          snapshotSessionIdRef.current = sessionId
          // Replay events below, but never retain the replay buffer as part of the rendered state.
          setSnapshot({ ...nextSnapshot, liveEvents: [] })
          setSnapshotSessionId(sessionId)
          const { messages } = nextSnapshot
          const entries = conversationMessageEntries(messages, liveMessagesRef.current)
          const shared = shareHistoryMessages(liveMessagesRef.current, entries)
          if (shared !== liveMessagesRef.current) {
            liveMessagesRef.current = shared
            setLiveMessages(shared)
          }
          const displayedMessages = entries.map(({ message }) => message)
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
            clearLiveMessages()
            setActivity(null)
            setToolExecutions([])
            appliedPiEventSequenceRef.current = 0
            for (const liveEvent of nextSnapshot.liveEvents) {
              replayEvent(
                sessionId,
                liveEvent.data,
                liveEvent.sequence,
              )
            }
          }
          setToolExecutions((current) => pendingHistoryExecutions(current, messages))
        } catch (cause) {
          if (
            !request.cancelled
            && version === snapshotRefreshVersionRef.current
            && sessionId === selectedIdRef.current
          ) onError(cause)
          return nextSnapshot
        }
      } while (request.needsRefresh && !request.cancelled)
      return nextSnapshot
    })()
      .finally(() => {
        if (snapshotRefreshRef.current === request) snapshotRefreshRef.current = undefined
      })
    snapshotRefreshRef.current = request
    return request.promise
  }, [clearLiveMessages, flushLiveUpdates, onError, replayEvent])

  /** Applies a selected-session Pi event once, preserving stream sequence and replay order. */
  const handlePiEvent = useCallback(
    (sessionId: string, event: JsonObject, sequence?: number): void => {
      if (sessionId !== selectedIdRef.current) return
      const nextSequence = advanceEventSequence(appliedPiEventSequenceRef.current, sequence)
      if (nextSequence === null) return
      appliedPiEventSequenceRef.current = nextSequence
      if (event.type === 'queue_update' && Array.isArray(event.steering)) {
        const steering = event.steering.filter((message): message is string =>
          typeof message === 'string'
        )
        const version = ++queueUpdateVersionRef.current
        setPendingSteering((current) => steering.length > current.length ? steering : current)
        void refreshSnapshot(sessionId).finally(() => {
          if (version === queueUpdateVersionRef.current && sessionId === selectedIdRef.current)
            setPendingSteering(steering)
        })
      }
      if (event.type === 'agent_start') {
        setAgentTurnRunning(true)
        agentEventAppliedAtRef.current = performance.now()
        requestStartedAtRef.current = performance.now()
      }
      const streamedToolCall = toolCallInUpdate(event)
      if (streamedToolCall) {
        setToolExecutions((current) =>
          applyToolCallUpdate(current, streamedToolCall, crypto.randomUUID())
        )
      }
      const toolExecutionUpdate = toolExecutionUpdateInEvent(event)
      if (toolExecutionUpdate)
        setToolExecutions((current) => applyToolExecutionUpdate(current, toolExecutionUpdate))
      if (
        event.type === 'tool_execution_start' && typeof event.toolCallId === 'string'
        && typeof event.toolName === 'string'
      ) {
        const { args, toolCallId: id, toolName: name } = event
        toolStartedAtRef.current.set(id, performance.now())
        setToolExecutions((current) => [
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
        setToolExecutions((current) =>
          current.map((execution) => execution.id === id ? { ...execution, result } : execution)
        )
        if (event.toolName === updatePlanToolName && !result.isError) {
          const committed = planStateFromDetails(details)
          if (committed) setPlan(committed)
        }
        void refreshSnapshot(sessionId)
      }
      setActivity((current) => {
        const next = activityForPiEvent(current, event)
        return next?.kind === current?.kind ? current : next
      })
      if (event.type === 'message_start') {
        flushLiveUpdates()
        setToolExecutions(interruptToolCallGeneration)
        const message = assistantMessageInEvent(event)
        if (message) {
          const next = startLiveAssistantMessage(
            liveMessagesRef.current,
            crypto.randomUUID(),
            message,
          )
          liveMessagesRef.current = next
          liveMessageIndexRef.current = next.length - 1
          setLiveMessages(next)
        }
      }
      if (event.type === 'message_update' && isObject(event.assistantMessageEvent)) {
        const live = (pendingLiveMessagesRef.current ?? liveMessagesRef.current)[
          liveMessageIndexRef.current
        ]
        const message = assistantMessageAfterEvent(live?.message ?? null, event)
        if (message) queueLiveMessage(message)
        if (event.assistantMessageEvent.type === 'error')
          setToolExecutions(interruptToolCallGeneration)
      }
      if (event.type === 'message_end') {
        const live = (pendingLiveMessagesRef.current ?? liveMessagesRef.current)[
          liveMessageIndexRef.current
        ]
        const message = assistantMessageAfterEvent(live?.message ?? null, event)
        if (message) queueLiveMessage(message)
      }
      const settledRequestDuration = event
              .type === 'agent_settled' && requestStartedAtRef.current !== undefined
        ? performance.now() - requestStartedAtRef.current
        : undefined
      if (event.type === 'agent_settled') {
        setAgentTurnRunning(false)
        agentEventAppliedAtRef.current = performance.now()
        requestStartedAtRef.current = undefined
      }
      if (event.type === 'message_end' || event.type === 'agent_settled') {
        const liveMessages = pendingLiveMessagesRef.current ?? liveMessagesRef.current
        const current = liveMessages[liveMessageIndexRef.current]
        if (current?.streaming) {
          pendingLiveMessagesRef.current = settleLiveMessage(
            liveMessages,
            liveMessageIndexRef.current,
          )
        }
        flushLiveUpdates()
        setToolExecutions(interruptToolCallGeneration)
        void refreshSnapshot(sessionId).then((nextSnapshot) => {
          if (!nextSnapshot || settledRequestDuration === undefined) return
          const requestTimestamp = lastUserTimestamp(nextSnapshot.messages)
          if (requestTimestamp !== undefined)
            setObservedRequestDurations((current) =>
              new Map(current).set(requestTimestamp, settledRequestDuration)
            )
        })
      }
    },
    [flushLiveUpdates, queueLiveMessage, refreshSnapshot],
  )

  useEffect(() => {
    clearLiveMessages()
    appliedPiEventSequenceRef.current = 0
    snapshotSessionIdRef.current = ''
    setSnapshot(emptySnapshot)
    setSnapshotSessionId('')
    setPendingSteering([])
    queueUpdateVersionRef.current += 1
    setActivity(null)
    setAgentTurnRunning(false)
    agentEventAppliedAtRef.current = 0
    setPlan(undefined)
    setToolExecutions([])
    setObservedToolDurations(new Map())
    setObservedRequestDurations(new Map())
    toolStartedAtRef.current.clear()
    requestStartedAtRef.current = undefined
    void refreshSnapshot(selectedId)
  }, [clearLiveMessages, refreshSnapshot, selectedId])

  useEffect(() => () => liveFlushScheduler.cancel(), [liveFlushScheduler])

  const addPendingSteering = useCallback((message: string): void => {
    setPendingSteering((current) => [...current, message])
  }, [])

  /** Removes the most recently queued optimistic steering message after a send failure. */
  const removePendingSteering = useCallback((message: string): void => {
    setPendingSteering((current) => {
      const index = current.lastIndexOf(message)
      return index < 0 ? current : current.toSpliced(index, 1)
    })
  }, [])

  /** Adds an optimistic user message and returns its removable identity. */
  const addOptimisticUserMessage = useCallback((message: string): string => {
    flushLiveUpdates()
    const id = crypto.randomUUID()
    const next = [...liveMessagesRef.current, {
      id,
      message: { role: 'user', content: message, timestamp: Date.now() },
      streaming: false,
    }]
    liveMessagesRef.current = next
    setLiveMessages(next)
    // A new turn ends the previous plan, matching the plan tool's commit-per-task contract.
    setPlan(undefined)
    clearPlanTiming(selectedIdRef.current)
    return id
  }, [flushLiveUpdates])

  const removeLiveMessage = useCallback((id: string): void => {
    liveMessagesRef.current = liveMessagesRef.current.filter((message) => message.id !== id)
    setLiveMessages(liveMessagesRef.current)
  }, [])

  const clearActivity = useCallback((): void => setActivity(null), [])
  const resetEventSequence = useCallback((): void => {
    appliedPiEventSequenceRef.current = 0
  }, [])

  return {
    activity,
    agentTurnRunning,
    addOptimisticUserMessage,
    addPendingSteering,
    clearActivity,
    flushLiveUpdates,
    handlePiEvent,
    liveMessages,
    observedRequestDurations,
    observedToolDurations,
    pendingSteering,
    plan,
    refreshSnapshot,
    removeLiveMessage,
    removePendingSteering,
    resetEventSequence,
    snapshot,
    snapshotSessionId,
    toolExecutions,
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
