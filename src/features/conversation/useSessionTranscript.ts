import { useEffect, useState } from 'react'
import type { VersionedSessionTranscript } from '../../../shared/session-transcript.ts'
import { getSessionTranscript } from '../../api.ts'

const activeRefreshIntervalMs = 500
const idleRefreshIntervalMs = 3000
/** How long the banner keeps reporting activity after the file last grew. */
const activityWindowMs = 5000

export interface SessionTranscriptState {
  transcript: VersionedSessionTranscript | null
  error: Error | null
  /** True while the file recently grew, so the reader can see the run progressing. */
  active: boolean
}

/**
 * Follows a session file while it is being written.
 *
 * Polling, not the manager event stream: a delegated session is written by the
 * process that started the delegation, so no manager event announces it. Each
 * read echoes the last revision so the backend can skip unchanged files or
 * send only the appended messages. A file that just grew is polled quickly; an
 * unchanged one backs off, and a hidden tab stops asking until it is visible
 * again. Switching sessions or unmounting aborts the read in flight.
 */
export function useSessionTranscript(sessionPath: string): SessionTranscriptState {
  const [transcript, setTranscript] = useState<VersionedSessionTranscript | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [activity, setActivity] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    let current: VersionedSessionTranscript | null = null
    let controller: AbortController | undefined
    setTranscript(null)
    setError(null)
    setActivity(null)

    function schedule(delay: number): void {
      if (cancelled || document.hidden) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void poll(), delay)
    }

    async function poll(): Promise<void> {
      if (cancelled || controller || document.hidden) return
      const nextController = new AbortController()
      controller = nextController
      let grew = false
      try {
        const next = await getSessionTranscript(sessionPath, {
          previous: current ?? undefined,
          signal: nextController.signal,
        })
        if (cancelled) return
        // An unchanged backend response repeats the revision; an older backend keeps
        // returning a new object, so its unchanged file is recognized by updatedAt.
        if (
          current === null || next.revision !== current.revision
          || next.updatedAt !== current.updatedAt
        ) {
          const updatedAtChanged = current === null || next.updatedAt !== current.updatedAt
          if (current !== null && updatedAtChanged) setActivity(Date.now())
          grew = updatedAtChanged
          current = next
          setTranscript(next)
        }
        setError(null)
      } catch (cause) {
        if (cancelled || nextController.signal.aborted) return
        setError(cause instanceof Error ? cause : new Error(String(cause)))
      } finally {
        if (controller === nextController) controller = undefined
      }
      schedule(grew ? activeRefreshIntervalMs : idleRefreshIntervalMs)
    }

    // A hidden tab pauses the watch and resumes it as soon as it is shown again.
    const handleVisibility = (): void => {
      if (document.hidden) {
        window.clearTimeout(timer)
        return
      }
      schedule(0)
    }

    document.addEventListener('visibilitychange', handleVisibility)
    void poll()
    return () => {
      cancelled = true
      controller?.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [sessionPath])

  // The activity window decays on its own when the file stops growing.
  useEffect(() => {
    if (activity === null) return
    const timeout = window.setTimeout(() => setActivity(null), activityWindowMs)
    return () => window.clearTimeout(timeout)
  }, [activity])

  return { transcript, error, active: activity !== null }
}
