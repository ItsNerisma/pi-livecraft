import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  closeSession as requestCloseSession,
  createSession,
  listRecentSessions,
  listSessions,
  openSession as requestOpenSession,
  reloadSession as requestReloadSession,
  renameSession as renameStoredSession,
  sendPiCommand,
} from '../../api.ts'
import type { JsonObject, RecentSession, SessionSummary } from '../../../shared/types.ts'
import { promptSessionTitle } from '../composer/prompt-title.ts'
import {
  nextActiveSessionId,
  preferredSessionName,
  type SessionActionTarget,
} from './sidebar-sessions.ts'
import { delegatedSessionIndicator } from './session-indicator.ts'
import { watchSessionHistory } from './session-watch.ts'
import { defaultCollapsedWorkspacePaths, workspaceGroups } from './workspace-groups.ts'

interface WorkspaceSessionsOptions {
  onDraftMessage: (sessionId: string, message: string) => void
  onError: (cause: unknown) => void
  onInitialMessageSent: () => void
  onSessionsRefreshed: (sessions: SessionSummary[]) => void
  onWorkspaceSelected: (path: string, initial: boolean) => void
}

interface StartSessionOptions {
  draftMessage?: string
  initialMessage?: string
  /** Whether selecting the launched session may reopen its collapsed section. */
  revealSection?: boolean
}

const COMPLETED_SESSIONS_KEY = 'pi-livecraft.completed-sessions'
const WORKSPACE_PATHS_KEY = 'pi-livecraft.workspace-paths'
const COLLAPSED_WORKSPACES_KEY = 'pi-livecraft.collapsed-workspaces'
const ACTIVE_WORKSPACE_KEY = 'pi-livecraft.active-workspace'
const SELECTED_SESSION_KEY = 'pi-livecraft.selected-session'
const MAX_COMPLETED_SESSIONS = 30

/**
 * Owns the workspace sections, their session lists, persistence, and session creation.
 *
 * There is no main workspace: the active directory follows the selected session and
 * falls back to the workspace used last, so workspace-dependent features keep a
 * stable context while the user browses sections.
 */
export function useWorkspaceSessions(
  { onDraftMessage, onError, onInitialMessageSent, onSessionsRefreshed, onWorkspaceSelected }:
    WorkspaceSessionsOptions,
) {
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [recentSessions, setRecentSessions] = useState<RecentSession[]>([])
  const [sentSessions, setSentSessions] = useState<RecentSession[]>([])
  const [completedSessionIds, setCompletedSessionIds] = useState<ReadonlySet<string>>(
    readCompletedSessionIds,
  )
  const [isRefreshingSessions, setIsRefreshingSessions] = useState(true)
  const [workspacePaths, setWorkspacePaths] = useState<string[]>(readWorkspacePaths)
  const [collapsedWorkspacePaths, setCollapsedWorkspacePaths] = useState<ReadonlySet<string>>(
    readCollapsedWorkspacePaths,
  )
  /**
   * Whether the browser already holds a collapsed layout. An empty layout is stored
   * explicitly, so a missing entry means the first launch of this browser.
   */
  const collapsedLayoutSeededRef = useRef(hasPersistedCollapsedLayout())
  const [activeWorkspacePath, setActiveWorkspacePath] = useState(
    () => window.localStorage.getItem(ACTIVE_WORKSPACE_KEY) ?? '',
  )
  const [newSessionDialogOpen, setNewSessionDialogOpen] = useState(false)
  const [selectedId, setSelectedId] = useState(
    () => window.localStorage.getItem(SELECTED_SESSION_KEY) ?? '',
  )
  const [creatingSession, setCreatingSession] = useState(false)
  const sessionsRef = useRef(sessions)
  const completedSessionIdsRef = useRef(completedSessionIds)
  const selectedIdRef = useRef(selectedId)
  const creatingSessionRef = useRef(false)
  /** Session created in a section, whose selection must keep that section closed. */
  const quietSelectionIdRef = useRef('')
  const refreshVersionRef = useRef(0)
  const notifiedWorkspacePathRef = useRef<string | null>(null)
  sessionsRef.current = sessions
  completedSessionIdsRef.current = completedSessionIds
  selectedIdRef.current = selectedId

  const groups = useMemo(
    () => workspaceGroups(recentSessions, sentSessions, sessions, workspacePaths),
    [recentSessions, sentSessions, sessions, workspacePaths],
  )
  const groupsRef = useRef(groups)
  groupsRef.current = groups

  const selectedSession = sessions.find((session) => session.id === selectedId)
  /** The stable file behind the selected session, once the session list knows it. */
  const selectedSessionPath = selectedSession?.sessionPath
  /** Workspace-dependent features follow the selected session, else the last used workspace. */
  const workspacePath = selectedSession?.cwd ?? activeWorkspacePath

  useEffect(() => {
    if (selectedId) window.localStorage.setItem(SELECTED_SESSION_KEY, selectedId)
    else window.localStorage.removeItem(SELECTED_SESSION_KEY)
  }, [selectedId])

  /**
   * Opening a session consumes its completion marker. Both keys are cleared because the persisted
   * set may name the session by id or by path, and the path only arrives with the session list.
   */
  useEffect(() => {
    if (!selectedId) return
    const keys = [selectedId, selectedSessionPath]
    setCompletedSessionIds((current) => {
      if (!keys.some((key) => key !== undefined && current.has(key))) return current
      const next = new Set(current)
      for (const key of keys) if (key !== undefined) next.delete(key)
      return next
    })
  }, [selectedId, selectedSessionPath])

  // Keep the last workspace for features that outlive a selection, and tell the
  // application when the context changes so workspace-scoped state can reset.
  useEffect(() => {
    if (workspacePath) {
      window.localStorage.setItem(ACTIVE_WORKSPACE_KEY, workspacePath)
      setActiveWorkspacePath((current) => current === workspacePath ? current : workspacePath)
    }
    if (notifiedWorkspacePathRef.current === workspacePath) return
    onWorkspaceSelected(workspacePath, notifiedWorkspacePathRef.current === null)
    notifiedWorkspacePathRef.current = workspacePath
  }, [onWorkspaceSelected, workspacePath])

  // The first launch unfolds only the most recent workspaces, in the default small mode, so
  // an accumulated history stays scannable. Later launches keep the layout the user left.
  useEffect(() => {
    if (collapsedLayoutSeededRef.current || isRefreshingSessions || groups.length === 0) return
    collapsedLayoutSeededRef.current = true
    const collapsed = new Set(defaultCollapsedWorkspacePaths(groups))
    if (selectedSession) collapsed.delete(selectedSession.cwd)
    setCollapsedWorkspacePaths(collapsed)
  }, [groups, isRefreshingSessions, selectedSession])

  // A session selected from anywhere reveals its section. Only a selection change
  // reopens it, so collapsing the current section survives later refreshes. A session
  // just created in a section does not reopen it: that section stays as the user left it.
  const selectedSessionCwd = selectedSession?.cwd
  useEffect(() => {
    if (!selectedId || !selectedSessionCwd) return
    if (quietSelectionIdRef.current === selectedId) {
      quietSelectionIdRef.current = ''
      return
    }
    setCollapsedWorkspacePaths((current) =>
      current.has(selectedSessionCwd) ? withoutPath(current, selectedSessionCwd) : current
    )
  }, [selectedId, selectedSessionCwd])

  useEffect(() => writeCompletedSessionIds(completedSessionIds), [completedSessionIds])
  useEffect(() => writeWorkspacePaths(workspacePaths), [workspacePaths])
  // Writing before the first seed would record an unfolded layout the user never chose.
  useEffect(() => {
    if (collapsedLayoutSeededRef.current) writeCollapsedWorkspaces(collapsedWorkspacePaths)
  }, [collapsedWorkspacePaths])

  /** Publish each list as soon as it arrives: Pi status checks and disk reads can stall independently. */
  const refreshSessions = useCallback(async () => {
    const version = ++refreshVersionRef.current
    setIsRefreshingSessions(true)
    const live = listSessions().then(next => {
      if (version !== refreshVersionRef.current) return
      const names = new Map(sessionsRef.current.map(session => [session.id, session.name]))
      setSessions(next.map(session => {
        const name = preferredSessionName(session.name, names.get(session.id))
        return name === session.name ? session : { ...session, name }
      }))
      setSelectedId(current => next.some(session => session.id === current) ? current : '')
      onSessionsRefreshed(next)
      return next
    })
    const recent = listRecentSessions().then(next => {
      if (version !== refreshVersionRef.current) return
      setRecentSessions(next)
      setSentSessions(current =>
        current.filter(sent =>
          !next.some(row => row.id === sent.id || row.sessionPath === sent.sessionPath)
        )
      )
      return next
    })
    const [active, history] = await Promise.allSettled([live, recent])
    if (version !== refreshVersionRef.current) return
    setIsRefreshingSessions(false)
    if (active.status === 'rejected') return onError(active.reason)
    if (history.status === 'rejected') return onError(history.reason)
    const nextSessions = active.value
    const nextRecentSessions = history.value
    if (!nextSessions || !nextRecentSessions) return

    // Merge only names: live status or pending dialogs may have changed since the first response.
    const recentNames = new Map(nextRecentSessions.map(row => [row.sessionPath, row.name]))
    setSessions(current =>
      current.map(session => {
        const name = preferredSessionName(
          session.name,
          session.sessionPath
            ? recentNames.get(session.sessionPath)
            : undefined,
        )
        return name === session.name ? session : { ...session, name }
      })
    )
    setCompletedSessionIds((current) => {
      if (current.size === 0) return current
      const sessionKeys = new Set(
        nextSessions.flatMap((session) =>
          [session.id, session.sessionPath].filter((key): key is string => Boolean(key))
        ),
      )
      const recentKeys = new Set(nextRecentSessions.map((session) => session.sessionPath))
      const next = keepRecentCompletedSessionIds(
        [...current].filter((key) => sessionKeys.has(key) || recentKeys.has(key)),
      )
      return next.size === current.size ? current : next
    })
  }, [onError, onSessionsRefreshed])

  useEffect(() => void refreshSessions(), [refreshSessions])

  /** Reloads only the sidebar rows, without a manager round-trip or a loading state. */
  const refreshRecentSessions = useCallback(async (): Promise<void> => {
    const version = refreshVersionRef.current
    try {
      const next = await listRecentSessions()
      if (version === refreshVersionRef.current) setRecentSessions(next)
    } catch {
      // A status watch retries on its next tick; a real outage already surfaces elsewhere.
    }
  }, [])

  // A delegated session announces nothing: its file is the only status, so rows whose newest
  // entry still expects work are rescanned until the run ends or the indicator goes stale.
  const watchingDelegatedSessions = recentSessions.some((session) =>
    delegatedSessionIndicator(session) !== null
  )
  useEffect(() => {
    if (!watchingDelegatedSessions) return
    return watchSessionHistory(refreshRecentSessions, document)
  }, [refreshRecentSessions, watchingDelegatedSessions])

  /** Registers a workspace so it keeps a section even when it has no sessions left. */
  const addWorkspacePath = useCallback((path: string): void => {
    if (!path) return
    setWorkspacePaths((current) =>
      current[0] === path ? current : [path, ...current.filter((candidate) => candidate !== path)]
    )
  }, [])

  const selectSession = useCallback((sessionId: string): void => {
    const session = sessionsRef.current.find((candidate) => candidate.id === sessionId)
    if (session) addWorkspacePath(session.cwd)
    setSelectedId(sessionId)
  }, [addWorkspacePath])

  useEffect(() => {
    if (selectedSessionCwd) addWorkspacePath(selectedSessionCwd)
  }, [addWorkspacePath, selectedSessionCwd])

  const toggleWorkspaceCollapsed = useCallback((path: string): void => {
    // A user choice made while only one list is visible takes precedence over first-run seeding.
    collapsedLayoutSeededRef.current = true
    setCollapsedWorkspacePaths((current) => {
      const next = new Set(current)
      if (!next.delete(path)) next.add(path)
      return next
    })
  }, [])

  /** Stores the optimistic title shared by first prompts in new and existing sessions. */
  const nameSessionFromFirstPrompt = useCallback(
    (session: SessionSummary, message: string): void => {
      const name = promptSessionTitle(message)
      setSessions((current) =>
        current.map((candidate) => candidate.id === session.id ? { ...candidate, name } : candidate)
      )
      const sessionPath = session.sessionPath
      if (!sessionPath) return
      setSentSessions((current) => [
        {
          id: session.id,
          cwd: session.cwd,
          name,
          sessionPath,
          updatedAt: Date.now(),
        },
        ...current.filter((recent) =>
          recent.id !== session.id && recent.sessionPath !== sessionPath
        ),
      ])
    },
    [],
  )

  /** Launches and selects a session, then sends or prepares its optional first prompt.
   *  Returns the created session summary, or null when an error prevented the operation. */
  const startAndSelectSession = useCallback(
    async (
      start: () => Promise<SessionSummary>,
      options: StartSessionOptions = {},
    ): Promise<SessionSummary | null> => {
      creatingSessionRef.current = true
      setCreatingSession(true)
      setSelectedId('')
      try {
        const session = await start()
        if (options.revealSection === false) quietSelectionIdRef.current = session.id
        await refreshSessions()
        selectSession(session.id)
        if (options.draftMessage) onDraftMessage(session.id, options.draftMessage)
        if (options.initialMessage) {
          await sendPiCommand(session.id, { type: 'prompt', message: options.initialMessage })
          nameSessionFromFirstPrompt(session, options.initialMessage)
          await refreshSessions()
          onInitialMessageSent()
        }
        return session
      } catch (cause) {
        onError(cause)
        return null
      } finally {
        creatingSessionRef.current = false
        setCreatingSession(false)
      }
    },
    [
      nameSessionFromFirstPrompt,
      onDraftMessage,
      onError,
      onInitialMessageSent,
      refreshSessions,
      selectSession,
    ],
  )

  /** Creates a session inside a workspace, selects it, and keeps the folder in the sidebar. */
  const createSessionInWorkspace = useCallback(
    async (cwd: string, options: StartSessionOptions = {}): Promise<SessionSummary | null> => {
      const session = await startAndSelectSession(
        () => createSession(cwd),
        { ...options, revealSection: false },
      )
      // Only a real session makes the folder worth keeping as an empty section.
      if (session) addWorkspacePath(cwd)
      return session
    },
    [addWorkspacePath, startAndSelectSession],
  )

  /** Selects the live session behind a row, or reopens its persisted history. */
  const openSessionRow = useCallback(
    async (row: RecentSession): Promise<void> => {
      const active = sessionsRef.current.find((session) =>
        session.sessionPath === row.sessionPath && session.status !== 'exited'
      )
      if (active) {
        selectSession(active.id)
        return
      }
      const session = await startAndSelectSession(() =>
        requestOpenSession(row.cwd, row.sessionPath)
      )
      if (session) addWorkspacePath(row.cwd)
    },
    [addWorkspacePath, selectSession, startAndSelectSession],
  )

  /** Opens the most recently active workspace other than the current one. */
  const activatePreviousWorkspace = useCallback((): void => {
    if (!workspacePath) return
    const previousPath = workspacePaths.find((path) =>
      path !== workspacePath
      && groups.some((group) => group.path === path && group.sessions.length > 0)
    )
    const target = groups.find((group) => group.path === previousPath)
      ?? groups.find((group) => group.path !== workspacePath && group.sessions.length > 0)
    const row = target?.sessions[0]
    if (!row) return
    void openSessionRow(row).catch(onError)
  }, [groups, onError, openSessionRow, workspacePath, workspacePaths])

  const updateSession = useCallback(
    (
      sessionId: string,
      update: Partial<Pick<SessionSummary, 'activeAgent' | 'name' | 'status'>>,
    ): void => {
      setSessions((current) =>
        current.map((session) => session.id === sessionId ? { ...session, ...update } : session)
      )
    },
    [],
  )

  /** Applies a manager-provided name consistently across live and recent session lists. */
  const renameSession = useCallback((sessionId: string, name: string): void => {
    const sessionPath = sessionsRef.current.find((session) => session.id === sessionId)?.sessionPath
    setSessions((current) =>
      current.map((session) => session.id === sessionId ? { ...session, name } : session)
    )
    if (!sessionPath) return
    setRecentSessions((current) =>
      current.map((session) => session.sessionPath === sessionPath ? { ...session, name } : session)
    )
    setSentSessions((current) =>
      current.map((session) =>
        session.id === sessionId || session.sessionPath === sessionPath
          ? { ...session, name }
          : session
      )
    )
  }, [])

  /** Renames an active session through Pi, or a history-only session through a disposable RPC. */
  const renameManagedSession = useCallback(
    async (target: SessionActionTarget, name: string): Promise<void> => {
      const normalized = name.trim()
      if (!normalized) throw new Error('Session name is required')
      if (target.sessionId) {
        await sendPiCommand(target.sessionId, { type: 'set_session_name', name: normalized })
        renameSession(target.sessionId, normalized)
      } else if (target.sessionPath) {
        await renameStoredSession(target.cwd, target.sessionPath, normalized)
      } else {
        throw new Error('Session path is unavailable')
      }
      await refreshSessions()
    },
    [refreshSessions, renameSession],
  )

  /** Stops a managed process, keeps its persisted history, and selects a nearby session. */
  const closeManagedSession = useCallback(async (sessionId: string): Promise<void> => {
    const closedWorkspacePath = sessionsRef
      .current
      .find((session) => session.id === sessionId)
      ?.cwd
    const nextId = selectedIdRef.current === sessionId
      ? nextActiveSessionId(
        sessionId,
        groupsRef.current.find((group) => group.path === closedWorkspacePath),
        sessionsRef.current,
      )
      : null
    await requestCloseSession(sessionId)
    if (selectedIdRef.current === sessionId) {
      if (nextId) selectSession(nextId)
      else setSelectedId('')
    }
    await refreshSessions()
  }, [refreshSessions, selectSession])

  /** Replaces a live process with a fresh one so Pi loads the code changed on disk. */
  const reloadManagedSession = useCallback(async (sessionId: string): Promise<void> => {
    await requestReloadSession(sessionId)
    await refreshSessions()
  }, [refreshSessions])

  /** Adds or replaces a pending UI request for a session. */
  const addPendingRequest = useCallback((sessionId: string, request: JsonObject): void => {
    setSessions((current) =>
      current.map((session) =>
        session.id === sessionId
          ? {
            ...session,
            pendingUi: [
              ...session
                .pendingUi
                .filter((pending) => pending.id !== request.id),
              request,
            ],
          }
          : session
      )
    )
  }, [])

  /** Removes an answered UI request before the next manager reconciliation. */
  const removePendingRequest = useCallback((sessionId: string, requestId: string): void => {
    setSessions((current) =>
      current.map((session) =>
        session.id === sessionId
          ? {
            ...session,
            pendingUi: session.pendingUi.filter((request) => request.id !== requestId),
          }
          : session
      )
    )
  }, [])

  const markSessionCompleted = useCallback((sessionId: string): void => {
    if (sessionId === selectedIdRef.current) return
    const sessionKey = sessionsRef.current.find((session) => session.id === sessionId)?.sessionPath
      ?? sessionId
    setCompletedSessionIds((current) => {
      const next = new Set(current)
      next.delete(sessionKey)
      next.add(sessionKey)
      return keepRecentCompletedSessionIds(next)
    })
  }, [])

  const selectCreatedSession = useCallback((sessionId: string): void => {
    if (!creatingSessionRef.current) return
    setSelectedId(sessionId)
    creatingSessionRef.current = false
  }, [])

  return {
    activatePreviousWorkspace,
    addPendingRequest,
    closeManagedSession,
    collapsedWorkspacePaths,
    completedSessionIds,
    createSessionInWorkspace,
    creatingSession,
    groups,
    isRefreshingSessions,
    markSessionCompleted,
    nameSessionFromFirstPrompt,
    newSessionDialogOpen,
    openSessionRow,
    refreshSessions,
    reloadManagedSession,
    removePendingRequest,
    renameManagedSession,
    renameSession,
    selectCreatedSession,
    selectedId,
    sessions,
    setNewSessionDialogOpen,
    selectSession,
    toggleWorkspaceCollapsed,
    updateSession,
    workspacePath,
  }
}

/** Reads the explicitly added workspace folders persisted across restarts. */
function readWorkspacePaths(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(WORKSPACE_PATHS_KEY) ?? '[]')
    return Array.isArray(value)
      ? [
        ...new Set(value.filter((path): path is string => typeof path === 'string' && path !== '')),
      ]
      : []
  } catch {
    return []
  }
}

/** Persists the explicitly added workspace folders in their section order. */
function writeWorkspacePaths(paths: readonly string[]): void {
  try {
    if (paths.length === 0) window.localStorage.removeItem(WORKSPACE_PATHS_KEY)
    else window.localStorage.setItem(WORKSPACE_PATHS_KEY, JSON.stringify(paths))
  } catch {
    // localStorage may be unavailable
  }
}

/** Restores the collapsed workspace sections persisted across restarts. */
function readCollapsedWorkspacePaths(): ReadonlySet<string> {
  return readStringSet(COLLAPSED_WORKSPACES_KEY)
}

/** Reports whether a collapsed layout was already stored, including an all-unfolded one. */
function hasPersistedCollapsedLayout(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_WORKSPACES_KEY) !== null
  } catch {
    return false
  }
}

function writeCollapsedWorkspaces(paths: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_WORKSPACES_KEY, JSON.stringify([...paths]))
  } catch {
    // localStorage may be unavailable
  }
}

/** Restores completed-session identifiers persisted across same-tab refreshes. */
function readCompletedSessionIds(): ReadonlySet<string> {
  try {
    const stored = window.sessionStorage.getItem(COMPLETED_SESSIONS_KEY)
    if (!stored) return new Set()
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed)) return new Set()
    const ids = parsed.filter((id): id is string => typeof id === 'string' && id.length > 0)
    return keepRecentCompletedSessionIds(ids)
  } catch {
    return new Set()
  }
}

function readStringSet(key: string): ReadonlySet<string> {
  try {
    const stored = window.localStorage.getItem(key)
    if (!stored) return new Set()
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((value): value is string => typeof value === 'string' && !!value))
  } catch {
    return new Set()
  }
}

/** Persists completed-session identifiers so they survive a page refresh within the same tab. */
function writeCompletedSessionIds(ids: ReadonlySet<string>): void {
  try {
    if (ids.size === 0) window.sessionStorage.removeItem(COMPLETED_SESSIONS_KEY)
    else window.sessionStorage.setItem(
        COMPLETED_SESSIONS_KEY,
        JSON.stringify([...keepRecentCompletedSessionIds(ids)]),
      )
  } catch {
    // sessionStorage may be unavailable
  }
}

function withoutPath(paths: ReadonlySet<string>, path: string): ReadonlySet<string> {
  const next = new Set(paths)
  next.delete(path)
  return next
}

function keepRecentCompletedSessionIds(ids: Iterable<string>): ReadonlySet<string> {
  return new Set([...ids].slice(-MAX_COMPLETED_SESSIONS))
}
