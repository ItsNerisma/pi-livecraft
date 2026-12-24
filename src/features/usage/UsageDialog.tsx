import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import type { RecentSession } from '../../../shared/types.ts'
import { getSessionTranscript } from '../../api.ts'
import {
  maxUsageSessions,
  scanRecentSessionsUsage,
  selectUsageSessions,
  usagePeriods,
  type PeriodUsage,
  type SessionUsageSummary,
  type UsageCounters,
  type UsagePeriod,
  type UsageReport,
  type UsageScanProgress,
} from './usage.ts'
import {
  buildUsageComparison,
  formatUsageCostCell,
  formatUsageTokenCell,
  usagePeriodLabel,
} from './usage-format.ts'
import './usage.css'

interface UsageDialogProps {
  sessions: readonly RecentSession[]
  onClose: () => void
}

/**
 * Aggregates recent session usage only after an explicit request.
 *
 * The parent mounts this component only while the dialog is open. Closing
 * aborts in-flight reads and ignores any transcript response that arrives
 * later; messages and text are discarded as soon as each transcript is reduced
 * to usage counters.
 */
export function UsageDialog({ sessions, onClose }: UsageDialogProps) {
  const [period, setPeriod] = useState<UsagePeriod>('day')
  const [report, setReport] = useState<UsageReport>()
  const [progress, setProgress] = useState<UsageScanProgress>()
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string>()
  const [leftPath, setLeftPath] = useState('')
  const [rightPath, setRightPath] = useState('')
  const dialogRef = useRef<HTMLElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const scanRef = useRef<AbortController | null>(null)
  const runRef = useRef(0)

  const scope = useMemo(() => selectUsageSessions(sessions), [sessions])

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    dialogRef.current?.focus()
    return () => {
      runRef.current += 1
      scanRef.current?.abort()
      scanRef.current = null
      previousFocusRef.current?.focus()
    }
  }, [])

  async function analyze(): Promise<void> {
    const controller = new AbortController()
    scanRef.current?.abort()
    scanRef.current = controller
    const run = ++runRef.current
    setScanning(true)
    setError(undefined)
    setReport(undefined)
    setProgress({ total: scope.selected.length, processed: 0, failed: 0 })
    try {
      const next = await scanRecentSessionsUsage(
        sessions,
        (sessionPath) =>
          getSessionTranscript(sessionPath, { oneShot: true, signal: controller.signal }),
        {
          now: Date.now(),
          signal: controller.signal,
          onProgress: (update) => {
            if (run !== runRef.current || controller.signal.aborted) return
            setProgress(update)
          },
        },
      )
      if (run !== runRef.current || controller.signal.aborted || !next) return
      setReport(next)
      setLeftPath(next.sessions[0]?.sessionPath ?? '')
      setRightPath(next.sessions[1]?.sessionPath ?? '')
    } catch (cause) {
      if (run !== runRef.current || controller.signal.aborted) return
      setError(cause instanceof Error ? cause.message : 'Unable to analyze session usage.')
    } finally {
      if (run === runRef.current) {
        if (!controller.signal.aborted) {
          setScanning(false)
          setProgress(undefined)
        }
        if (scanRef.current === controller) scanRef.current = null
      }
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), select:not(:disabled), input:not(:disabled), a[href], '
        + 'summary, [tabindex]:not([tabindex="-1"])',
    )
    if (!focusable?.length) {
      event.preventDefault()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    const inside = active instanceof Node && dialogRef.current?.contains(active)
    if (!inside || active === dialogRef.current) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const periodUsage = report?.periods[period]

  return (
    <div
      className='modal-backdrop usage-dialog-backdrop'
      role='presentation'
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        aria-labelledby='usage-dialog-title'
        aria-modal='true'
        className='modal usage-dialog'
        onKeyDown={handleKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        ref={dialogRef}
        role='dialog'
        tabIndex={-1}
      >
        <header className='usage-dialog-heading'>
          <div className='usage-dialog-heading-copy'>
            <span>Recent sessions only</span>
            <h2 id='usage-dialog-title'>Session usage</h2>
          </div>
          <button
            aria-label='Close session usage'
            className='usage-dialog-close'
            onClick={onClose}
            type='button'
          >
            <svg aria-hidden='true' fill='none' height='14' viewBox='0 0 16 16' width='14'>
              <path
                d='M4 4l8 8M12 4l-8 8'
                stroke='currentColor'
                strokeLinecap='round'
                strokeWidth='1.5'
              />
            </svg>
          </button>
        </header>

        <div className='usage-dialog-body'>
          {!report && !scanning && (
            <section className='usage-intro'>
              <p>
                Compare costs, tokens and tool calls across your {scope.selected.length}{' '}
                most recent sessions. Only the active branch of each session is read.
              </p>
              {scope.unique === 0
                ? <p className='usage-note'>No recent sessions are available to analyze.</p>
                : (
                  <button
                    className='primary usage-scan-button'
                    onClick={() => void analyze()}
                    type='button'
                  >
                    Analyze recent sessions
                  </button>
                )}
            </section>
          )}

          {scanning && (
            progress
              ? (
                <div aria-live='polite' className='usage-progress' role='status'>
                  <div className='usage-progress-row'>
                    <span>Reading session transcripts…</span>
                    <span>
                      {progress.processed} / {progress.total}
                      {progress.failed > 0 ? ` · ${progress.failed} unavailable` : ''}
                    </span>
                  </div>
                  <progress
                    aria-label='Session usage analysis progress'
                    max={Math.max(progress.total, 1)}
                    value={progress.processed}
                  />
                </div>
              )
              : <p className='usage-note' role='status'>Preparing session usage…</p>
          )}

          {error && <p className='usage-error' role='alert'>{error}</p>}

          {report && periodUsage && !scanning && (
            <>
              <div className='usage-toolbar'>
                <div aria-label='Usage period' className='usage-periods' role='group'>
                  {usagePeriods.map((candidate) => (
                    <button
                      aria-pressed={period === candidate}
                      key={candidate}
                      onClick={() => setPeriod(candidate)}
                      type='button'
                    >
                      {usagePeriodLabel(candidate)}
                    </button>
                  ))}
                </div>
                <button
                  className='usage-button'
                  onClick={() => void analyze()}
                  type='button'
                >
                  Scan again
                </button>
              </div>

              <div className='usage-report-meta'>
                <span>
                  {report.quality.readSessions} of {report.quality.selectedSessions} sessions read
                  {report.quality.failedSessions > 0
                    ? ` · ${report.quality.failedSessions} unavailable`
                    : ''}
                </span>
                <span>{periodUsage.totals.responses} responses in this period</span>
              </div>

              <UsageTable period={period} periodUsage={periodUsage} />

              <ComparisonSection
                leftPath={leftPath}
                onLeftChange={setLeftPath}
                onRightChange={setRightPath}
                period={period}
                report={report}
                rightPath={rightPath}
              />

              <UsageLimits periodUsage={periodUsage} report={report} />
            </>
          )}
        </div>

        <div className='modal-actions usage-dialog-actions'>
          <button onClick={onClose} type='button'>Close</button>
        </div>
      </section>
    </div>
  )
}

function UsageTable({ period, periodUsage }: { period: UsagePeriod; periodUsage: PeriodUsage }) {
  if (periodUsage.projects.length === 0) {
    return <p className='usage-empty'>No assistant responses in this period.</p>
  }
  return (
    <div className='usage-table-scroll'>
      <table
        aria-label={`Usage by project and model — ${usagePeriodLabel(period)}`}
        className='usage-table'
      >
        <thead>
          <tr>
            <th scope='col'>Project / model</th>
            <th scope='col'>Responses</th>
            <th scope='col'>Cost</th>
            <th scope='col'>Cache miss</th>
            <th scope='col'>Cache read</th>
            <th scope='col'>Cache write</th>
            <th scope='col'>Output</th>
            <th scope='col'>Tools</th>
          </tr>
        </thead>
        <tbody>
          {periodUsage.projects.map((project) => (
            <Fragment key={project.cwd}>
              <tr className='usage-project-row'>
                <th scope='row' title={project.cwd}>{projectDisplayName(project.cwd)}</th>
                <UsageCells counters={project} />
              </tr>
              {project.models.map((model) => (
                <tr
                  className='usage-model-row'
                  key={`${project.cwd}\u0000${model.provider}\u0000${model.model}`}
                >
                  <th scope='row' title={model.label}>{model.label}</th>
                  <UsageCells counters={model} />
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
        <tfoot>
          <tr className='usage-total-row'>
            <th scope='row'>Total</th>
            <UsageCells counters={periodUsage.totals} />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

function UsageCells({ counters }: { counters: UsageCounters }) {
  return (
    <>
      <td className='usage-number'>{counters.responses}</td>
      <td className='usage-number'>{formatUsageCostCell(counters)}</td>
      <td className='usage-number'>{formatUsageTokenCell(counters, 'cacheMiss')}</td>
      <td className='usage-number'>{formatUsageTokenCell(counters, 'cacheRead')}</td>
      <td className='usage-number'>{formatUsageTokenCell(counters, 'cacheWrite')}</td>
      <td className='usage-number'>{formatUsageTokenCell(counters, 'output')}</td>
      <td className='usage-number'>{counters.tools}</td>
    </>
  )
}

function ComparisonSection({
  leftPath,
  onLeftChange,
  onRightChange,
  period,
  report,
  rightPath,
}: {
  leftPath: string
  onLeftChange: (sessionPath: string) => void
  onRightChange: (sessionPath: string) => void
  period: UsagePeriod
  report: UsageReport
  rightPath: string
}) {
  if (report.sessions.length < 2) {
    return (
      <section aria-labelledby='usage-comparison-title' className='usage-comparison'>
        <h3 id='usage-comparison-title'>Compare sessions</h3>
        <p className='usage-note'>
          At least two readable sessions are needed to compare cost, observed duration, and tool
          calls.
        </p>
      </section>
    )
  }
  const comparison = buildUsageComparison(report, period, leftPath, rightPath)
  const left = comparison.left
  const right = comparison.right
  const sameSession = left && right && left.sessionPath === right.sessionPath
  const sharedLineage = sessionsShareLineage(report, left, right)
  return (
    <section aria-labelledby='usage-comparison-title' className='usage-comparison'>
      <h3 id='usage-comparison-title'>Compare sessions</h3>
      <p className='usage-note'>
        Each session includes messages inherited from its parent.
      </p>
      <div className='usage-comparison-selects'>
        <label>
          <span>Session A</span>
          <select onChange={(event) => onLeftChange(event.target.value)} value={leftPath}>
            <option value=''>Select a session</option>
            {report.sessions.map((session) => (
              <option
                key={session.sessionPath}
                value={session.sessionPath}
              >
                {sessionOptionLabel(session, report)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Session B</span>
          <select onChange={(event) => onRightChange(event.target.value)} value={rightPath}>
            <option value=''>Select a session</option>
            {report.sessions.map((session) => (
              <option
                key={session.sessionPath}
                value={session.sessionPath}
              >
                {sessionOptionLabel(session, report)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className='usage-table-scroll'>
        <table aria-label='Selected session comparison' className='usage-comparison-table'>
          <thead>
            <tr>
              <th scope='col'>Metric</th>
              <th scope='col' title={left ? `${left.name} · ${left.cwd}` : undefined}>
                {left ? left.name || 'Untitled session' : 'Session A'}
              </th>
              <th scope='col' title={right ? `${right.name} · ${right.cwd}` : undefined}>
                {right ? right.name || 'Untitled session' : 'Session B'}
              </th>
            </tr>
          </thead>
          <tbody>
            {comparison.rows.map((row) => (
              <tr key={row.label}>
                <th scope='row'>{row.label}</th>
                <td className='usage-number'>{row.left}</td>
                <td className='usage-number'>{row.right}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sameSession && (
        <p className='usage-note'>Select two different sessions or branches to compare them.</p>
      )}
      {sharedLineage && (
        <p className='usage-note'>
          One selected session descends from the other. Shared inherited responses appear in both
          session figures; aggregate totals skip them when identity is provable.
        </p>
      )}
    </section>
  )
}

function UsageLimits({
  periodUsage,
  report,
}: {
  periodUsage: PeriodUsage
  report: UsageReport
}) {
  const missingUsage = periodUsage.totals.responses - periodUsage.totals.usageResponses
  const missingDuration = periodUsage.totals.responses - periodUsage.totals.measuredDurations
  const failures = report.failures
  return (
    <section aria-labelledby='usage-limits-title' className='usage-limits'>
      <h3 id='usage-limits-title'>Data limits</h3>
      <ul>
        <li>
          Only the active branch of each recent session is included.
        </li>
        <li>
          Costs and tokens come from Pi usage records, not estimates.
        </li>
        <li>
          Totals count shared responses once when their response or tool call IDs match.
        </li>
        {report.quality.truncated && (
          <li>
            Only the {maxUsageSessions} most recent unique sessions were scanned out of{' '}
            {report.quality.uniqueSessions} supplied.
          </li>
        )}
        {missingUsage > 0 && (
          <li>
            {missingUsage} {pluralize(missingUsage, 'response', 'responses')}{' '}
            in this period had no usage data; cost and token totals exclude them.
          </li>
        )}
        {missingDuration > 0 && (
          <li>
            {missingDuration} {pluralize(missingDuration, 'response', 'responses')}{' '}
            in this period had no measured duration; observed duration is partial.
          </li>
        )}
        {periodUsage.undatedResponses > 0 && (
          <li>
            {periodUsage.undatedResponses}{' '}
            {pluralize(periodUsage.undatedResponses, 'response', 'responses')}{' '}
            had no timestamp and are excluded from this window (they remain in All).
          </li>
        )}
        {periodUsage.duplicatesSkipped > 0 && (
          <li>
            {periodUsage.duplicatesSkipped} inherited{' '}
            {pluralize(periodUsage.duplicatesSkipped, 'copy', 'copies')}{' '}
            {periodUsage.duplicatesSkipped === 1 ? 'was' : 'were'}{' '}
            skipped in aggregate totals for this period.
          </li>
        )}
        {report.quality.unidentifiableResponses > 0 && (
          <li>
            {report.quality.unidentifiableResponses}{' '}
            {pluralize(report.quality.unidentifiableResponses, 'response', 'responses')}{' '}
            lacked a response ID and tool-call IDs, so inherited copies of them cannot be
            identified.
          </li>
        )}
        {report.quality.failedSessions > 0 && (
          <li>
            {report.quality.failedSessions}{' '}
            {pluralize(report.quality.failedSessions, 'session', 'sessions')}{' '}
            could not be read; totals are partial.
          </li>
        )}
      </ul>
      {failures.length > 0 && (
        <details className='usage-failures'>
          <summary>
            {failures.length} unavailable {pluralize(failures.length, 'session', 'sessions')}
          </summary>
          <ul>
            {failures.map((failure) => (
              <li key={failure.sessionPath}>
                <strong>{failure.name || 'Untitled session'}</strong> — {failure.message}{' '}
                <span className='usage-failure-path'>{failure.sessionPath}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function sessionsShareLineage(
  report: UsageReport,
  left: SessionUsageSummary | undefined,
  right: SessionUsageSummary | undefined,
): boolean {
  if (!left || !right || left.sessionPath === right.sessionPath) return false
  const byPath = new Map(report.sessions.map((session) => [session.sessionPath, session] as const))
  return isDescendantOf(left.sessionPath, right, byPath)
    || isDescendantOf(right.sessionPath, left, byPath)
}

function isDescendantOf(
  ancestorPath: string,
  session: SessionUsageSummary | undefined,
  byPath: ReadonlyMap<string, SessionUsageSummary>,
): boolean {
  const visited = new Set<string>()
  let current = session
  while (current && !visited.has(current.sessionPath)) {
    visited.add(current.sessionPath)
    if (current.parentSessionPath === ancestorPath) return true
    current = current.parentSessionPath ? byPath.get(current.parentSessionPath) : undefined
  }
  return false
}

function sessionOptionLabel(session: SessionUsageSummary, report: UsageReport): string {
  const name = session.name || 'Untitled session'
  const project = projectDisplayName(session.cwd)
  const parent = session.parentSessionPath
    ? report.sessions.find((candidate) => candidate.sessionPath === session.parentSessionPath)
    : undefined
  const lineage = parent
    ? ` · child of ${parent.name || 'Untitled session'}`
    : session.parentSessionPath
    ? ' · child session'
    : ''
  return `${name} · ${project}${lineage}`
}

function projectDisplayName(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, '')
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return trimmed.slice(index + 1) || trimmed || 'Unknown project'
}

function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural
}
