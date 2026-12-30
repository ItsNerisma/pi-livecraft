import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type KeyboardEvent,
  type WheelEvent,
} from 'react'
import type { JsonObject } from '../../../shared/types.ts'
import type { Activity } from './activity.ts'
import type { ConversationStream } from './conversation-stream.ts'
import { requestUsageByMessage, turnUsageByMessage } from './message-usage.ts'
import {
  assistantTurnParts,
  indexConversationHistory,
  reconcileLiveMessages,
  renderedConversationEntries,
  type LiveMessage,
} from './message-reconciliation.ts'
import { toolCallsInMessage, toolResultInMessage, type ToolExecution } from './tool-protocol.ts'
import type { SessionAnalysisTarget } from '../session-analysis/session-analysis.ts'
import { ActivityIndicator } from './ActivityIndicator.tsx'
import { MessageCard, RequestSummary } from './MessageCard.tsx'
import { BashActionProvider } from './CodeBlock.tsx'
import { bashOutput } from './bash-execution.ts'
import { UserMessageRail } from './UserMessageRail.tsx'
import { useHistoryWindow } from './useHistoryWindow.ts'
import {
  forgetReadingPosition,
  matchesReadingAnchor,
  readReadingPosition,
  readingAnchorForMessage,
  readingRestoreStart,
  rememberReadingPosition,
  visibleHistoryAnchor,
  type ReadingAnchor,
} from './reading-position.ts'
import { isVisibleConversationMessage } from './message-display.ts'
import { ToolCallCard } from './ToolCallCard.tsx'
import { userMessageAnchors, type UserMessageAnchor } from './user-message-anchors.ts'
import { PlanPanel } from '../plan/PlanPanel.tsx'
import {
  completedPlanFromToolResult,
  mergePlanHistory,
  plansByTurnUsage,
  type PlanState,
} from '../plan/plan-state.ts'
import {
  conversationHistoryStart,
  conversationWindowStart,
  dismissesKeyboardOnUpwardScroll,
  resumesAutoScrollAfterDownwardScroll,
  shouldRevealOlderHistory,
  suspendsAutoScrollAfterUpwardScroll,
} from './conversation-scroll.ts'

/** A resolved thread destination: the selector to reveal, its scroll alignment, and its highlight key. */
interface ThreadNavigation {
  selector: string
  block: ScrollLogicalPosition
  highlight: string
}

/** Gives the browser time to start native wheel, key, or touch scrolling. */
const upwardScrollIntentWindowMs = 200
const noLiveToolCalls: ReadonlySet<string> = new Set()

/** Keep high-frequency updates below App so typing and sidebars do not compete with the stream. */
export function LiveConversation(
  { stream, onRunBash, ...props }:
    & Omit<ComponentProps<typeof Conversation>, 'liveMessages' | 'toolExecutions'>
    & {
      stream: ConversationStream
      onRunBash: ((command: string) => Promise<void>) | null
    },
) {
  const frame = useSyncExternalStore(stream.subscribe, stream.getSnapshot)
  return (
    <BashActionProvider run={onRunBash} workingDirectory={props.workingDirectory}>
      <Conversation {...props} {...frame} />
    </BashActionProvider>
  )
}

/** Assembles history, the live stream, and tool executions according to the selected detail level. */
export function Conversation(
  {
    activity,
    agentName,
    agentTurnRunning,
    messages,
    historyStart = 0,
    revision,
    liveMessages,
    conversationView,
    navigationRequest,
    pendingBash,
    repositoryRoot,
    scrollToBottomRequest,
    sessionId,
    toolDurations,
    toolExecutions,
    workingDirectory,
    onError,
    onFork,
  }: {
    activity: Activity | null
    agentName?: string
    agentTurnRunning: boolean
    messages: JsonObject[]
    historyStart?: number
    revision?: string
    liveMessages: LiveMessage[]
    conversationView: 'simple' | 'semi-detailed' | 'detailed'
    navigationRequest?: { id: number; target: SessionAnalysisTarget }
    pendingBash?: string
    repositoryRoot?: string | null
    scrollToBottomRequest: number
    sessionId: string
    toolDurations: ReadonlyMap<string, number>
    toolExecutions: ToolExecution[]
    workingDirectory: string
    onError: (cause: unknown) => void
    onFork?: (entryId: string) => Promise<boolean>
  },
) {
  const showToolCalls = conversationView !== 'simple'
  const semiDetailed = conversationView === 'semi-detailed'
  const { messages: allMessages, start, reveal, cancel, loadOutput } = useHistoryWindow(
    sessionId,
    messages,
    historyStart,
    revision,
    onError,
  )
  const history = useMemo(() => indexConversationHistory(allMessages), [allMessages])
  const live = useMemo(() => reconcileLiveMessages(history, liveMessages), [history, liveMessages])
  const lastUserIndex = useMemo(
    () => allMessages.findLastIndex((message) => message.role === 'user'),
    [allMessages],
  )
  const hasPendingUser = live.pending.some(({ message }) => message.role === 'user')
  const lastUserHistoryIndex = hasPendingUser ? allMessages.length : lastUserIndex
  const { visibleMessages, toolHistoryIndexes, resultsByCallId } = useMemo(
    () => {
      const visible = allMessages.filter(isVisibleConversationMessage)
      const toolHistoryIndexes = new Map<string, number>()
      allMessages.forEach((message, index) => {
        for (const call of toolCallsInMessage(message)) toolHistoryIndexes.set(call.id, index)
      })
      const results = new Map(allMessages.flatMap((message) => {
        const result = toolResultInMessage(message)
        return result ? [[result.toolCallId, result] as const] : []
      }))
      return {
        visibleMessages: visible,
        toolHistoryIndexes,
        resultsByCallId: results,
      }
    },
    [allMessages],
  )
  const executionsByCallId = useMemo(
    () => new Map(toolExecutions.map((execution) => [execution.id, execution])),
    [toolExecutions],
  )
  const liveToolCallIds = useMemo(() => {
    const ids = new Set<string>()
    for (const { message } of live.pending) {
      for (const call of toolCallsInMessage(message)) ids.add(call.id)
    }
    return ids.size ? ids : noLiveToolCalls
  }, [live.pending])
  const historyPlans = useMemo(() => {
    const plans = new Map<string, PlanState>()
    for (const [id, result] of resultsByCallId) {
      const plan = completedPlanFromToolResult(result)
      if (plan) plans.set(id, plan)
    }
    return plans
  }, [resultsByCallId])
  const completedPlansByCallId = useMemo(() => {
    const plans = new Map<string, PlanState>()
    for (const [id, plan] of historyPlans) {
      if (toolHistoryIndexes.has(id) || liveToolCallIds.has(id)) plans.set(id, plan)
    }
    for (const execution of toolExecutions) {
      if (plans.has(execution.id)) continue
      const plan = completedPlanFromToolResult(execution.result)
      if (plan) plans.set(execution.id, plan)
    }
    return plans
  }, [historyPlans, liveToolCallIds, toolHistoryIndexes, toolExecutions])
  const completedPlanPayloads = useMemo(
    () => new Set([...completedPlansByCallId.values()].map(({ plan }) => JSON.stringify(plan))),
    [completedPlansByCallId],
  )
  // Partial arguments and output cannot close a turn. Keep usage and plan history stable
  // until a live result actually adds a resolved call to the snapshot.
  const historyResultIds = useMemo(() => new Set(resultsByCallId.keys()), [resultsByCallId])
  const resolvedCallIds = useMemo(() => {
    let ids = historyResultIds
    for (const { id, result } of toolExecutions) {
      if (!result || ids.has(id)) continue
      if (ids === historyResultIds) ids = new Set(historyResultIds)
      ids.add(id)
    }
    return ids
  }, [historyResultIds, toolExecutions])
  const { usagesByMessage, summaries, lastUsageIndex } = useMemo(
    () => {
      const usagesByMessage = turnUsageByMessage(allMessages, resolvedCallIds)
      const summaries = requestUsageByMessage(allMessages, usagesByMessage)
      return { usagesByMessage, summaries, lastUsageIndex: [...summaries.keys()].at(-1) ?? -1 }
    },
    [allMessages, resolvedCallIds],
  )
  const currentTurnUsageIndex = lastUsageIndex > lastUserHistoryIndex ? lastUsageIndex : -1
  const plansByUsageIndex = useMemo(
    () => plansByTurnUsage(allMessages, new Set(usagesByMessage.keys())),
    [allMessages, usagesByMessage],
  )
  const [retainedPlans, setRetainedPlans] = useState(() => plansByUsageIndex)
  const visiblePlans = useMemo(
    () => mergePlanHistory(retainedPlans, plansByUsageIndex),
    [plansByUsageIndex, retainedPlans],
  )
  useEffect(() => {
    setRetainedPlans((current) => mergePlanHistory(current, plansByUsageIndex))
  }, [plansByUsageIndex])
  const historyAnchors = useMemo(() => userMessageAnchors(history.entries), [history])
  const railAnchors = hasPendingUser
    ? historyAnchors.concat(userMessageAnchors(live.pending))
    : historyAnchors
  const [readingFrom, setReadingFrom] = useState<number>()
  const renderedHistoryStart = useMemo(
    () => Math.max(start, conversationWindowStart(allMessages, readingFrom)),
    [allMessages, readingFrom, start],
  )
  const renderedMessageEntries = useMemo(
    () => renderedConversationEntries(history.entries, live, renderedHistoryStart),
    [history, live, renderedHistoryStart],
  )
  const conversationRef = useRef<HTMLDivElement>(null)
  const conversationContentRef = useRef<HTMLDivElement>(null)
  const allMessagesRef = useRef(allMessages)
  allMessagesRef.current = allMessages
  const prependAnchorRef = useRef<{ element: HTMLElement; top: number } | undefined>(undefined)
  const autoScrollRef = useRef(true)
  const previousScrollTopRef = useRef(0)
  const upwardScrollIntentUntilRef = useRef(0)
  /** Prevents onScroll from re-enabling auto-scroll during a navigation scroll. */
  const navigationInProgressRef = useRef(false)
  const restoreTokenRef = useRef(0)
  const restorePendingRef = useRef(false)
  const insufficientAnchorDataRef = useRef(false)
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)
  const [highlightedTarget, setHighlightedTarget] = useState<string>()
  const [navigation, setNavigation] = useState<ThreadNavigation>()
  const [restoration, setRestoration] = useState<ReadingAnchor>()
  const cancelRestoration = useCallback(() => {
    restoreTokenRef.current += 1
    restorePendingRef.current = false
    setRestoration(undefined)
  }, [])

  /** Preserves the reading position if the browser did not already anchor the prepend. */
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current
    prependAnchorRef.current = undefined
    const conversation = conversationRef.current
    if (!conversation || !anchor?.element.isConnected) return
    conversation.scrollTop += anchor.element.getBoundingClientRect().top - anchor.top
    previousScrollTopRef.current = conversation.scrollTop
  }, [renderedHistoryStart])

  /** Keeps a followed conversation pinned to its latest rendered content before paint. */
  const scrollToLiveBottom = useCallback(() => {
    const conversation = conversationRef.current
    if (!autoScrollRef.current || !conversation) return
    conversation.scrollTop = conversation.scrollHeight
    previousScrollTopRef.current = conversation.scrollTop
  }, [])

  // Read scrollHeight after layout, not after every token. The viewport can also shrink
  // independently when the composer grows or a panel opens.
  useLayoutEffect(() => {
    const content = conversationContentRef.current
    const viewport = conversationRef.current
    if (!content || !viewport) return
    const observer = new ResizeObserver(scrollToLiveBottom)
    observer.observe(content)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [scrollToLiveBottom])

  const handledScrollRequestRef = useRef(scrollToBottomRequest)
  useEffect(() => {
    if (scrollToBottomRequest === handledScrollRequestRef.current) return
    handledScrollRequestRef.current = scrollToBottomRequest
    if (scrollToBottomRequest > 0) resumeAutoScroll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollToBottomRequest])

  /** Mounts only the missing range needed to reach a navigation target. */
  const navigateTo = useCallback((destination: ThreadNavigation, historyIndex?: number) => {
    cancelRestoration()
    forgetReadingPosition(sessionId)
    const from = Math.min(renderedHistoryStart, historyIndex ?? renderedHistoryStart)
    reveal(from, () => {
      setReadingFrom(from)
      setNavigation(destination)
    }, true)
  }, [cancelRestoration, renderedHistoryStart, reveal, sessionId])

  const navigateToAnalysis = useEffectEvent((target: SessionAnalysisTarget) => {
    const historyIndex = target.kind === 'tool' ? toolHistoryIndexes.get(target.id) : target.index
    navigateTo(navigationForTarget(target), historyIndex)
  })
  useLayoutEffect(() => {
    if (navigationRequest) navigateToAnalysis(navigationRequest.target)
  }, [navigationRequest])

  const navigateToAnchor = useCallback((anchor: UserMessageAnchor) => {
    navigateTo(
      { selector: anchor.selector, block: 'end', highlight: anchor.highlight },
      anchor.historyIndex,
    )
  }, [navigateTo])

  /** Restores the reading position saved for this session, once per mount. */
  useLayoutEffect(() => {
    const conversation = conversationRef.current
    const anchor = readReadingPosition(sessionId)
    if (anchor && !navigationRequest) {
      if (allMessagesRef.current.length === 0) {
        // Keep the anchor while the thread has no data to validate it against.
        insufficientAnchorDataRef.current = true
      } else if (!matchesReadingAnchor(anchor, allMessagesRef.current)) {
        forgetReadingPosition(sessionId)
      } else {
        const token = restoreTokenRef.current + 1
        restoreTokenRef.current = token
        restorePendingRef.current = true
        autoScrollRef.current = false
        setShowScrollToBottom(true)
        const from = readingRestoreStart(anchor.index, renderedHistoryStart)
        reveal(from, () => {
          if (restoreTokenRef.current !== token) return
          setReadingFrom(from)
          setRestoration(anchor)
        }, true)
      }
    }
    return () => {
      if (restorePendingRef.current || navigationInProgressRef.current) return
      if (!autoScrollRef.current) {
        const saved = conversation && readingAnchorFromDom(conversation, allMessagesRef.current)
        if (saved) rememberReadingPosition(sessionId, saved)
        else forgetReadingPosition(sessionId)
        return
      }
      if (!insufficientAnchorDataRef.current) forgetReadingPosition(sessionId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Applies the restored anchor once its history entry is mounted. */
  useLayoutEffect(() => {
    if (!restoration) return
    const conversation = conversationRef.current
    const target = conversation?.querySelector<HTMLElement>(
      `[data-message-index="${restoration.index}"]`,
    )
    if (!conversation || !target) {
      restoreTokenRef.current += 1
      restorePendingRef.current = false
      setRestoration(undefined)
      forgetReadingPosition(sessionId)
      autoScrollRef.current = true
      setReadingFrom(undefined)
      setShowScrollToBottom(false)
      if (conversation) {
        conversation.scrollTop = conversation.scrollHeight
        previousScrollTopRef.current = conversation.scrollTop
      }
      return
    }
    const currentOffset = target.getBoundingClientRect().top
      - conversation.getBoundingClientRect().top
    conversation.scrollTop += currentOffset - restoration.offset
    previousScrollTopRef.current = conversation.scrollTop
    restorePendingRef.current = false
    setRestoration(undefined)
  }, [renderedHistoryStart, restoration, sessionId])

  const forkConversation = useMemo(
    () =>
      onFork
        ? (entryId: string) => {
          cancelRestoration()
          cancel()
          forgetReadingPosition(sessionId)
          return onFork(entryId)
        }
        : undefined,
    [cancel, cancelRestoration, onFork, sessionId],
  )

  // Disable resize-driven live scrolling before revealing the mounted target.
  useLayoutEffect(() => {
    if (!navigation) return
    const { block, highlight, selector } = navigation
    const conversation = conversationRef.current
    const target = conversation?.querySelector<HTMLElement>(selector)
    if (!conversation || !target) return
    autoScrollRef.current = false
    navigationInProgressRef.current = true
    setShowScrollToBottom(true)
    let cancelled = false
    let finished = false
    let highlightTimeout: number | undefined
    let fallbackRaf: number | undefined
    const finishNavigation = () => {
      if (cancelled || finished) return
      finished = true
      window.cancelAnimationFrame(fallbackRaf ?? 0)
      conversation.removeEventListener('scrollend', finishNavigation)
      navigationInProgressRef.current = false
      setHighlightedTarget(highlight)
      highlightTimeout = window.setTimeout(() => {
        if (!cancelled) setHighlightedTarget(undefined)
      }, 1500)
    }
    // Wait two frames for the target to mount and its layout to settle before scrolling.
    requestAnimationFrame(() => {
      if (cancelled) return
      requestAnimationFrame(() => {
        if (cancelled) return
        conversation.addEventListener('scrollend', finishNavigation)
        target.scrollIntoView({
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'auto'
            : 'smooth',
          block,
        })
        // Fallback for browsers without scrollend: poll until position stabilizes.
        let stableFrames = 0
        let lastTop = conversation.scrollTop
        const poll = () => {
          if (cancelled || finished) return
          if (conversation.scrollTop === lastTop) {
            stableFrames += 1
            if (stableFrames >= 3) {
              finishNavigation()
              return
            }
          } else {
            lastTop = conversation.scrollTop
            stableFrames = 0
          }
          fallbackRaf = requestAnimationFrame(poll)
        }
        fallbackRaf = requestAnimationFrame(poll)
      })
    })
    return () => {
      cancelled = true
      conversation.removeEventListener('scrollend', finishNavigation)
      window.cancelAnimationFrame(fallbackRaf ?? 0)
      window.clearTimeout(highlightTimeout)
      navigationInProgressRef.current = false
    }
  }, [navigation])

  /** Reveals one older batch on demand without moving the currently displayed messages. */
  function revealOlderHistory(conversation: HTMLDivElement): void {
    if (!shouldRevealOlderHistory(renderedHistoryStart, conversation.scrollTop)) return
    if (navigationInProgressRef.current) return
    suspendAutoScroll()
    const from = conversationHistoryStart(allMessages, renderedHistoryStart)
    reveal(from, () => {
      // Measure just before the prepend, not before waiting for the network.
      const element = conversationContentRef.current?.querySelector<HTMLElement>(
        '[data-message-index]',
      )
      if (element) prependAnchorRef.current = { element, top: element.getBoundingClientRect().top }
      setReadingFrom(from)
    })
  }

  /** Tracks scrolling without mistaking layout-driven Markdown reflows for user input. */
  function handleConversationScroll(): void {
    const el = conversationRef.current
    if (!el) return
    const previousScrollTop = previousScrollTopRef.current
    previousScrollTopRef.current = el.scrollTop
    if (navigationInProgressRef.current) return
    if (suspendsAutoScrollAfterUpwardScroll(previousScrollTop, el.scrollTop)) {
      dismissMobileKeyboard(previousScrollTop, el.scrollTop)
      if (performance.now() < upwardScrollIntentUntilRef.current) {
        upwardScrollIntentUntilRef.current = 0
        suspendAutoScroll()
      }
      if (!autoScrollRef.current) revealOlderHistory(el)
      return
    }
    if (
      autoScrollRef.current || !resumesAutoScrollAfterDownwardScroll(
        previousScrollTop,
        el.scrollTop,
        el.scrollHeight,
        el.clientHeight,
      )
    ) return
    cancelRestoration()
    forgetReadingPosition(sessionId)
    cancel()
    autoScrollRef.current = true
    setReadingFrom(undefined)
    setShowScrollToBottom(false)
  }

  /** Closes the touch keyboard when the reader scrolls back into earlier messages. */
  function dismissMobileKeyboard(previousScrollTop: number, scrollTop: number): void {
    const active = document.activeElement
    const focused = active instanceof HTMLElement ? active : null
    if (
      !dismissesKeyboardOnUpwardScroll(
        previousScrollTop,
        scrollTop,
        window.matchMedia('(pointer: coarse)').matches,
        focused,
      )
    ) return
    focused?.blur()
  }

  /** Stops following as soon as deliberate upward movement is observed. */
  function suspendAutoScroll(): void {
    autoScrollRef.current = false
    setReadingFrom(renderedHistoryStart)
    setShowScrollToBottom(true)
  }

  /** Handles upward intent even at the top, where a scroll event might not fire. */
  function markUpwardScrollIntent(): void {
    const conversation = conversationRef.current
    if (conversation && conversation.scrollTop <= 0) revealOlderHistory(conversation)
    upwardScrollIntentUntilRef.current = performance.now() + upwardScrollIntentWindowMs
  }

  function handleConversationWheel(event: WheelEvent<HTMLDivElement>): void {
    if (event.deltaY < 0) markUpwardScrollIntent()
  }

  function handleConversationKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey))
      markUpwardScrollIntent()
  }

  /** Resumes automatic scrolling and returns to the bottom of the conversation. */
  function resumeAutoScroll(): void {
    cancelRestoration()
    forgetReadingPosition(sessionId)
    cancel()
    autoScrollRef.current = true
    setReadingFrom(undefined)
    setShowScrollToBottom(false)
    const conversation = conversationRef.current
    if (!conversation) return
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth'
    conversation.scrollTo({ top: conversation.scrollHeight, behavior })
  }

  let awaitingAssistant = true
  return (
    <div className='conversation-shell'>
      <section
        aria-live='polite'
        className='conversation'
        onKeyDown={handleConversationKeyDown}
        onPointerMove={(event) => {
          if (event.buttons > 0) markUpwardScrollIntent()
        }}
        onScroll={handleConversationScroll}
        onTouchMove={markUpwardScrollIntent}
        onWheel={handleConversationWheel}
        ref={conversationRef}
        tabIndex={0}
      >
        <div className='conversation-content' ref={conversationContentRef}>
          {renderedMessageEntries.map((entry) => {
            const { message } = entry
            if (message.role === 'user') awaitingAssistant = true
            const byline = awaitingAssistant && message.role === 'assistant' && (
              <div className='assistant-byline'>
                <span aria-hidden='true'>π</span> Pi
                {typeof message.model === 'string' && <small>{message.model}</small>}
              </div>
            )
            if (entry.source === 'history') {
              const index = entry.historyIndex
              const calls = toolCallsInMessage(message).filter((call) =>
                showToolCalls || completedPlansByCallId.has(call.id)
              )
              const summary = summaries.get(index)
              const planForTurn = visiblePlans.get(index)
              const planKey = planForTurn ? JSON.stringify(planForTurn.plan) : undefined
              const planAlreadyFollowsCall = planKey !== undefined
                && completedPlanPayloads.has(planKey)
              if (!isVisibleConversationMessage(message) && calls.length === 0) return null
              if (byline) awaitingAssistant = false
              return (
                <div
                  className={highlightedTarget === `message:${index}`
                    ? 'conversation-target'
                    : undefined}
                  data-message-index={index}
                  key={entry.key}
                >
                  {byline}
                  {message.role === 'bashExecution'
                    ? (
                      <ToolCallCard
                        args={{ command: message.command }}
                        hasResult
                        id={`bash:${index}`}
                        name='bash'
                        onError={onError}
                        resultContent={bashOutput(message)}
                        resultError={message.cancelled === true
                          || (typeof message.exitCode === 'number' && message.exitCode !== 0)}
                        semiDetailed={semiDetailed}
                        workingDirectory={workingDirectory}
                      />
                    )
                    : isVisibleConversationMessage(message) && (
                      <MessageCard message={message} onError={onError} onFork={forkConversation} />
                    )}
                  {calls.map((call) => {
                    const execution = executionsByCallId.get(call.id)
                    const result = resultsByCallId.get(call.id) ?? execution?.result
                    const completedPlan = completedPlansByCallId.get(call.id)
                    return (
                      <Fragment key={call.id}>
                        {showToolCalls && (
                          <ToolCallCard
                            args={call.args}
                            hasResult={result !== undefined}
                            semiDetailed={semiDetailed}
                            id={call.id}
                            durationMs={toolDurations.get(call.id)}
                            interrupted={execution?.status === 'interrupted'}
                            name={call.name}
                            onError={onError}
                            partialResultContent={execution?.partialResult?.content}
                            repositoryRoot={repositoryRoot}
                            resultContent={result?.content}
                            deferredOutputLength={result?.deferredOutputLength}
                            loadOutput={result?.deferredOutputLength !== undefined
                              ? loadOutput
                              : undefined}
                            workingDirectory={workingDirectory}
                            resultDetails={result?.details}
                            resultError={result?.isError}
                            streaming={execution?.status === 'generating'}
                            streamingArguments={execution?.rawArguments}
                            targeted={highlightedTarget === `tool:${call.id}`}
                          />
                        )}
                        {completedPlan && (
                          <PlanPanel
                            key={`plan:${call.id}`}
                            plan={completedPlan}
                            running={false}
                            sessionId={sessionId}
                            placement='conversation'
                          />
                        )}
                      </Fragment>
                    )
                  })}
                  {planForTurn && !planAlreadyFollowsCall
                    && !(agentTurnRunning && index === currentTurnUsageIndex) && (
                    <PlanPanel
                      key={`${sessionId}:${index}`}
                      plan={planForTurn}
                      running={false}
                      sessionId={sessionId}
                      placement='conversation'
                    />
                  )}
                  {summary && !(agentTurnRunning && index === currentTurnUsageIndex) && (
                    <RequestSummary
                      summary={summary}
                      timestamp={typeof message.timestamp === 'number'
                        ? message.timestamp
                        : undefined}
                    />
                  )}
                </div>
              )
            }

            const parts = assistantTurnParts(message)
            const calls = parts.flatMap((part) => part.kind === 'tool' ? [part.call] : [])
            const renderableCalls = calls.filter((call) =>
              showToolCalls || completedPlansByCallId.has(call.id)
            )
            if (!isVisibleConversationMessage(message) && renderableCalls.length === 0) return null
            if (byline) awaitingAssistant = false
            return (
              <div
                className={`conversation-entry${
                  highlightedTarget === `live:${entry.key}` ? ' conversation-target' : ''
                }`}
                data-message-key={entry.key}
                key={entry.key}
              >
                {byline}
                {parts.map((part) => {
                  if (part.kind === 'message')
                    return isVisibleConversationMessage(part.message)
                      ? (
                        <MessageCard
                          key='message'
                          message={part.message}
                          streaming={entry.streaming}
                          onError={onError}
                          onFork={forkConversation}
                        />
                      )
                      : null
                  const execution = executionsByCallId.get(part.call.id)
                  const result = execution?.result
                  const completedPlan = completedPlansByCallId.get(part.call.id)
                  if (!showToolCalls && !completedPlan) return null
                  return (
                    <Fragment key={part.call.id}>
                      {showToolCalls && (
                        <ToolCallCard
                          animateLiveChanges
                          args={part.call.args}
                          hasResult={result !== undefined}
                          semiDetailed={semiDetailed}
                          id={part.call.id}
                          durationMs={toolDurations.get(part.call.id)}
                          interrupted={execution?.status === 'interrupted'}
                          name={part
                            .call
                            .name}
                          onError={onError}
                          partialResultContent={execution?.partialResult?.content}
                          repositoryRoot={repositoryRoot}
                          resultContent={result?.content}
                          workingDirectory={workingDirectory}
                          resultDetails={result?.details}
                          resultError={result?.isError}
                          streaming={execution?.status === 'generating'}
                          streamingArguments={execution?.rawArguments}
                          targeted={highlightedTarget === `tool:${part.call.id}`}
                        />
                      )}
                      {completedPlan && (
                        <PlanPanel
                          key={`plan:${part.call.id}`}
                          plan={completedPlan}
                          running={false}
                          sessionId={sessionId}
                          placement='conversation'
                        />
                      )}
                    </Fragment>
                  )
                })}
              </div>
            )
          })}
          {toolExecutions
            .filter((execution) =>
              !toolHistoryIndexes.has(execution.id) && !liveToolCallIds.has(execution.id)
              && (showToolCalls || completedPlansByCallId.has(execution.id))
            )
            .map((execution) => {
              const completedPlan = completedPlansByCallId.get(execution.id)
              return (
                <Fragment key={execution.id}>
                  {showToolCalls && (
                    <ToolCallCard
                      animateLiveChanges
                      args={execution.args}
                      hasResult={execution.result !== undefined}
                      semiDetailed={semiDetailed}
                      id={execution.id}
                      durationMs={toolDurations.get(execution.id)}
                      interrupted={execution.status === 'interrupted'}
                      name={execution.name}
                      onError={onError}
                      partialResultContent={execution.partialResult?.content}
                      repositoryRoot={repositoryRoot}
                      resultContent={execution.result?.content}
                      workingDirectory={workingDirectory}
                      resultDetails={execution.result?.details}
                      resultError={execution.result?.isError}
                      streaming={execution.status === 'generating'}
                      streamingArguments={execution.rawArguments}
                      targeted={highlightedTarget === `tool:${execution.id}`}
                    />
                  )}
                  {completedPlan && (
                    <PlanPanel
                      key={`plan:${execution.id}`}
                      plan={completedPlan}
                      running={false}
                      sessionId={sessionId}
                      placement='conversation'
                    />
                  )}
                </Fragment>
              )
            })}
          {pendingBash && (
            <ToolCallCard
              args={{ command: pendingBash }}
              hasResult={false}
              id='pending-bash'
              name='bash'
              onError={onError}
              semiDetailed={semiDetailed}
              workingDirectory={workingDirectory}
            />
          )}
          {visibleMessages.length === 0 && live.pending.length === 0 && !activity
            && (
              <div className='empty-conversation'>
                <span aria-hidden='true' className='brand-mark large'>π</span>
                <h2>Session ready</h2>
                <p>Send a message or use a command from your Pi installation.</p>
              </div>
            )}
          {activity && (
            <div className='conversation-activity'>
              <ActivityIndicator activity={activity} agentName={agentName} />
            </div>
          )}
        </div>
        <div className='scroll-to-bottom-anchor'>
          <button
            aria-label='Resume automatic scrolling'
            className={`scroll-to-bottom${showScrollToBottom ? ' visible' : ''}`}
            onClick={resumeAutoScroll}
            type='button'
          >
            <svg aria-hidden='true' viewBox='0 0 16 16' width='16' height='16'>
              <path
                d='m4 6 4 4 4-4'
                fill='none'
                stroke='currentColor'
                strokeLinecap='round'
                strokeLinejoin='round'
                strokeWidth='1.8'
              />
            </svg>
          </button>
        </div>
      </section>
      <UserMessageRail anchors={railAnchors} onSelect={navigateToAnchor} />
    </div>
  )
}

export { ActivityIndicator } from './ActivityIndicator.tsx'

function readingAnchorFromDom(
  conversation: HTMLDivElement,
  messages: readonly { role?: unknown; timestamp?: unknown }[],
): ReadingAnchor | undefined {
  const viewport = conversation.getBoundingClientRect()
  const elements = [...conversation.querySelectorAll<HTMLElement>('[data-message-index]')]
    .map((element) => {
      const rect = element.getBoundingClientRect()
      return { index: Number(element.dataset.messageIndex), top: rect.top, bottom: rect.bottom }
    })
  const visible = visibleHistoryAnchor(elements, viewport.top, viewport.bottom)
  if (!visible) return undefined
  return readingAnchorForMessage(messages, visible.index, visible.offset)
}

function navigationForTarget(target: SessionAnalysisTarget): ThreadNavigation {
  return target.kind === 'tool'
    ? {
      selector: `[data-tool-call-id="${CSS.escape(target.id)}"]`,
      block: 'center',
      highlight: `tool:${target.id}`,
    }
    : {
      selector: `[data-message-index="${target.index}"]`,
      block: 'end',
      highlight: `message:${target.index}`,
    }
}
