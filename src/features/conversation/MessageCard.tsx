import { memo, type ReactNode } from 'react'
import type { JsonObject } from '../../../shared/types.ts'
import { isObject } from '../../../shared/is-object.ts'
import { CopyButton } from './CopyButton.tsx'
import { ForkButton } from './ForkButton.tsx'
import { Markdown } from './Markdown.tsx'
import { hasVisibleContent, messageText, reasoningTextForDisplay } from './message-display.ts'
import {
  formatClockTime,
  formatDuration,
  formatTokens,
  formatTurnCost,
  type RequestUsage,
} from './message-usage.ts'

/** Renders a visible protocol message with the default or custom presentation. */
export const MessageCard = memo(
  function MessageCard(
    { message, onError, onFork, streaming = false }: {
      message: JsonObject
      onError: (cause: unknown) => void
      onFork?: (entryId: string) => Promise<boolean>
      streaming?: boolean
    },
  ) {
    if (message.role === 'custom' && typeof message.customType === 'string')
      return <DefaultCustomMessage message={message} />
    return (
      <DefaultMessageCard
        message={message}
        onError={onError}
        onFork={onFork}
        streaming={streaming}
      />
    )
  },
)

const DefaultMessageCard = memo(
  function DefaultMessageCard(
    { message, onError, onFork, streaming }: {
      message: JsonObject
      onError: (cause: unknown) => void
      onFork?: (entryId: string) => Promise<boolean>
      streaming: boolean
    },
  ) {
    const role = String(message.role)
    const timestamp = typeof message.timestamp === 'number' ? new Date(message.timestamp) : null
    const time = timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp : null
    const text = messageText(message.content ?? message.output)
    const forkEntryId = role === 'user' && typeof message.forkEntryId === 'string'
      ? message.forkEntryId
      : undefined
    return (
      <article className={`message ${role}`}>
        {(text || forkEntryId) && (
          <div className='conversation-actions message-actions'>
            {forkEntryId && onFork && (
              <ForkButton entryId={forkEntryId} onError={onError} onFork={onFork} />
            )}
            {text && <CopyButton label='Copy message' onError={onError} value={text} />}
          </div>
        )}
        <div className='content'>
          {renderContent(message.content ?? message.output, message.role, onError, streaming)}
        </div>
        {role === 'user' && time && (
          <time
            className='message-time'
            dateTime={time.toISOString()}
          >
            {time.toLocaleTimeString(navigator.language, { hour: '2-digit', minute: '2-digit' })}
          </time>
        )}
      </article>
    )
  },
)

/** Renders an unknown custom message without interpreting extension-specific details. */
function DefaultCustomMessage({ message }: { message: JsonObject & { customType?: unknown } }) {
  const content = hasVisibleContent(message.content)
    ? renderContent(message.content, message.role)
    : <p>Message has no displayable content.</p>
  if (message.customType === 'compaction')
    return (
      <details className='message custom-message compaction-message'>
        <summary>Compaction summary</summary>
        <div className='content'>{content}</div>
      </details>
    )
  return (
    <article className='message custom-message'>
      <code className='custom-message-type'>{String(message.customType)}</code>
      <div className='content'>{content}</div>
    </article>
  )
}

/** Keep token counters available without interrupting the tool timeline. */
export function RequestSummary(
  { summary, timestamp }: { summary: RequestUsage; timestamp?: number },
) {
  const { durationMs, firstTurn, lastTurn, tools, usage } = summary
  const time = timestamp === undefined ? null : new Date(timestamp)
  const clockTime = time && formatClockTime(time)
  return (
    <details className='turn-usage'>
      <summary>
        <span>
          {firstTurn === lastTurn ? `Turn ${firstTurn}` : `Turns ${firstTurn}–${lastTurn}`}
        </span>
        {tools > 0 && <span>{tools} {tools === 1 ? 'tool' : 'tools'}</span>}
        {durationMs !== undefined && <span>{formatDuration(durationMs)}</span>}
        <span>{formatTurnCost(usage.cost)}</span>
        {time && clockTime && <time dateTime={time.toISOString()}>{clockTime}</time>}
      </summary>
      <dl>
        <div>
          <dt>Cache read</dt>
          <dd>{formatTokens(usage.cacheRead)}</dd>
        </div>
        <div>
          <dt>Cache miss</dt>
          <dd>{formatTokens(usage.cacheMiss)}</dd>
        </div>
        <div>
          <dt>Cache write</dt>
          <dd>{formatTokens(usage.cacheWrite)}</dd>
        </div>
        <div>
          <dt>Output</dt>
          <dd>{formatTokens(usage.output)}</dd>
        </div>
      </dl>
    </details>
  )
}

/** Renders message content in protocol order, including visible thinking. */
function renderContent(
  content: unknown,
  role: unknown,
  onError?: (cause: unknown) => void,
  streaming = false,
): ReactNode {
  if (typeof content === 'string')
    return (
      <Markdown
        allowBash={role === 'assistant'}
        copyablePre={role === 'assistant'}
        onError={onError}
        streaming={streaming}
      >
        {content}
      </Markdown>
    )
  if (!Array.isArray(content)) return null
  return (
    <>
      {content.map((part, contentIndex) => {
        if (isImageContent(part))
          return (
            <img
              alt={`Attached image ${contentIndex + 1}`}
              className='message-image'
              key={`image-${contentIndex}`}
              src={`data:${part.mimeType};base64,${part.data}`}
            />
          )
        if (!isObject(part)) return null
        if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking.trim())
          return (
            <ReasoningBlock
              copyablePre={role === 'assistant'}
              key={`reasoning-${contentIndex}`}
              onError={onError}
              streaming={streaming && contentIndex === content.length - 1}
            >
              {reasoningTextForDisplay(role, part.thinking)}
            </ReasoningBlock>
          )
        if (part.type === 'text' && typeof part.text === 'string')
          return (
            <Markdown
              allowBash={role === 'assistant'}
              copyablePre={role === 'assistant'}
              key={`text-${contentIndex}`}
              onError={onError}
              streaming={streaming}
            >
              {part.text}
            </Markdown>
          )
        return null
      })}
    </>
  )
}

/** Parse reasoning once another part starts or the message settles, not on every delta. */
function ReasoningBlock(
  { children, copyablePre, onError, streaming }: {
    children: string
    copyablePre: boolean
    onError?: (cause: unknown) => void
    streaming: boolean
  },
) {
  if (streaming) return <div className='reasoning reasoning-streaming'>{children}</div>
  return (
    <div className='reasoning'>
      <Markdown copyablePre={copyablePre} onError={onError}>
        {children}
      </Markdown>
    </div>
  )
}

function isImageContent(value: unknown): value is JsonObject & { data: string; mimeType: string } {
  return isObject(value) && value.type === 'image' && typeof value.data === 'string' && typeof value
        .mimeType === 'string'
    && /^image\/(?:gif|jpeg|png|webp)$/.test(value.mimeType)
}
