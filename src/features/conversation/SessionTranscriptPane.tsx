import type { RecentSession } from '../../../shared/types.ts'
import { Tooltip } from '../../components/Tooltip.tsx'
import { Conversation } from './Conversation.tsx'
import type { ToolExecution } from './tool-protocol.ts'
import { useSessionTranscript } from './useSessionTranscript.ts'
import './session-transcript.css'

const noToolDurations = new Map<string, number>()
const noToolExecutions: ToolExecution[] = []

interface SessionTranscriptPaneProps {
  conversationView: 'simple' | 'semi-detailed' | 'detailed'
  row: RecentSession
  workingDirectory: string
  repositoryRoot?: string | null
  onError: (cause: unknown) => void
  onOpen: (row: RecentSession) => void
}

/**
 * Follows a delegated session from its file, read-only.
 *
 * The delegating process owns that file, so this view never asks the manager
 * for a Pi process: it shows the persisted conversation and refreshes while the
 * file grows. Opening the session stays an explicit action.
 */
export function SessionTranscriptPane(
  {
    conversationView,
    row,
    workingDirectory,
    repositoryRoot,
    onError,
    onOpen,
  }: SessionTranscriptPaneProps,
) {
  const { transcript, error, active } = useSessionTranscript(row.sessionPath)
  const updated = transcript
    ? new Date(transcript.updatedAt).toLocaleTimeString('en-US')
    : undefined

  return (
    <section
      aria-label={`Read-only transcript of ${row.name}`}
      className='session-transcript'
    >
      <header className='session-transcript-header'>
        <span
          aria-hidden='true'
          className={`session-transcript-pulse${active ? ' active' : ''}`}
        />
        <div className='session-transcript-copy'>
          <strong>{row.name}</strong>
          <small>
            Sub-session · read-only
            {updated ? ` · updated ${updated}` : ''}
          </small>
        </div>
        <Tooltip
          hint='Starts Pi on this file. A running delegation keeps writing to it.'
          label='Open this session'
        >
          <button
            className='session-transcript-open'
            onClick={() => onOpen(row)}
            type='button'
          >
            Open session
          </button>
        </Tooltip>
      </header>
      {error
        ? <p className='session-transcript-note' role='alert'>{error.message}</p>
        : transcript
        ? transcript.messages.length === 0
          ? <p className='session-transcript-note'>This session has no messages yet.</p>
          : (
            <Conversation
              activity={null}
              agentTurnRunning={false}
              conversationView={conversationView}
              liveMessages={[]}
              messages={transcript.messages}
              pendingSteering={[]}
              repositoryRoot={repositoryRoot}
              scrollToBottomRequest={0}
              sessionId={row.id}
              toolDurations={noToolDurations}
              toolExecutions={noToolExecutions}
              workingDirectory={workingDirectory}
              onError={onError}
            />
          )
        : <p className='session-transcript-note'>Reading the session file…</p>}
    </section>
  )
}
