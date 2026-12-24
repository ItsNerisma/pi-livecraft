import { useEffect, useMemo, useState } from 'react'
import { formatDuration, formatTurnCost } from '../conversation/message-usage.ts'
import type { SessionAnalysisTarget } from './session-analysis.ts'
import {
  commandStatusLabel,
  compareRequestReviews,
  partialReviewSummary,
  requestOptionLabel,
  type ReviewedCommand,
  type ReviewedRequest,
  type ReviewComparison,
  type SessionReview,
  type ValueComparison,
} from './session-review.ts'

const formatCount = (value: number) => String(value)

/** Shows read-only per-request activity checkpoints and a two-request comparison. */
export function SessionReviewView(
  { onNavigate, review, sessionId }: {
    onNavigate: (target: SessionAnalysisTarget) => void
    review: SessionReview
    sessionId: string
  },
) {
  const [baselineValue, setBaselineValue] = useState('')
  const [comparedValue, setComparedValue] = useState('')
  useEffect(() => {
    setBaselineValue('')
    setComparedValue('')
  }, [sessionId])
  const baseline = useMemo(
    () => review.requests.find((request) => String(request.requestMessageIndex) === baselineValue),
    [baselineValue, review.requests],
  )
  const compared = useMemo(
    () => review.requests.find((request) => String(request.requestMessageIndex) === comparedValue),
    [comparedValue, review.requests],
  )
  const comparison = useMemo(
    () =>
      baseline && compared && baseline !== compared
        ? compareRequestReviews(baseline, compared)
        : undefined,
    [baseline, compared],
  )
  const partial = partialReviewSummary(review)
  const compareHint = baseline && compared
    ? 'Choose two different requests to compare.'
    : 'Choose two requests to compare observed checkpoints.'

  return (
    <div className='analysis-review'>
      <p className='analysis-review-intro'>
        <strong>Read-only activity recap.</strong> Recorded actions, not the current file state.
      </p>
      {partial && (
        <p className='analysis-note review-partial'>
          <strong>Partial history.</strong> {partial}
        </p>
      )}
      {review.requests.length >= 2 && (
        <section aria-labelledby='review-compare-title' className='analysis-review-compare'>
          <header>
            <h2 id='review-compare-title'>Compare requests</h2>
          </header>
          <div className='review-compare-fields'>
            {([
              ['Baseline request', baseline, setBaselineValue],
              ['Request to compare', compared, setComparedValue],
            ] as const)
              .map(([label, selected, change]) => (
                <label className='review-compare-field' key={label}>
                  <span>{label}</span>
                  <select
                    onChange={event =>
                      change(
                        event
                          .target
                          .value,
                      )}
                    value={selected
                      ?.requestMessageIndex ?? ''}
                  >
                    <option value=''>Choose a request…</option>
                    {review
                      .requests
                      .map(request => (
                        <option
                          key={request.requestMessageIndex}
                          value={request
                            .requestMessageIndex}
                        >
                          {requestOptionLabel(request)}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
          </div>
          {comparison && baseline && compared
            ? <ReviewComparisonView a={baseline} b={compared} comparison={comparison} />
            : <p className='analysis-review-hint'>{compareHint}</p>}
        </section>
      )}
      <section aria-labelledby='review-requests-title' className='analysis-review-requests'>
        <header className='review-section-header'>
          <h2 id='review-requests-title'>Requests</h2>
          <span>chronological</span>
        </header>
        {review.requests.length > 0
          ? (
            <ol className='review-request-list'>
              {review.requests.map((request, index) => (
                <ReviewedRequestCard
                  index={index}
                  key={request.requestMessageIndex}
                  onNavigate={onNavigate}
                  request={request}
                />
              ))}
            </ol>
          )
          : <p className='analysis-empty'>Requests will appear after the first user prompt.</p>}
      </section>
    </div>
  )
}

/** Renders one request's observed files, shell entries, and explicit failures. */
function ReviewedRequestCard(
  { index, onNavigate, request }: {
    index: number
    onNavigate: (target: SessionAnalysisTarget) => void
    request: ReviewedRequest
  },
) {
  const titleId = `review-request-${index}-title`
  const hasActivity = request.filesRead.length > 0 || request.filesModified.length > 0
    || request.commands.length > 0 || request.failures.length > 0

  return (
    <li>
      <article aria-labelledby={titleId} className='review-request'>
        <header className='review-request-header'>
          <h3 className='review-request-heading'>
            <button
              className='review-request-title'
              disabled={request.requestMessageIndex < 0}
              onClick={() => onNavigate({ kind: 'message', index: request.requestMessageIndex })}
              type='button'
            >
              <span className='review-request-number'>#{request.number}</span>
              <span className='review-request-name' id={titleId}>{request.title}</span>
            </button>
          </h3>
          <div className='review-request-meta'>
            {request.costAvailable && <span>{formatTurnCost(request.cost)}</span>}
            {request.durationMs !== undefined && <span>{formatDuration(request.durationMs)}</span>}
            <span>
              {request.modelCallCount} model call{request.modelCallCount === 1 ? '' : 's'}
            </span>
            <span>{request.toolCallCount} tool{request.toolCallCount === 1 ? '' : 's'}</span>
            {request.failedToolCalls > 0 && (
              <span className='review-meta-danger'>
                {request.failedToolCalls} failure{request.failedToolCalls === 1 ? '' : 's'}
              </span>
            )}
            {!request.complete && <span className='review-badge'>In progress</span>}
            {request.partial && <span className='review-badge warning'>Partial data</span>}
          </div>
        </header>
        {hasActivity
          ? (
            <div className='review-request-activity'>
              {request.filesRead.length > 0 && (
                <section className='review-group'>
                  <h4>Files read</h4>
                  <ul className='review-list'>
                    {request.filesRead.map((file) => (
                      <li key={file.path}>
                        <button
                          className='review-item'
                          onClick={() => onNavigate(file.target)}
                          type='button'
                        >
                          <code>{file.path}</code>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {request.filesModified.length > 0 && (
                <section className='review-group'>
                  <h4>Modified files</h4>
                  <ul className='review-list'>
                    {request.filesModified.map((file) => (
                      <li key={file.path}>
                        <button
                          className='review-item'
                          onClick={() => onNavigate(file.target)}
                          type='button'
                        >
                          <code>{file.path}</code>
                          {file.exactDiff && (
                            <span className='review-badge exact-diff'>exact diff</span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {request.commands.length > 0 && (
                <section className='review-group'>
                  <h4>Bash commands</h4>
                  <ul className='review-list'>
                    {request.commands.map((command, commandIndex) => (
                      <li key={commandKey(command, commandIndex)}>
                        <button
                          className='review-item review-command'
                          onClick={() =>
                            onNavigate(command.target)}
                          type='button'
                        >
                          {command.command
                            ? <code>{command.command}</code>
                            : <span className='review-missing'>Command not recorded</span>}
                          <span className={`review-badge ${commandBadgeClass(command)}`}>
                            {commandStatusLabel(command)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {request.failures.length > 0 && (
                <section className='review-group'>
                  <h4>Failed actions</h4>
                  <ul className='review-list'>
                    {request.failures.map((failure, failureIndex) => (
                      <li key={`${failure.target.id}:${failure.name}:${failureIndex}`}>
                        <button
                          className='review-item'
                          onClick={() =>
                            onNavigate(failure.target)}
                          type='button'
                        >
                          <span className='review-failure'>
                            <code>{failure.name}</code>
                            {failure.label && <span>{failure.label}</span>}
                          </span>
                          <span className='review-badge danger'>Failed</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )
          : (
            <p className='analysis-empty review-request-empty'>
              No recorded file, command, or failure activity for this request.
            </p>
          )}
      </article>
    </li>
  )
}

/** Summarizes observed differences without attributing cost to tools or inventing missing values. */
function ReviewComparisonView(
  { a, b, comparison }: { a: ReviewedRequest; b: ReviewedRequest; comparison: ReviewComparison },
) {
  const costVisible = comparison.cost.a !== undefined || comparison.cost.b !== undefined
  const durationVisible = comparison.durationMs.a !== undefined
    || comparison.durationMs.b !== undefined
  return (
    <div className='review-comparison'>
      <div className='review-compare-legend'>
        <span>
          <b>A</b>
          <span>#{a.number} {a.title}</span>
        </span>
        <span>
          <b>B</b>
          <span>#{b.number} {b.title}</span>
        </span>
      </div>
      <dl className='review-compare-list'>
        {costVisible && (
          <CompareRow
            format={formatTurnCost}
            label='Cost'
            values={comparison.cost}
          />
        )}
        {durationVisible && (
          <CompareRow
            format={formatDuration}
            label='Duration'
            values={comparison.durationMs}
          />
        )}
        <CompareRow format={formatCount} label='Files read' values={comparison.filesRead} />
        <CompareRow format={formatCount} label='Modified files' values={comparison.filesModified} />
        <CompareRow format={formatCount} label='Bash commands' values={comparison.commands} />
        <CompareRow format={formatCount} label='Tool calls' values={comparison.toolCalls} />
        <CompareRow format={formatCount} label='Failures' values={comparison.failures} />
      </dl>
      <section className='review-added-files'>
        <h3>Added to B's scope</h3>
        {comparison.addedFiles.length > 0
          ? (
            <ul>
              {comparison.addedFiles.map((path) => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          )
          : <p className='analysis-review-hint'>No path added to B's read or modified scope.</p>}
      </section>
      {comparison.partial && (
        <p className='analysis-review-hint'>
          One request has partial history; counts and added paths may be incomplete.
        </p>
      )}
    </div>
  )
}

function CompareRow(
  { format, label, values }: {
    format: (value: number) => string
    label: string
    values: ValueComparison
  },
) {
  const aText = values.a === undefined ? '—' : format(values.a)
  const bText = values.b === undefined ? '—' : format(values.b)
  const deltaText = values.delta === undefined
    ? undefined
    : values.delta === 0
    ? 'no change'
    : `${values.delta > 0 ? '+' : '−'}${format(Math.abs(values.delta))}`
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <span>{aText}</span>
        <span aria-hidden='true'>→</span>
        <span className='review-visually-hidden'>to</span>
        <span>{bText}</span>
        {deltaText && (
          <>
            {' '}
            <small>
              <span className='review-visually-hidden'>change:</span>
              {deltaText}
            </small>
          </>
        )}
      </dd>
    </div>
  )
}

function commandKey(command: ReviewedCommand, index: number): string {
  return command.target.kind === 'tool'
    ? `tool:${command.target.id}:${index}`
    : `message:${command.target.index}:${index}`
}

function commandBadgeClass(command: ReviewedCommand): string {
  if (command.cancelled || command.outcome === 'failed') return 'danger'
  if (command.outcome === 'completed') return 'success'
  return ''
}
