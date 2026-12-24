import { useEffect, useState } from 'react'
import { startupReport } from './startup-timing.ts'

/** Read the browser's existing timeline without issuing diagnostic requests. */
export function StartupDiagnostic({ conversationReady }: { conversationReady: boolean }) {
  const [mountedAt, setMountedAt] = useState<number>()
  const [conversationAt, setConversationAt] = useState<number>()
  const [dismissed, setDismissed] = useState(false)
  const [report, setReport] = useState('')

  useEffect(() => {
    setMountedAt(performance.now())
  }, [])
  useEffect(() => {
    if (conversationReady && conversationAt === undefined) setConversationAt(performance.now())
  }, [conversationReady, conversationAt])

  useEffect(() => {
    if (dismissed || mountedAt === undefined) return
    const update = () => {
      const [navigation] = performance.getEntriesByType(
        'navigation',
      ) as PerformanceNavigationTiming[]
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
      const paint = performance.getEntriesByName('first-contentful-paint')[0]?.startTime
      setReport(startupReport(navigation, resources, paint, mountedAt, conversationAt))
    }
    update()
    // A diagnostic tab can stay open long after startup. Stop listening once the initial
    // requests have settled, even if the user hasn't dismissed the report.
    const observer = new PerformanceObserver(update)
    observer.observe({ entryTypes: ['resource', 'paint'] })
    const timer = window.setTimeout(() => observer.disconnect(), 120_000)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [conversationAt, dismissed, mountedAt])

  if (dismissed || !report) return null
  return <DiagnosticNotice report={report} onClose={() => setDismissed(true)} />
}

export function DiagnosticNotice({ report, onClose }: { report: string; onClose: () => void }) {
  const [copyStatus, setCopyStatus] = useState('Copier')
  async function copy() {
    try {
      await navigator.clipboard.writeText(report)
      setCopyStatus('Copié')
    } catch {
      setCopyStatus('Copie impossible')
    }
  }
  useEffect(() => setCopyStatus('Copier'), [report])

  return (
    <aside className='toast startup-diagnostic' aria-label={report.split('\n')[0]}>
      <div className='toast-message'>{report}</div>
      <button className='toast-action' type='button' onClick={copy}>{copyStatus}</button>
      <button
        className='toast-dismiss'
        type='button'
        aria-label='Fermer le diagnostic'
        onClick={onClose}
      >
        ×
      </button>
    </aside>
  )
}
