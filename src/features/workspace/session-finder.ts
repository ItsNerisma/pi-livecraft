import type { ConversationMessage, RecentSession, SessionSummary } from '../../../shared/types.ts'
import { messageText } from '../conversation/message-display.ts'
import { delegatedSessionIndicator, sessionIndicator } from './session-indicator.ts'
import type { WorkspaceGroup } from './workspace-groups.ts'

const statusLabels = {
  waiting: 'Needs input',
  complete: 'Completed',
  compacting: 'Compacting',
  working: 'Working',
  idle: 'Idle',
} as const
const priority = { waiting: 0, complete: 1, working: 2, compacting: 3, idle: 4 }

/** A child file alone does not establish that the agent extension is installed. */
export function sessionEntries(
  groups: WorkspaceGroup[],
  sessions: SessionSummary[],
  selectedId: string,
  compacting: ReadonlySet<string>,
  completed: ReadonlySet<string>,
  activityOnly: boolean,
) {
  const live = new Map(sessions.filter(s => s.status !== 'exited').map(s => [s.sessionPath, s]))
  const entries = groups.flatMap(group =>
    group.sessions.flatMap(row => {
      const session = live.get(row.sessionPath)
      const status = session
        ? sessionIndicator(session, selectedId, compacting, completed)
        : delegatedSessionIndicator(row)
      if (activityOnly && (!status || status === 'idle')) return []
      const label = status ? statusLabels[status] : ''
      const detail = [
        group.name,
        session?.activeAgent,
        row.parentSessionPath && !session
          ? 'Read-only'
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
      return [{ row, label, detail, rank: priority[status ?? 'idle'] }]
    })
  )
  return entries.sort((a, b) =>
    (activityOnly ? a.rank - b.rank : 0) || b.row.updatedAt - a.row.updatedAt
  )
}

/** Keep one small excerpt per file. Reasoning, tool payloads and attachments never enter results. */
export function messageExcerpt(messages: ConversationMessage[], query: string): string | undefined {
  const needle = query.trim().toLowerCase()
  if (!needle) return
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'assistant' && message.role !== 'user') continue
    const text = messageText(message.content).replace(/\s+/g, ' ')
    const match = text.toLowerCase().indexOf(needle)
    if (match < 0) continue
    const start = Math.max(0, match - 35)
    return `${start ? '…' : ''}${text.slice(start, start + 130)}${
      text.length > start + 130 ? '…' : ''
    }`
  }
}

export type SessionEntry = { row: RecentSession; label: string; detail: string }
