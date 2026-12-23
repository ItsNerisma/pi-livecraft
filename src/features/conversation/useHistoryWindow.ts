import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JsonObject } from '../../../shared/types.ts'
import { getHistoryPage } from '../../api.ts'
import { toolContentText } from './tool-protocol.ts'

interface LoadedHistory {
  root: JsonObject
  start: number
  slots: Map<number, JsonObject>
}

/** Incremental appends reuse the first message object. A reset replaces it, invalidating every
 * loaded page immediately, even when a fork reuses most of the same indexes and call IDs. */
export function useHistoryWindow(
  sessionId: string,
  messages: JsonObject[],
  historyStart: number,
  revision: string | undefined,
  onError: (cause: unknown) => void,
) {
  const root = messages[0]
  const [loaded, setLoaded] = useState<LoadedHistory>()
  const current = loaded?.root === root ? loaded : undefined
  const start = current?.start ?? historyStart
  const combined = useMemo(() => {
    if (!current) return messages
    const result = messages.slice()
    for (const [index, message] of current.slots) result[index] = message
    return result
  }, [current, messages])
  const pending = useRef<AbortController | undefined>(undefined)
  const outputs = useRef<AbortController | undefined>(undefined)
  const cancel = useCallback(() => {
    pending.current?.abort()
    pending.current = undefined
  }, [])
  useLayoutEffect(() => {
    const controller = new AbortController()
    outputs.current = controller
    setLoaded(undefined)
    return () => {
      cancel()
      controller.abort()
    }
  }, [cancel, root, sessionId])

  const load = useCallback(
    async (from: number, end: number, full: boolean, signal: AbortSignal) => {
      if (!revision) throw new Error('Missing history revision.')
      const page = await getHistoryPage(sessionId, revision, from, end, full, signal)
      signal.throwIfAborted()
      setLoaded(previous => {
        const slots = new Map(previous?.slots)
        page.messages.forEach((message, offset) => slots.set(from + offset, message))
        return { root, slots, start: full ? previous?.start ?? historyStart : from }
      })
      return page.messages[0]
    },
    [historyStart, revision, root, sessionId],
  )

  const reveal = useCallback((from: number, ready: () => void, jump = false) => {
    if (!jump && pending.current) return
    cancel()
    if (from >= start) return ready()
    const controller = new AbortController()
    pending.current = controller
    void load(from, start, false, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) ready()
      })
      .catch(cause => {
        if (!controller.signal.aborted) onError(cause)
      })
      .finally(() => {
        if (pending.current === controller) pending.current = undefined
      })
  }, [cancel, load, onError, start])

  const loadOutput = useCallback(async (id: string) => {
    const index = combined.findLastIndex(message =>
      message.role === 'toolResult' && message.toolCallId === id
    )
    if (index < 0 || !outputs.current) throw new Error('Tool result unavailable.')
    const message = await load(index, index + 1, true, outputs.current.signal)
    return toolContentText(message.content)
  }, [combined, load])
  return { messages: combined, start, reveal, cancel, loadOutput }
}
