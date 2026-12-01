export const liveMessageFlushIntervalMs = 100

export interface LiveFlushTimer {
  setTimeout(callback: () => void, delayMs: number): number
  clearTimeout(handle: number): void
}

export interface LiveFlushScheduler {
  schedule(flush: () => void): void
  cancel(): void
}

/** Coalesces streamed message updates into at most one trailing flush per interval. */
export function createLiveFlushScheduler(
  timer: LiveFlushTimer,
  intervalMs = liveMessageFlushIntervalMs,
): LiveFlushScheduler {
  let pendingTimer: number | undefined

  return {
    schedule(flush) {
      if (pendingTimer !== undefined) return
      pendingTimer = timer.setTimeout(() => {
        pendingTimer = undefined
        flush()
      }, intervalMs)
    },
    cancel() {
      if (pendingTimer === undefined) return
      timer.clearTimeout(pendingTimer)
      pendingTimer = undefined
    },
  }
}
