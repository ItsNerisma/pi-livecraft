import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type { RecentSession, SessionSummary } from '../../../shared/types.ts'
import { delegatedSessionIndicator, sessionIndicator } from './session-indicator.ts'
import { SessionStatusIndicator } from './SessionStatusIndicator.tsx'
import {
  maxPinnedSessions,
  maxPinnedWorkspaces,
  pinnedSessionsKey,
  pinnedWorkspacesKey,
  readPinnedIds,
  sidebarPinStorage,
  togglePinnedId,
  writePinnedIds,
} from './sidebar-pins.ts'
import type { SessionActionTarget } from './sidebar-sessions.ts'
import { SessionRenameDialog } from './SessionRenameDialog.tsx'
import type { WorkspaceGroup, WorkspaceSessionNode } from './workspace-groups.ts'
import {
  filterWorkspaceGroups,
  pinWorkspaceGroups,
  sessionTreeContains,
  workspaceSectionView,
} from './workspace-groups.ts'
import {
  maxWorkspaceSidebarWidth,
  minWorkspaceSidebarWidth,
  visibleWorkspaceSessionCount,
} from './workspace-sidebar.ts'

interface ContextMenuState {
  target: SessionActionTarget
  x: number
  y: number
}

interface WorkspaceSidebarProps {
  collapsed: boolean
  collapsedWorkspacePaths: ReadonlySet<string>
  compactingSessionIds: ReadonlySet<string>
  completedSessionIds: ReadonlySet<string>
  /** Session file currently followed read-only, if any; it owns the visible pane. */
  followedSessionPath: string
  groups: WorkspaceGroup[]
  isRefreshing: boolean
  mobile: boolean
  selectedId: string
  sessions: SessionSummary[]
  width: number
  onCloseSession: (sessionId: string) => Promise<void>
  onCreateInWorkspace: (path: string) => Promise<void>
  onMobileClose: () => void
  onNewSession: () => void
  onOpenSession: (row: RecentSession) => Promise<void>
  onOpenSettings: () => void
  onOpenPalette: () => void
  onReloadSession: (sessionId: string) => Promise<void>
  onRenameSession: (target: SessionActionTarget, name: string) => Promise<void>
  onToggleWorkspaceCollapsed: (path: string) => void
  onResize: (width: number) => void
  onToggleCollapsed: () => void
  onError: (cause: unknown) => void
}

/** Displays one collapsible section per workspace and its recent Pi sessions. */
export const WorkspaceSidebar = memo(function WorkspaceSidebar({
  collapsed,
  collapsedWorkspacePaths,
  compactingSessionIds,
  completedSessionIds,
  followedSessionPath,
  groups,
  isRefreshing,
  mobile,
  selectedId,
  sessions,
  width,
  onCloseSession,
  onCreateInWorkspace,
  onMobileClose,
  onNewSession,
  onOpenSession,
  onOpenSettings,
  onOpenPalette,
  onReloadSession,
  onRenameSession,
  onToggleWorkspaceCollapsed,
  onResize,
  onToggleCollapsed,
  onError,
}: WorkspaceSidebarProps) {
  const [openingSessionPath, setOpeningSessionPath] = useState('')
  const [creatingInPath, setCreatingInPath] = useState('')
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [contextMenuPosition, setContextMenuPosition] = useState({ left: 0, top: 0 })
  const [renameTarget, setRenameTarget] = useState<SessionActionTarget | null>(null)
  const [query, setQuery] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const [pinnedWorkspacePaths, setPinnedWorkspacePaths] = useState<ReadonlySet<string>>(
    () => readPinnedIds(sidebarPinStorage(), pinnedWorkspacesKey, maxPinnedWorkspaces),
  )
  const [pinnedSessionPaths, setPinnedSessionPaths] = useState<ReadonlySet<string>>(
    () => readPinnedIds(sidebarPinStorage(), pinnedSessionsKey, maxPinnedSessions),
  )
  const [expandedWorkspacePaths, setExpandedWorkspacePaths] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const [sessionExpansionOverrides, setSessionExpansionOverrides] = useState<
    ReadonlyMap<string, boolean>
  >(() => new Map())
  const revealedSelectionIdRef = useRef('')
  const selectedSessionRef = useRef<HTMLButtonElement>(null)
  const collapseButtonRef = useRef<HTMLButtonElement>(null)
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const contextMenuTriggerRef = useRef<HTMLButtonElement>(null)

  const filtering = query.trim().length > 0
  // Pins and search only shape this rendered view; the application list stays untouched.
  const arrangedGroups = useMemo(
    () => pinWorkspaceGroups(groups, pinnedWorkspacePaths, pinnedSessionPaths),
    [groups, pinnedSessionPaths, pinnedWorkspacePaths],
  )
  const visibleGroups = useMemo(
    () => filterWorkspaceGroups(arrangedGroups, query),
    [arrangedGroups, query],
  )

  useEffect(() => {
    selectedSessionRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [arrangedGroups, query, selectedId, expandedWorkspacePaths])

  useEffect(() => {
    writePinnedIds(
      sidebarPinStorage(),
      pinnedWorkspacesKey,
      pinnedWorkspacePaths,
      maxPinnedWorkspaces,
    )
  }, [pinnedWorkspacePaths])

  useEffect(() => {
    writePinnedIds(sidebarPinStorage(), pinnedSessionsKey, pinnedSessionPaths, maxPinnedSessions)
  }, [pinnedSessionPaths])

  useEffect(() => {
    if (mobile && !collapsed) collapseButtonRef.current?.focus()
  }, [collapsed, mobile])

  // A selection made outside the list, such as a shortcut or the restored session, must stay
  // reachable, so the section holding it reveals its full history once.
  useEffect(() => {
    if (!selectedId || selectedId === revealedSelectionIdRef.current) return
    const sessionPath = sessions.find((session) => session.id === selectedId)?.sessionPath
    const group = sessionPath
      ? arrangedGroups.find((candidate) =>
        candidate.sessions.some((row) => row.sessionPath === sessionPath)
      )
      : undefined
    // History may still be loading; the next render resolves the section.
    if (!sessionPath || !group) return
    revealedSelectionIdRef.current = selectedId
    const index = rootSessionIndex(group.sessionTree, sessionPath)
    if (index < 0 || index < visibleWorkspaceSessionCount) return
    setExpandedWorkspacePaths((current) =>
      current.has(group.path) ? current : new Set(current).add(group.path)
    )
  }, [arrangedGroups, selectedId, sessions])

  useLayoutEffect(() => {
    if (!contextMenu || !contextMenuRef.current) return
    const { width: menuWidth, height: menuHeight } = contextMenuRef.current.getBoundingClientRect()
    const left = Math.min(
      Math.max(8, contextMenu.x),
      Math.max(8, window.innerWidth - menuWidth - 8),
    )
    const top = Math.min(
      Math.max(8, contextMenu.y),
      Math.max(8, window.innerHeight - menuHeight - 8),
    )
    setContextMenuPosition({ left, top })
  }, [contextMenu])

  useEffect(() => {
    if (!contextMenu) return
    const dismissOnPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || !contextMenuRef.current?.contains(event.target)) {
        setContextMenu(null)
      }
    }
    const dismissOnKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setContextMenu(null)
      contextMenuTriggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', dismissOnPointerDown)
    document.addEventListener('keydown', dismissOnKeyDown)
    return () => {
      document.removeEventListener('pointerdown', dismissOnPointerDown)
      document.removeEventListener('keydown', dismissOnKeyDown)
    }
  }, [contextMenu])

  function dismissContextMenu(): void {
    setContextMenu(null)
    contextMenuTriggerRef.current?.focus()
  }

  function openContextMenu(
    target: SessionActionTarget,
    event: ReactMouseEvent<HTMLButtonElement>,
  ): void {
    event.preventDefault()
    contextMenuTriggerRef.current = event.currentTarget
    setContextMenu({ target, x: event.clientX, y: event.clientY })
  }

  function openContextMenuFromButton(
    target: SessionActionTarget,
    event: ReactMouseEvent<HTMLButtonElement>,
  ): void {
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    contextMenuTriggerRef.current = event.currentTarget
    setContextMenu({ target, x: Math.max(8, rect.right - 190), y: rect.bottom + 4 })
  }

  function openContextMenuFromKeyboard(
    target: SessionActionTarget,
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ): void {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
    event.preventDefault()
    contextMenuTriggerRef.current = event.currentTarget
    const rect = event.currentTarget.getBoundingClientRect()
    setContextMenu({ target, x: rect.left, y: rect.bottom })
  }

  function startRename(): void {
    if (!contextMenu) return
    const { target } = contextMenu
    dismissContextMenu()
    setRenameTarget(target)
  }

  function dismissRename(): void {
    setRenameTarget(null)
    contextMenuTriggerRef.current?.focus()
  }

  async function closeTarget(): Promise<void> {
    const sessionId = contextMenu?.target.sessionId
    dismissContextMenu()
    if (!sessionId) return
    try {
      await onCloseSession(sessionId)
    } catch (cause) {
      onError(cause)
    }
  }

  async function reloadTarget(): Promise<void> {
    const sessionId = contextMenu?.target.sessionId
    dismissContextMenu()
    if (!sessionId) return
    try {
      await onReloadSession(sessionId)
    } catch (cause) {
      onError(cause)
    }
  }

  function openRow(row: RecentSession): void {
    setOpeningSessionPath(row.sessionPath)
    void onOpenSession(row).then(onMobileClose).catch(onError).finally(() =>
      setOpeningSessionPath((current) => current === row.sessionPath ? '' : current)
    )
  }

  function clearSearch(): void {
    setQuery('')
  }

  function handleSidebarKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Escape' || !query || contextMenu || renameTarget) return
    if (event.defaultPrevented) return
    event.preventDefault()
    clearSearch()
  }

  function toggleWorkspacePin(path: string, name: string): void {
    const pinned = pinnedWorkspacePaths.has(path)
    setPinnedWorkspacePaths((current) => togglePinnedId(current, path, maxPinnedWorkspaces))
    setAnnouncement(`${pinned ? 'Unpinned' : 'Pinned'} workspace ${name}`)
  }

  function toggleTargetSessionPin(): void {
    const target = contextMenu?.target
    const sessionPath = target?.sessionPath
    if (!target || !sessionPath) return
    const pinned = pinnedSessionPaths.has(sessionPath)
    dismissContextMenu()
    setPinnedSessionPaths((current) => togglePinnedId(current, sessionPath, maxPinnedSessions))
    setAnnouncement(`${pinned ? 'Unpinned' : 'Pinned'} session ${target.name}`)
  }

  async function createInWorkspace(path: string): Promise<void> {
    setCreatingInPath(path)
    try {
      await onCreateInWorkspace(path)
      onMobileClose()
    } catch (cause) {
      onError(cause)
    } finally {
      setCreatingInPath('')
    }
  }

  function toggleWorkspace(path: string): void {
    // Collapsing a section drops its extra rows, so reopening it starts from the default step.
    if (!collapsedWorkspacePaths.has(path)) {
      setExpandedWorkspacePaths((current) => {
        if (!current.has(path)) return current
        const next = new Set(current)
        next.delete(path)
        return next
      })
    }
    onToggleWorkspaceCollapsed(path)
  }

  function toggleWorkspaceExpanded(path: string): void {
    setExpandedWorkspacePaths((current) => {
      const next = new Set(current)
      if (!next.delete(path)) next.add(path)
      return next
    })
  }

  function toggleSessionChildren(path: string, currentlyExpanded: boolean): void {
    setSessionExpansionOverrides((current) => {
      const next = new Map(current)
      next.set(path, !currentlyExpanded)
      return next
    })
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const handle = event.currentTarget
    const initialX = event.clientX
    const initialWidth = width
    handle.setPointerCapture(event.pointerId)

    const resize = (moveEvent: PointerEvent): void =>
      onResize(initialWidth + moveEvent.clientX - initialX)
    const stop = (): void => {
      handle.removeEventListener('pointermove', resize)
      handle.removeEventListener('pointerup', stop)
      handle.removeEventListener('pointercancel', stop)
      handle.removeEventListener('lostpointercapture', stop)
    }

    handle.addEventListener('pointermove', resize)
    handle.addEventListener('pointerup', stop)
    handle.addEventListener('pointercancel', stop)
    handle.addEventListener('lostpointercapture', stop)
  }

  function resizeWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const adjustment = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0
    if (adjustment) {
      event.preventDefault()
      onResize(width + adjustment)
    }
    if (event.key === 'Home') {
      event.preventDefault()
      onResize(minWorkspaceSidebarWidth)
    }
    if (event.key === 'End') {
      event.preventDefault()
      onResize(maxWorkspaceSidebarWidth)
    }
  }

  const selectedSessionPath = sessions.find((session) => session.id === selectedId)?.sessionPath
  // The row being opened counts as selected: opening a delegated session must not fold its group.
  const revealedSessionPath = followedSessionPath || selectedSessionPath
    || (openingSessionPath || undefined)

  function renderSessionRow(
    recentSession: WorkspaceSessionNode,
    isSubSession = false,
    revealChildren = false,
  ) {
    const pinned = pinnedSessionPaths.has(recentSession.sessionPath)
    const activeSession = sessions.find((session) =>
      session.sessionPath === recentSession.sessionPath && session.status !== 'exited'
    )
    const indicator = sessionIndicator(
      activeSession,
      selectedId,
      compactingSessionIds,
      completedSessionIds,
    ) ?? delegatedSessionIndicator(recentSession)
    // Following a session file marks its row instead of the live session it is nested under.
    const selected = followedSessionPath
      ? followedSessionPath === recentSession.sessionPath
      : activeSession?.id === selectedId
    // Following a nested row resolves immediately, so it never reports itself as opening.
    const sessionLabel = openingSessionPath === recentSession.sessionPath && !isSubSession
      ? 'Opening…'
      : recentSession.name
    const actionTarget: SessionActionTarget = {
      cwd: recentSession.cwd,
      name: recentSession.name,
      sessionId: activeSession?.id,
      sessionPath: recentSession.sessionPath,
    }

    // Selecting a delegated session must not fold the group that holds it out of sight.
    // A title search keeps every remaining branch open so matching descendants stay visible.
    const childrenExpanded = revealChildren
      || (sessionExpansionOverrides.get(recentSession.sessionPath)
        ?? (revealedSessionPath !== undefined
          && sessionTreeContains(recentSession, revealedSessionPath)))
    const childrenCollapsed = !childrenExpanded
    const childrenId = `sub-sessions-${recentSession.id}`

    return (
      <div className='session-tree-node' key={recentSession.sessionPath}>
        <div className='session-tree-row'>
          <Tooltip
            hint={mobile
              ? 'Use the session actions button to rename, pin, reload, or close it'
              : 'Right-click to rename, pin, reload, or close the session'}
            label={`${recentSession.name}${pinned ? ' (pinned)' : ''}\n${
              new Date(recentSession.updatedAt).toLocaleString('en-US')
            }`}
          >
            <button
              aria-haspopup='menu'
              className={`session-item${isSubSession ? ' sub-session' : ''}${
                selected ? ' selected' : ''
              }${indicator ? ` ${indicator}` : ''}`}
              disabled={openingSessionPath === recentSession.sessionPath}
              onContextMenu={(event) => openContextMenu(actionTarget, event)}
              onKeyDown={(event) => openContextMenuFromKeyboard(actionTarget, event)}
              onClick={() => openRow(recentSession)}
              ref={selected ? selectedSessionRef : undefined}
              type='button'
            >
              {indicator
                ? <SessionStatusIndicator status={indicator} />
                : <span aria-hidden='true' className='session-dot' />}
              <span className='session-item-copy'>
                <strong>{sessionLabel}</strong>
              </span>
              {pinned && (
                <span aria-hidden='true' className='session-pin-mark'>
                  <PinIcon pinned />
                </span>
              )}
              {pinned && <span className='sidebar-visually-hidden'>Pinned</span>}
              {recentSession.updatedAt > 0 && (
                <time
                  className='session-time'
                  dateTime={new Date(recentSession.updatedAt).toISOString()}
                >
                  {sessionAge(recentSession.updatedAt)}
                </time>
              )}
            </button>
          </Tooltip>
          {mobile && (
            <button
              aria-haspopup='menu'
              aria-label={`Session actions for ${recentSession.name}`}
              className='session-actions-toggle'
              onClick={(event) => openContextMenuFromButton(actionTarget, event)}
              type='button'
            >
              <MoreIcon />
            </button>
          )}
          {recentSession.children.length > 0 && (
            <Tooltip label={`${childrenCollapsed ? 'Expand' : 'Collapse'} sub-sessions`}>
              <button
                aria-controls={childrenId}
                aria-expanded={!childrenCollapsed}
                aria-label={`${
                  childrenCollapsed ? 'Expand' : 'Collapse'
                } sub-sessions of ${recentSession.name}`}
                className='session-tree-toggle'
                onClick={() =>
                  toggleSessionChildren(recentSession.sessionPath, childrenExpanded)}
                type='button'
              >
                <ChevronIcon collapsed={childrenCollapsed} />
              </button>
            </Tooltip>
          )}
        </div>
        {recentSession.children.length > 0 && (
          <div
            aria-label={`Sub-sessions of ${recentSession.name}`}
            className='session-tree-children'
            hidden={childrenCollapsed}
            id={childrenId}
            role='group'
          >
            {recentSession.children.map((child) => renderSessionRow(child, true, revealChildren))}
          </div>
        )}
      </div>
    )
  }

  const contextMenuSessionPath = contextMenu?.target.sessionPath

  return (
    <aside
      aria-label='Session sidebar'
      className={`sidebar${collapsed ? ' collapsed' : ''}${mobile ? ' mobile-drawer' : ''}`}
      id='session-sidebar'
      inert={mobile && collapsed}
      onKeyDown={handleSidebarKeyDown}
    >
      <div className='sidebar-rail'>
        <Tooltip label='Expand session sidebar'>
          <button
            aria-expanded={false}
            aria-label='Expand session sidebar'
            className='sidebar-toggle'
            onClick={onToggleCollapsed}
            type='button'
          >
            <SidebarToggleIcon collapsed />
          </button>
        </Tooltip>
      </div>
      <div
        aria-label='Resize session sidebar'
        aria-orientation='vertical'
        aria-valuemax={maxWorkspaceSidebarWidth}
        aria-valuemin={minWorkspaceSidebarWidth}
        aria-valuenow={width}
        className='sidebar-resize-handle'
        onKeyDown={resizeWithKeyboard}
        onPointerDown={startResize}
        role='separator'
        tabIndex={0}
      />
      <div className='brand'>
        <span className='brand-mark'>π</span>
        <strong className='brand-name'>Pi Livecraft</strong>
        <Tooltip label={mobile ? 'Close session sidebar' : 'Collapse session sidebar'}>
          <button
            aria-expanded={true}
            aria-label={mobile ? 'Close session sidebar' : 'Collapse session sidebar'}
            className='sidebar-toggle'
            onClick={mobile ? onMobileClose : onToggleCollapsed}
            ref={collapseButtonRef}
            type='button'
          >
            <SidebarToggleIcon collapsed={false} />
          </button>
        </Tooltip>
      </div>
      <div className='sidebar-controls'>
        <button
          className='new-session'
          onClick={() => {
            onMobileClose()
            onNewSession()
          }}
          type='button'
        >
          <PlusIcon />
          <span>New session</span>
        </button>
        {groups.length > 0 && (
          <div className='workspace-search' role='search'>
            <SearchIcon />
            <input
              aria-label='Search workspaces and sessions'
              className='workspace-search-input'
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !query) return
                event.preventDefault()
                clearSearch()
              }}
              placeholder='Search…'
              type='text'
              value={query}
            />
            {query && (
              <Tooltip label='Clear search'>
                <button
                  aria-label='Clear search'
                  className='workspace-search-clear'
                  onClick={clearSearch}
                  type='button'
                >
                  ✕
                </button>
              </Tooltip>
            )}
          </div>
        )}
      </div>
      <nav className='workspace-sections' aria-label='Workspaces and their Pi sessions'>
        {groups.length > 0 && <p className='workspace-list-heading'>Projects</p>}
        {isRefreshing && groups.length === 0 && (
          <p className='session-list-loading' role='status'>Loading sessions…</p>
        )}
        {visibleGroups.map((group, index) => {
          const {
            collapsed: groupCollapsed,
            expanded,
            hiddenSessionCount,
            revealChildren,
            visibleSessions,
          } = workspaceSectionView(group, collapsedWorkspacePaths, expandedWorkspacePaths)
          const pinnedWorkspace = pinnedWorkspacePaths.has(group.path)
          const listId = `workspace-section-${index}`
          return (
            <section className='workspace-section' key={group.path}>
              <div className='workspace-section-header'>
                <Tooltip label={group.path}>
                  <button
                    aria-controls={listId}
                    aria-expanded={!groupCollapsed}
                    className='workspace-section-toggle'
                    onClick={() => toggleWorkspace(group.path)}
                    type='button'
                  >
                    <FolderIcon collapsed={groupCollapsed} />
                    <span className='workspace-section-name'>{group.name}</span>
                    <span className='workspace-section-count'>{group.sessions.length}</span>
                  </button>
                </Tooltip>
                <Tooltip label={pinnedWorkspace ? 'Unpin workspace' : 'Pin workspace'}>
                  <button
                    aria-label={`${pinnedWorkspace ? 'Unpin' : 'Pin'} workspace ${group.name}`}
                    aria-pressed={pinnedWorkspace}
                    className='workspace-section-pin'
                    onClick={() => toggleWorkspacePin(group.path, group.name)}
                    type='button'
                  >
                    <PinIcon pinned={pinnedWorkspace} />
                  </button>
                </Tooltip>
                <Tooltip label={`New session in ${group.name}`}>
                  <button
                    aria-label={`New session in ${group.name}`}
                    className='workspace-section-new'
                    disabled={creatingInPath === group.path}
                    onClick={() => void createInWorkspace(group.path)}
                    type='button'
                  >
                    {creatingInPath === group.path ? '…' : <PlusIcon />}
                  </button>
                </Tooltip>
              </div>
              {!groupCollapsed && (
                <div className='session-list' id={listId}>
                  {visibleSessions.map((session) =>
                    renderSessionRow(session, false, revealChildren)
                  )}
                  {hiddenSessionCount > 0 && (
                    <button
                      aria-controls={listId}
                      aria-expanded={expanded}
                      className='session-list-more'
                      onClick={() => toggleWorkspaceExpanded(group.path)}
                      type='button'
                    >
                      {expanded ? 'Show less' : `Show ${hiddenSessionCount} more`}
                    </button>
                  )}
                  {group.sessions.length === 0 && (
                    <p className='workspace-section-empty'>No saved sessions yet.</p>
                  )}
                </div>
              )}
            </section>
          )
        })}
        {groups.length === 0 && !isRefreshing && (
          <p className='empty-sidebar'>
            No workspaces yet. Start a session to open one.
          </p>
        )}
        {filtering && visibleGroups.length === 0 && (
          <p className='empty-sidebar' role='status'>
            No workspace or session matches “{query.trim()}”.
          </p>
        )}
      </nav>
      <p aria-live='polite' className='sidebar-visually-hidden' role='status'>{announcement}</p>
      <div className='sidebar-footer'>
        <Tooltip label='Settings'>
          <button
            aria-label='Open settings'
            className='settings-button'
            onClick={() => {
              onMobileClose()
              onOpenSettings()
            }}
            type='button'
          >
            <SettingsIcon />
            <span>Settings</span>
          </button>
        </Tooltip>
        <Tooltip label='Open command palette'>
          <button
            type='button'
            aria-label='Open command palette'
            className='settings-button'
            onClick={() => {
              onMobileClose()
              onOpenPalette()
            }}
          >
            <svg
              aria-hidden='true'
              viewBox='0 0 24 24'
              fill='none'
              stroke='currentColor'
              strokeWidth='1.8'
              strokeLinecap='round'
              strokeLinejoin='round'
            >
              <rect x='2' y='4' width='20' height='16' rx='3' />
              <path d='m6 9 3 3-3 3m6 0h5' />
            </svg>
          </button>
        </Tooltip>
      </div>
      {contextMenu && (
        <div
          aria-label='Session actions'
          className='session-context-menu'
          ref={contextMenuRef}
          role='menu'
          style={{ left: contextMenuPosition.left, top: contextMenuPosition.top }}
        >
          <button autoFocus onClick={startRename} role='menuitem' type='button'>
            Rename…
          </button>
          {contextMenuSessionPath && (
            <button onClick={toggleTargetSessionPin} role='menuitem' type='button'>
              {pinnedSessionPaths
                  .has(contextMenuSessionPath)
                ? 'Unpin session'
                : 'Pin session'}
            </button>
          )}
          {contextMenu.target.sessionId && (
            <button onClick={() => void reloadTarget()} role='menuitem' type='button'>
              Reload session
            </button>
          )}
          {contextMenuSessionPath && contextMenu.target.sessionId && (
            <button
              className='danger'
              onClick={() => void closeTarget()}
              role='menuitem'
              type='button'
            >
              Close session
            </button>
          )}
        </div>
      )}
      {renameTarget && (
        <SessionRenameDialog
          initialName={renameTarget.name}
          key={renameTarget.sessionPath ?? renameTarget.sessionId ?? renameTarget.name}
          onClose={dismissRename}
          onConfirm={(name) => onRenameSession(renameTarget, name)}
        />
      )}
    </aside>
  )
})

function rootSessionIndex(
  roots: readonly WorkspaceSessionNode[],
  sessionPath: string,
): number {
  return roots.findIndex((node) => sessionTreeContains(node, sessionPath))
}

/** Compact age label kept secondary beside the session name. */
function sessionAge(updatedAt: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - updatedAt) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h`
  const days = Math.floor(hours / 24)
  return `${days} d`
}

function SidebarToggleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='16'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.75'
      viewBox='0 0 24 24'
      width='16'
    >
      <path d='M3 3v18' />
      <path d={collapsed ? 'm9 6 6 6-6 6' : 'm15 6-6 6 6 6'} />
    </svg>
  )
}

function PinIcon({ pinned }: { pinned: boolean }) {
  return (
    <svg
      aria-hidden='true'
      fill={pinned ? 'currentColor' : 'none'}
      height='14'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.75'
      viewBox='0 0 24 24'
      width='14'
    >
      <path d='M12 17v5' fill='none' />
      <path d='M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.7l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 1 1 0 0 0 0-2H8a1 1 0 0 0 0 2 1 1 0 0 1 1 1z' />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='14'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.75'
      viewBox='0 0 24 24'
      width='14'
    >
      <circle cx='11' cy='11' r='7' />
      <path d='m20 20-3.5-3.5' />
    </svg>
  )
}

function FolderIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='16'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.75'
      viewBox='0 0 24 24'
      width='16'
    >
      <path
        d={collapsed
          ? 'M3 7Q3 5 5 5H10L12 7H19Q21 7 21 9V17Q21 19 19 19H5Q3 19 3 17Z'
          : 'M3 7Q3 5 5 5H10L12 7H19Q21 7 21 9V17Q21 19 19 19H5Q3 19 3 17ZM3 10H21'}
      />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='15'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.75'
      viewBox='0 0 24 24'
      width='15'
    >
      <path d='M5 12h14M12 5v14' />
    </svg>
  )
}

function ChevronIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      aria-hidden='true'
      data-collapsed={collapsed}
      fill='none'
      height='14'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.75'
      viewBox='0 0 24 24'
      width='14'
    >
      <path d='m6 9 6 6 6-6' />
    </svg>
  )
}

function MoreIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='currentColor'
      height='15'
      viewBox='0 0 24 24'
      width='15'
    >
      <circle cx='5' cy='12' r='1.8' />
      <circle cx='12' cy='12' r='1.8' />
      <circle cx='19' cy='12' r='1.8' />
    </svg>
  )
}

function SettingsIcon() {
  return (
    <svg
      aria-hidden='true'
      fill='none'
      height='16'
      stroke='currentColor'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.5'
      viewBox='0 0 24 24'
      width='16'
    >
      <path d='M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z' />
      <path d='m19.4 15 .1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.9 1.9 0 0 0-3.2 1.3v.2a2 2 0 1 1-4 0v-.2a1.9 1.9 0 0 0-3.2-1.3l.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.9 1.9 0 0 0 2.2 12a1.9 1.9 0 0 0 1.2-3.2l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.9 1.9 0 0 0 3.2-1.3v-.2a2 2 0 1 1 4 0v.2a1.9 1.9 0 0 0 3.2 1.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.9 1.9 0 0 0 20.8 12a1.9 1.9 0 0 0-1.4 3Z' />
    </svg>
  )
}
