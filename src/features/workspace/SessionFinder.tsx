import { useEffect, useRef, useState } from 'react'
import type { RecentSession } from '../../../shared/types.ts'
import { getSessionTranscript } from '../../api.ts'
import { CommandPalette, type PaletteCommand } from '../commands/CommandPalette.tsx'
import { messageExcerpt, type SessionEntry } from './session-finder.ts'

interface SearchProgress {
  results: Map<string, string>
  total: number
  read: number
  failed: number
}

export function SessionFinder({ entries, activity, onOpen, onClose }: {
  entries: SessionEntry[]
  activity: boolean
  onOpen: (row: RecentSession) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [scan, setScan] = useState<SearchProgress>()
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  const needle = query.trim().toLowerCase()
  const matches = entries.filter(({ row, detail, label }) =>
    [row.name, row.cwd, detail, label].some(text => text.toLowerCase().includes(needle))
    || scan?.results.has(row.sessionPath)
  )

  // Never read session files on a keystroke. Discard each transcript before requesting the next.
  async function searchMessages() {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    const recent = entries.slice(0, 30)
    let progress: SearchProgress = { results: new Map(), total: recent.length, read: 0, failed: 0 }
    setScan(progress)
    for (const { row } of recent) {
      try {
        const transcript = await getSessionTranscript(row.sessionPath, {
          oneShot: true,
          signal: request.signal,
        })
        if (request.signal.aborted) return
        const excerpt = messageExcerpt(transcript.messages, needle)
        if (excerpt)
          progress = {
            ...progress,
            results: new Map(progress.results)
              .set(row.sessionPath, excerpt),
          }
      } catch {
        if (request.signal.aborted) return
        progress = { ...progress, failed: progress.failed + 1 }
      }
      progress = { ...progress, read: progress.read + 1 }
      setScan(progress)
    }
  }

  const commands: PaletteCommand[] = matches.map(({ row, detail, label }) => ({
    id: row.sessionPath,
    label: row.name || 'New session',
    shortcut: label,
    detail: scan?.results.get(row.sessionPath) ?? detail,
    onExecute: () => onOpen(row),
  }))
  if (!activity && needle && entries.length) {
    commands.push({
      id: 'search-messages',
      keepOpen: true,
      disabled: !!scan,
      label: !scan
        ? 'Also search messages'
        : scan.read < scan.total
        ? 'Searching messages…'
        : `${scan.results.size} sessions with matching messages`,
      detail: scan
        ? `${scan.read}/${scan.total} checked${scan.failed ? ` · ${scan.failed} unavailable` : ''}`
        : `Prompts and answers in the ${Math.min(entries.length, 30)} most recent sessions`,
      onExecute: () => void searchMessages(),
    })
  }
  return (
    <CommandPalette
      title={activity ? 'Session activity' : 'Find a session'}
      searchLabel={activity ? 'Filter activity' : 'Search sessions and workspaces'}
      empty={activity && !needle
        ? 'No pending questions, new completions or running sessions.'
        : 'No matching sessions.'}
      commands={commands}
      onClose={onClose}
      onSearch={value => {
        pending.current?.abort()
        setQuery(value)
        setScan(undefined)
      }}
    />
  )
}
