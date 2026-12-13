import { createLiveFlushScheduler, type LiveFlushTimer } from './live-flush-scheduler.ts'
import type { LiveMessage } from './message-reconciliation.ts'
import type { ToolExecution } from './tool-protocol.ts'

interface StreamFrame {
  liveMessages: LiveMessage[]
  toolExecutions: ToolExecution[]
}

/**
 * Pi events must see the latest delta synchronously, but React only needs the latest
 * complete frame. Only the conversation subscribes to text; analysis can read tools alone.
 */
export function createConversationStream(timer: LiveFlushTimer) {
  const scheduler = createLiveFlushScheduler(timer)
  const listeners = new Set<() => void>()
  let published: StreamFrame = { liveMessages: [], toolExecutions: [] }
  let pending = published
  let analysisTools = published.toolExecutions

  function flush() {
    scheduler.cancel()
    if (pending === published) return
    // The analysis panel ranks final output and structured arguments. Recomputing the
    // entire session for partial stdout or an unfinished JSON string adds no information.
    const tools = pending.toolExecutions
    if (
      tools !== published.toolExecutions && (tools.length !== analysisTools.length
        || tools.some(({ id, name, args, result }, index) => {
          const previous = analysisTools[index]
          return id !== previous.id || name !== previous.name || args !== previous.args
            || result !== previous.result
        }))
    ) analysisTools = tools
    published = pending
    for (const listener of listeners) listener()
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => published,
    getAnalysisTools: () => analysisTools,
    get messages() {
      return pending.liveMessages
    },
    setMessages(liveMessages: LiveMessage[]) {
      if (liveMessages !== pending.liveMessages) pending = { ...pending, liveMessages }
    },
    updateTools(update: (current: ToolExecution[]) => ToolExecution[]) {
      const toolExecutions = update(pending.toolExecutions)
      if (toolExecutions !== pending.toolExecutions) pending = { ...pending, toolExecutions }
    },
    schedule() {
      if (pending !== published) scheduler.schedule(flush)
    },
    flush,
    reset() {
      scheduler.cancel()
      pending = { liveMessages: [], toolExecutions: [] }
      flush()
    },
    cancel: scheduler.cancel,
  }
}

export type ConversationStream = ReturnType<typeof createConversationStream>
