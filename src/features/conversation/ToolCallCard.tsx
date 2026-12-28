import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { resolveFileIcon } from '../../../shared/file-icon.ts'
import { isObject } from '../../../shared/is-object.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { CopyButton } from './CopyButton.tsx'
import { formatDuration } from './message-usage.ts'
import { OpenFileButton } from './OpenFileButton.tsx'
import {
  formatToolCallTooltip,
  formatToolData,
  lineLabel,
  parseEditDiff,
  provisionalToolName,
  toolCallPresentation,
  toolDataLength,
  toolEditChanges,
  toolFilePath,
  toolLineCount,
  toolMarkdownPreview,
  toolOutputDisplay,
  toolTextPreview,
  toolWriteContent,
} from './tool-presentation.ts'
import { ToolCallContent, ToolCallImage, ToolCallPreview } from './ToolCallOutput.tsx'
import { toolContentText } from './tool-protocol.ts'

/** Reports whether an element is in the viewport plus a vertical rendering margin. */
function useInView(ref: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [inView, setInView] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setInView(entry.isIntersecting)
      },
      { rootMargin: '800px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [enabled, ref])
  return inView
}

interface ToolCallCardProps {
  animateLiveChanges?: boolean
  args: unknown
  hasResult: boolean
  id: string
  durationMs?: number
  interrupted?: boolean
  name: string
  onError: (cause: unknown) => void
  repositoryRoot?: string | null
  partialResultContent?: unknown
  resultContent?: unknown
  deferredOutputLength?: number
  loadOutput?: (id: string) => Promise<string>
  resultDetails?: unknown
  resultError?: boolean
  semiDetailed?: boolean
  streaming?: boolean
  streamingArguments?: string
  targeted?: boolean
  workingDirectory: string
}

/** Displays the official card whose full result replaces the preview when expanded. */
export const ToolCallCard = memo(function ToolCallCard({
  animateLiveChanges = false,
  args,
  hasResult,
  id,
  durationMs,
  interrupted = false,
  name,
  onError,
  partialResultContent,
  repositoryRoot,
  resultContent,
  deferredOutputLength,
  loadOutput,
  resultDetails,
  resultError,
  semiDetailed = false,
  streaming = false,
  streamingArguments,
  targeted = false,
  workingDirectory,
}: ToolCallCardProps) {
  const toolName = name || provisionalToolName(args, streamingArguments) || ''
  const pending = !hasResult
  const active = pending && !interrupted
  const filePath = toolName === 'read' || toolName === 'write' || toolName === 'edit'
    ? toolFilePath(args)
    : null
  const [detailedExpanded, setDetailedExpanded] = useState(true)
  const [semiExpanded, setSemiExpanded] = useState(false)
  const expanded = semiDetailed ? semiExpanded : detailedExpanded
  const [loadingOutput, setLoadingOutput] = useState(false)
  const requestedOutput = useRef(false)
  const [partialOutputExpanded, setPartialOutputExpanded] = useState(false)
  const [argsExpanded, setArgsExpanded] = useState(false)
  const cardRef = useRef<HTMLElement>(null)
  const input = formatToolData(args)
  const inputLength = toolDataLength(args)
  const maxPreviewChars = 400
  const output = hasResult ? toolContentText(resultContent) : ''
  const partialOutput = !hasResult && partialResultContent !== undefined
    ? toolContentText(partialResultContent)
    : ''
  const partialOutputLineCount = toolLineCount(partialOutput)
  const partialOutputLineLabel = `${partialOutputLineCount} ${lineLabel(partialOutputLineCount)}`
  const partialOutputTruncated = partialOutput.length > maxPreviewChars
  const partialOutputPreviewText = partialOutputTruncated
    ? `${partialOutput.slice(0, maxPreviewChars)}…`
    : partialOutput
  const outputLength = deferredOutputLength ?? output.length
  const durationLabel = durationMs === undefined ? undefined : formatDuration(durationMs)
  const displayedOutput = output || 'No output.'
  const display = toolOutputDisplay(toolName, args, resultContent, resultError)
  const presentation = toolCallPresentation(
    { id, name: toolName, args },
    repositoryRoot,
    streamingArguments,
  )
  const fileIcon = (toolName === 'read' || toolName === 'write' || toolName === 'edit')
      && presentation.headerDetail
    ? resolveFileIcon(presentation.headerDetail.title)
    : null
  const commandText = presentation.headerDetail?.text
  const bashCommandMatch = toolName === 'bash' ? commandText?.match(/^\s*(\S+)/) : undefined
  const bashCommandName = bashCommandMatch?.[1]
  const headingName = bashCommandName ?? (toolName || 'tool')
  const displayedCommand = bashCommandMatch && commandText
    ? commandText.slice(bashCommandMatch[0].length).trimStart()
    : commandText
  const tooltip = formatToolCallTooltip(
    presentation.headerDetail?.title ?? input,
    inputLength,
    hasResult ? outputLength : undefined,
  )
  const resolvedSizeLabel = `Input: ${inputLength} characters. Output: ${outputLength} characters.${
    durationLabel ? ` Duration: ${durationLabel}.` : ''
  }`
  const writeContent = toolName === 'write' ? toolWriteContent(args) : null
  const content = toolName === 'write' && !resultError && writeContent
    ? writeContent
    : displayedOutput
  const isRenderable = display.kind === 'csv' || display.kind === 'markdown'
    || display.kind === 'html' || display.kind === 'svg'
  const isNearViewport = useInView(
    cardRef,
    hasResult && (!semiDetailed || semiExpanded)
      && (!!loadOutput || isRenderable || display.kind === 'code'),
  )
  const contentError = resultError
  const diff = isObject(resultDetails) && typeof resultDetails.diff === 'string'
    ? resultDetails.diff
    : undefined
  const diffLines = useMemo(() => diff ? parseEditDiff(diff) : [], [diff])
  // Large results omit Pi's numbered diff, but the call still contains the replacements.
  const changes = expanded && hasResult && toolName === 'edit' && !contentError && !diffLines.length
    ? toolEditChanges(args)
    : []
  const showDeferredPreview = loadOutput && !changes.length
  const added = diffLines.filter((line) => line.kind === 'added').length
  const removed = diffLines.filter((line) => line.kind === 'removed').length
  const preview = useMemo(
    () =>
      display.kind === 'csv'
        ? {
          text: content.length > maxPreviewChars
            ? `${content.slice(0, maxPreviewChars)}…`
            : content,
          remainingLineCount: 0,
        }
        : display.kind === 'markdown' && toolName === 'delegate'
        ? toolMarkdownPreview(content)
        : toolTextPreview(content),
    [content, display.kind, toolName],
  )
  // Keep the preview until there is something to replace it, not just an execution start.
  const showArguments = pending && !partialOutput
    && (streaming || interrupted || streamingArguments !== undefined)
  const streamingArgs = showArguments ? streamingArguments ?? input : undefined
  const streamingTruncated = Boolean(streamingArgs && streamingArgs.length > maxPreviewChars)
  const streamingPreviewText = streamingArgs && streamingArgs.length > maxPreviewChars
    ? `${streamingArgs.slice(0, maxPreviewChars)}…`
    : streamingArgs
  const fetchOutput = useCallback(async () => {
    if (!loadOutput) return true
    requestedOutput.current = true
    setLoadingOutput(true)
    try {
      await loadOutput(id)
      return true
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) onError(cause)
      return false
    } finally {
      setLoadingOutput(false)
    }
  }, [id, loadOutput, onError])

  // History updates recreate loadOutput. Only try once automatically; a click can retry.
  useEffect(() => {
    if (!loadOutput) requestedOutput.current = false
    else if (!semiDetailed && expanded && isNearViewport && !requestedOutput.current) {
      void fetchOutput()
    }
  }, [expanded, fetchOutput, isNearViewport, loadOutput, semiDetailed])

  useEffect(() => {
    if (semiDetailed) setSemiExpanded(false)
  }, [semiDetailed])

  /** Expands the call from its header-only presentation or toggles its full result. */
  const activate = async () => {
    if (loadingOutput) return
    if (showDeferredPreview && !await fetchOutput()) return
    if (semiDetailed) setSemiExpanded(!semiExpanded)
    else setDetailedExpanded(showDeferredPreview ? true : !expanded)
  }

  const showDetails = !semiDetailed || semiExpanded
  const hasBody = showArguments || hasResult || Boolean(partialOutput)

  return (
    <article
      className={`tool-call${animateLiveChanges && streaming ? ' entering' : ''}${
        contentError ? ' error' : ''
      }${interrupted ? ' interrupted' : ''}${semiDetailed ? ' semi-detailed' : ''}${
        targeted ? ' conversation-target' : ''
      }`}
      data-tool-call-id={id}
      ref={cardRef}
    >
      <Tooltip label={tooltip}>
        <button
          aria-expanded={semiDetailed
            ? semiExpanded
            : hasResult
            ? expanded && !showDeferredPreview
            : undefined}
          className='tool-call-heading'
          aria-busy={loadingOutput || undefined}
          disabled={loadingOutput || (!hasResult && !semiDetailed)}
          onClick={activate}
          type='button'
        >
          <span aria-hidden='true' className='tool-marker'>
            {active || loadingOutput
              ? <span className='spinner tool-call-spinner' />
              : (
                <svg
                  width='16'
                  height='16'
                  viewBox='0 0 24 24'
                  fill='none'
                  stroke='currentColor'
                  strokeWidth='2'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                >
                  <path
                    d={contentError
                      ? 'M6 6l12 12M6 18L18 6'
                      : interrupted
                      ? 'M9 5v14M15 5v14'
                      : 'm4 12 5 5L20 6'}
                  />
                </svg>
              )}
          </span>
          <strong>{headingName}</strong>
          {presentation.headerDetail && displayedCommand && (
            <span className='tool-call-command'>
              <code aria-label={`Full command: ${presentation.headerDetail.title}`}>
                {displayedCommand}
              </code>
              {fileIcon && (
                <span
                  aria-hidden='true'
                  className='tool-call-file-icon'
                  data-color={fileIcon.color}
                >
                  {fileIcon.glyph}
                </span>
              )}
            </span>
          )}
          {presentation.headerDetail?.suffix && (
            <span className='tool-call-range'>
              <code aria-label={`Read range: ${presentation.headerDetail.suffix}`}>
                {presentation.headerDetail.suffix}
              </code>
            </span>
          )}
          <small
            aria-label={hasResult && !contentError
              ? resolvedSizeLabel
              : partialOutput
              ? `Output: ${partialOutputLineLabel} so far`
              : undefined}
          >
            {hasResult
              ? contentError ? 'Failed' : (
                <>
                  {added > 0 && <span className='tool-added'>+{added}</span>}
                  {removed > 0 && <span className='tool-removed'>−{removed}</span>}
                  {durationLabel && <span className='tool-duration'>{durationLabel}</span>}
                </>
              )
              : interrupted
              ? 'Interrupted'
              : streaming
              ? 'Generating…'
              : partialOutput
              ? partialOutputLineLabel
              : presentation.pendingDetail || 'In progress…'}
          </small>
          {(semiDetailed || hasResult) && (
            <svg
              className='tool-chevron'
              aria-hidden='true'
              width='14'
              height='14'
              viewBox='0 0 16 16'
            >
              <path
                d='m6 4 4 4-4 4'
                fill='none'
                stroke='currentColor'
                strokeWidth='1.5'
                strokeLinecap='round'
                strokeLinejoin='round'
              />
            </svg>
          )}
        </button>
      </Tooltip>
      <div className='conversation-actions tool-call-actions'>
        <CopyButton direction='input' label='Copy tool input' onError={onError} value={input} />
        {hasResult && (
          <CopyButton
            direction='output'
            label='Copy tool output'
            onError={onError}
            value={loadOutput ? () => loadOutput(id) : output}
          />
        )}
        {hasResult && !contentError && filePath && (
          <OpenFileButton cwd={workingDirectory} onError={onError} path={filePath} />
        )}
      </div>
      <div
        className={`tool-call-body${hasBody && showDetails ? ' visible' : ''}`}
        inert={!showDetails}
      >
        <div>
          {showArguments && (
            <>
              {argsExpanded
                ? (
                  <button
                    aria-expanded={true}
                    className='tool-call-raw-args'
                    onClick={() => setArgsExpanded(false)}
                    type='button'
                  >
                    {streamingArgs || 'Waiting for arguments…'}
                  </button>
                )
                : (
                  <button
                    aria-expanded={false}
                    className='tool-call-preview'
                    onClick={() => setArgsExpanded(true)}
                    type='button'
                  >
                    <pre>{streamingPreviewText ?? 'Waiting for arguments…'}</pre>
                    {streamingTruncated && (
                      <span>Click to view full arguments ({streamingArgs?.length ?? 0} chars)</span>
                    )}
                  </button>
                )}
            </>
          )}
          {active && partialOutput && (
            <>
              {partialOutputExpanded
                ? (
                  <button
                    aria-expanded={true}
                    className='tool-call-raw-args'
                    onClick={() => setPartialOutputExpanded(false)}
                    type='button'
                  >
                    {partialOutput || 'Waiting for output…'}
                  </button>
                )
                : (
                  <button
                    aria-expanded={false}
                    className='tool-call-preview'
                    onClick={() => setPartialOutputExpanded(true)}
                    type='button'
                  >
                    <pre>{partialOutputPreviewText || 'Waiting for output…'}</pre>
                    {partialOutputTruncated && (
                      <span>Click to view full output ({partialOutputLineLabel})</span>
                    )}
                  </button>
                )}
            </>
          )}
          {hasResult && (
            <div className='tool-call-result'>
              {showDeferredPreview
                ? (
                  <button
                    className='tool-call-preview'
                    disabled={loadingOutput}
                    onClick={activate}
                    type='button'
                  >
                    <pre>{preview.text}</pre>
                    <span>{loadingOutput ? 'Loading output…' : 'View full output'}</span>
                  </button>
                )
                : display.kind === 'image'
                ? showDetails && (
                  <ToolCallImage
                    expanded={expanded}
                    image={display.image}
                    onClick={activate}
                    path={filePath}
                    text={output}
                  />
                )
                : expanded
                ? (
                  <ToolCallContent
                    call={{ name: toolName, args }}
                    content={content}
                    display={display}
                    onCollapse={activate}
                    isNearViewport={isNearViewport}
                    diffLines={diffLines}
                    changes={changes}
                  />
                )
                : (
                  <ToolCallPreview
                    call={{ name: toolName, args }}
                    content={display.kind === 'csv' || display
                          .kind === 'svg'
                        || display
                            .kind === 'html'
                        || (display
                              .kind === 'markdown' && toolName !== 'delegate')
                      ? content
                      : preview
                        .text}
                    display={display}
                    isNearViewport={isNearViewport}
                    onClick={activate}
                    previewText={preview
                      .text}
                    showHtmlPreview={!contentError}
                    remainingLineCount={preview
                      .remainingLineCount}
                  />
                )}
            </div>
          )}
        </div>
      </div>
    </article>
  )
})
