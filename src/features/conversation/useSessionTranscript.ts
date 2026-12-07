import { useEffect, useState } from 'react'
import type { SessionTranscript } from '../../../shared/types.ts'
import { getSessionTranscript } from '../../api.ts'

const refreshIntervalMs = 1000
/** How long the banner keeps reporting activity after the file last grew. */
const activityWindowMs = 5000

export interface SessionTranscriptState {
  transcript: SessionTranscript | null
  error: Error | null
  /** True while the file recently grew, so the reader can see the run progressing. */
  active: boolean
}

/**
 * Follows a session file while it is being written.
 *
 * Polling, not the manager event stream: a delegated session is written by the
 * process that started the delegation, so no manager event announces it.
 */
export function useSessionTranscript(sessionPath: string): SessionTranscriptState {
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [activity, setActivity] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    let updatedAt: number | undefined
    setTranscript(null)
    setError(null)
    setActivity(null)

    async function poll(): Promise<void> {
      try {
        const next = await getSessionTranscript(sessionPath)
        if (cancelled) return
        if (next.updatedAt !== updatedAt) {
          if (updatedAt !== undefined) setActivity(Date.now())
          updatedAt = next.updatedAt
          setTranscript(next)
        }
        setError(null)
      } catch (cause) {
        if (cancelled) return
        setError(cause instanceof Error ? cause : new Error(String(cause)))
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), refreshIntervalMs)
    }

    void poll()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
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
