import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  lazy,
  Suspense,
  type CSSProperties,
} from 'react'
import './App.css'
import {
  commitChanges,
  discardChanges,
  downloadTranscriptionModel,
  fetchTranscriptionStatus,
  getGitFileDiff,
  getGitSnapshot,
  getQuotas,
  improvePrompt,
  listWorkspaceEntries,
  openExplorer,
  openTerminal,
  pushCommits,
  refreshQuotas,
  resetGitCommit,
  restartManager,
  revertGitCommit,
  savePrompt,
  sendPiCommand,
  subscribeManagerEvents,
  transcribeRecording,
  type TranscriptionStatus,
} from './api.ts'
import { quotaRefreshAllowed } from '../shared/quota-refresh.ts'
import type {
  GitSnapshot,
  JsonObject,
  ManagerRuntimeStatus,
  QuotaSnapshot,
  RecentSession,
  SessionSummary,
} from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'
import { Composer } from './features/composer/Composer.tsx'
import { GoalBanner } from './features/composer/GoalBanner.tsx'
import { goalCommandAvailable, goalSummary } from './features/composer/goal-mode.ts'
import {
  clearQueuedPrompt,
  promptDelivery,
  type MessageBehavior,
} from './features/composer/composer-utils.ts'
import type { PendingPrompt } from './features/conversation/message-reconciliation.ts'
import { DictationSetupDialog } from './features/composer/DictationSetupDialog.tsx'
import {
  readDictationPreferences,
  writeDictationPreferences,
  type DictationPreferences,
} from './features/composer/composer-dictation.ts'
import { PlanPanel } from './features/plan/PlanPanel.tsx'
import {
  setBaseFavicon,
  setTabAttention,
  tabUnwatched,
} from './features/notifications/tab-attention.ts'
import { watchMobileUpdates } from './features/notifications/mobile-update.ts'
import { DiagnosticNotice, StartupDiagnostic } from './features/notifications/StartupDiagnostic.tsx'
import { performanceReport } from './features/notifications/performance-report.ts'
import { ToastStack, type Toast } from './features/notifications/ToastStack.tsx'
import { sessionActivity, type PiConnection } from './features/conversation/activity.ts'
import { PromptQueue } from './features/composer/PromptQueue.tsx'
import { LiveConversation } from './features/conversation/Conversation.tsx'
import { ConversationHeader } from './features/conversation/ConversationHeader.tsx'
import {
  conversationViewDetails,
  type ConversationView,
} from './features/conversation/conversation-view.ts'
import { SessionTranscriptPane } from './features/conversation/SessionTranscriptPane.tsx'
import { useConversationRuntime } from './features/conversation/useConversationRuntime.ts'
import { AskUserQuestionDialog, ExtensionDialog } from './features/dialogs/Dialogs.tsx'
import {
  isAgentSelector,
  isAskUserQuestionDialog,
  isBlockingDialog,
  type UiDialog,
} from './features/dialogs/dialog-protocol.ts'
import {
  clampRightSidebarWidth,
  isRightWidget,
  readRightSidebarWidth,
  type RightWidget,
} from './features/right-sidebar/right-sidebar.ts'
import { RightSidebar } from './features/right-sidebar/RightSidebar.tsx'
import { quotaProviderForModel } from './features/quotas/quota-display.ts'
import { hasUnseenCompletion, sessionIndicator } from './features/workspace/session-indicator.ts'
import { MobileNavBar } from './features/workspace/MobileNavBar.tsx'
import { useMobileNavigation } from './features/workspace/mobile-navigation.ts'
import { NewSessionDialog } from './features/workspace/NewSessionDialog.tsx'
import { useWorkspaceSessions } from './features/workspace/useWorkspaceSessions.ts'
import { WorkspaceSidebar } from './features/workspace/WorkspaceSidebar.tsx'
import { SessionFinder } from './features/workspace/SessionFinder.tsx'
import { sessionEntries } from './features/workspace/session-finder.ts'
import { useSessionTrail } from './features/workspace/session-navigation.ts'
import { readLayout, saveLayout } from './features/workspace/layout-profile.ts'
import {
  clampWorkspaceSidebarWidth,
  readWorkspaceSidebarCollapsed,
  readWorkspaceSidebarWidth,
} from './features/workspace/workspace-sidebar.ts'
import { CommandPalette, type PaletteCommand } from './features/commands/CommandPalette.tsx'
import {
  commandDefinitions,
  defaultShortcuts,
  lastAssistantText,
  migrateLegacyShortcut,
  restoreShortcuts,
  rightWidgetFromCommand,
  shortcutFromEvent,
  type CommandId,
} from './features/commands/command-registry.ts'
import { SettingsPanel } from './features/settings/SettingsPanel.tsx'
import { themeFaviconHref } from './features/settings/theme-favicon.ts'
import { ManagerRuntimeNotice } from './features/manager/ManagerRuntimeNotice.tsx'
import {
  allThemes,
  applyThemePalette,
  deleteTheme,
  duplicateTheme,
  persistThemePreferences,
  readThemePreferences,
  renameTheme,
  resetTheme,
  resolveActiveTheme,
  setActiveTheme,
  shadowForMode,
  updateThemeColor,
  type ThemeVariable,
} from './features/settings/themes.ts'
import {
  analyzeSession,
  type SessionAnalysisTarget,
} from './features/session-analysis/session-analysis.ts'
import './features/commands/commands.css'

const UsageDialog = lazy(async () => ({
  default: (await import('./features/usage/UsageDialog.tsx')).UsageDialog,
}))
const emptyAgentOptions: string[] = []

const gitRefreshDelayMs = 250
/** Tools whose run creates a delegated Pi session in process, outside the manager. */
const delegatedSessionToolNames = new Set(['delegate'])
/**
 * Rescan delays after a delegation starts: Pi loads its extensions and models before the
 * delegated session file exists, so one attempt would race that setup.
 */
const delegatedSessionRefreshDelaysMs = [1_500, 5_000]
const managerUnavailableMessage = 'Pi manager is unavailable'
const managerUnavailableToastDelayMs = 1_000
const diagnoseStartup = new URLSearchParams(window.location.search).get('diagnostic') === '1'

function nextConversationView(current: ConversationView): ConversationView {
  if (current === 'simple') return 'semi-detailed'
  if (current === 'semi-detailed') return 'detailed'
  return 'simple'
}

/** Orchestrates workspace state, Pi events, and UI panels. */
function App() {
  // Workspace and sessions
  const [compactingSessionIds, setCompactingSessionIds] = useState<ReadonlySet<string>>(new Set())
  const [goalArmedSessionIds, setGoalArmedSessionIds] = useState<ReadonlySet<string>>(new Set())

  // Conversation and Pi lifecycle
  const [piConnection, setPiConnection] = useState<PiConnection>('connecting')
  const [managerRuntimeStatus, setManagerRuntimeStatus] = useState<ManagerRuntimeStatus>({
    state: 'disconnected',
    canRestart: false,
  })
  const [conversationView, setConversationView] = useState<ConversationView>(readConversationView)
  const [hasLayout, setHasLayout] = useState(false)
  const [finder, setFinder] = useState<'find-session' | 'session-activity' | null>(null)
  const [focusMode, setFocusMode] = useState(false)

  // Dialogs and notifications
  const [agentOptions, setAgentOptions] = useState<Record<string, string[]>>({})
  const [agentBusy, setAgentBusy] = useState<Record<string, boolean>>({})
  const [agentOptionsLoading, setAgentOptionsLoading] = useState<Record<string, boolean>>({})
  const agentOptionsLoadingRef = useRef(agentOptionsLoading)
  useEffect(() => {
    agentOptionsLoadingRef.current = agentOptionsLoading
  }, [agentOptionsLoading])
  const [dialog, setDialog] = useState<UiDialog | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])

  // Workspace tools and sidebars
  const { mobile, panel, setPanel, closePanel } = useMobileNavigation()
  const [workspaceSidebarWidth, setWorkspaceSidebarWidth] = useState(() =>
    readWorkspaceSidebarWidth(window.localStorage.getItem('pi-livecraft.workspace-sidebar-width'))
  )
  const [workspaceSidebarCollapsed, setWorkspaceSidebarCollapsed] = useState(() =>
    readWorkspaceSidebarCollapsed(
      window.localStorage.getItem('pi-livecraft.workspace-sidebar-collapsed'),
    )
  )
  const [gitSnapshot, setGitSnapshot] = useState<GitSnapshot | null>(null)
  const [quotas, setQuotas] = useState<QuotaSnapshot | null>(null)
  const [openWidgets, setOpenWidgets] = useState<RightWidget[]>(readRightWidgets)
  const [rightSidebarWidth, setRightSidebarWidth] = useState(() =>
    readRightSidebarWidth(
      window.localStorage.getItem('pi-livecraft.right-sidebar-width') ?? window
        .localStorage
        .getItem('pi-livecraft.git-sidebar-width'),
    )
  )

  // Preferences and commands
  const [themePreferences, setThemePreferences] = useState(() => readThemePreferences())
  const activeTheme = useMemo(() => resolveActiveTheme(themePreferences), [themePreferences])
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [usageOpen, setUsageOpen] = useState(false)
  const [diagnostic, setDiagnostic] = useState('')

  // Transient UI requests and measurements
  type LoadingPhase = 'hidden' | 'entering' | 'visible' | 'exiting'
  const [loadingPhase, setLoadingPhase] = useState<LoadingPhase>('hidden')
  const [requestedSelect, setRequestedSelect] = useState<'agent' | 'model' | 'thinking' | null>(
    null,
  )
  const [submitRequest, setSubmitRequest] = useState(0)
  const [focusComposerRequest, setFocusComposerRequest] = useState(0)
  const [composerDraftRequest, setComposerDraftRequest] = useState<
    { id: string; message: string; sessionId: string; behavior?: PendingPrompt['behavior'] }
  >()
  const [canRecallPrompt, setCanRecallPrompt] = useState(false)
  const [clearingQueue, setClearingQueue] = useState(false)
  const [scrollToBottomRequest, setScrollToBottomRequest] = useState(0)
  const [conversationNavigation, setConversationNavigation] = useState<
    { id: number; sessionId: string; target: SessionAnalysisTarget }
  >()
  /** Delegated session followed from its file instead of an opened Pi session. */
  const [followedSession, setFollowedSession] = useState<RecentSession | null>(null)
  const [shortcuts, setShortcuts] = useState(() => readShortcuts())
  const [terminalCommand, setTerminalCommand] = useState(() => readTerminalCommand())
  const [dictation, setDictation] = useState(() => readDictationPreferences())
  const [transcriptionStatus, setTranscriptionStatus] = useState<TranscriptionStatus | null>(null)
  const [dictationSetupOpen, setDictationSetupOpen] = useState(false)

  /** Re-reads the local dictation prerequisites; the setup dialog uses it to confirm an install. */
  const refreshTranscriptionStatus = useCallback(async () => {
    setTranscriptionStatus(await fetchTranscriptionStatus())
  }, [])

  // Prerequisites only change when the user installs whisper.cpp or downloads a model.
  useEffect(() => {
    void refreshTranscriptionStatus().catch(() => setTranscriptionStatus(null))
  }, [refreshTranscriptionStatus])

  /** Downloads one whisper.cpp model; the setup dialog refreshes the status afterwards. */
  const handleDownloadModel = useCallback(async (size: string) => {
    if (size !== 'tiny' && size !== 'base' && size !== 'small') {
      throw new Error(`Unknown model size: ${size}`)
    }
    await downloadTranscriptionModel(size)
  }, [])

  // Workspace and session synchronization
  const selectedIdRef = useRef(window.localStorage.getItem('pi-livecraft.selected-session') ?? '')
  const replayPiEventRef = useRef<
    (sessionId: string, event: JsonObject, sequence?: number) => void
  >(() => undefined)
  const replayPiEvent = useCallback(
    (sessionId: string, event: JsonObject, sequence?: number): void => {
      replayPiEventRef.current(sessionId, event, sequence)
    },
    [],
  )

  // UI and capability synchronization
  const loadingTimerRef = useRef<number>(0)
  const gitRefreshVersionRef = useRef(0)
  const gitRefreshTimerRef = useRef<number | undefined>(undefined)
  const delegatedSessionRefreshTimersRef = useRef(new Set<number>())
  const unrevealedDelegatedSessionsRef = useRef(new Set<string>())
  const agentResponsesSentRef = useRef(new Set<string>())

  // Conversation timing and quotas
  const quotaAutoRefreshAtRef = useRef(new Map<string, number>())
  const quotaReadVersion = useRef(0)
  const quotasRef = useRef(quotas)
  quotasRef.current = quotas

  const dismissingRef = useRef(new Set<string>())
  const pendingManagerUnavailableToastsRef = useRef(new Map<string, number>())

  // Notifications
  useEffect(() =>
    watchMobileUpdates(apply => {
      const update: Toast = {
        id: crypto.randomUUID(),
        kind: 'notice',
        sessionId: null,
        message: 'Livecraft update available',
        action: { label: 'Reload', run: apply },
      }
      setToasts(current => [...current.filter(toast => !toast.action), update])
    }), [])

  /** Marks a toast as dismissing, then removes it after the exit animation. */
  const startDismissal = useCallback((id: string) => {
    if (dismissingRef.current.has(id)) return
    dismissingRef.current.add(id)
    setToasts((current) =>
      current.map((toast) => toast.id === id ? { ...toast, dismissing: true } : toast)
    )
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id))
      dismissingRef.current.delete(id)
    }, 160)
  }, [])

  const showToast = useCallback(
    (kind: Toast['kind'], message: string, sessionId: string | null = selectedIdRef.current) => {
      const toast = { id: crypto.randomUUID(), kind, message, sessionId }
      const publish = () => {
        pendingManagerUnavailableToastsRef.current.delete(toast.id)
        setToasts((current) => [...current, toast])
        window.setTimeout(
          () => startDismissal(toast.id),
          kind === 'error' ? 5000 : 3000,
        )
      }
      if (kind === 'error' && message === managerUnavailableMessage) {
        const timer = window.setTimeout(publish, managerUnavailableToastDelayMs)
        pendingManagerUnavailableToastsRef.current.set(toast.id, timer)
        return
      }
      publish()
    },
    [startDismissal],
  )
  const clearManagerUnavailableToasts = useCallback(() => {
    for (const timer of pendingManagerUnavailableToastsRef.current.values()) {
      window.clearTimeout(timer)
    }
    pendingManagerUnavailableToastsRef.current.clear()
    setToasts((current) => current.filter((toast) => toast.message !== managerUnavailableMessage))
  }, [])
  useEffect(() => () => {
    for (const timer of pendingManagerUnavailableToastsRef.current.values()) {
      window.clearTimeout(timer)
    }
  }, [])

  /** Removes a toast after explicit dismissal or automatic timeout. */
  const dismissToast = useCallback((id: string) => startDismissal(id), [startDismissal])

  /** Restores visible dialogs and resolves stale agent selectors that block manager restart. */
  const handleSessionsRefreshed = useCallback((nextSessions: SessionSummary[]): void => {
    // Restore user-facing dialogs (excludes agent selectors which are handled silently)
    const pending = nextSessions
      .flatMap((session) =>
        session.pendingUi.map((request) => ({ sessionId: session.id, request }))
      )
      .find(({ request }) => !isAgentSelector(request))
    setDialog((current) =>
      pending
        ?? (current && nextSessions.some(({ id }) => id === current.sessionId) ? current : null)
    )
    // Only pending selectors need deduplication across successive session refreshes.
    const pendingSelectors = new Set<string>()
    for (const session of nextSessions) {
      for (const request of session.pendingUi) {
        if (!isAgentSelector(request)) continue
        const key = `${session.id}:${request.id}`
        pendingSelectors.add(key)
        if (agentResponsesSentRef.current.has(key)) continue
        agentResponsesSentRef.current.add(key)
        void sendPiCommand(session.id, {
          type: 'extension_ui_response',
          id: request.id,
          cancelled: true,
        })
          .catch((cause) => {
            agentResponsesSentRef.current.delete(key)
            showToast('error', messageOf(cause))
          })
      }
    }
    for (const key of agentResponsesSentRef.current) {
      if (!pendingSelectors.has(key)) agentResponsesSentRef.current.delete(key)
    }
    const now = Date.now()
    for (const [id, lastRefresh] of quotaAutoRefreshAtRef.current) {
      if (quotaRefreshAllowed(lastRefresh, true, now)) quotaAutoRefreshAtRef.current.delete(id)
    }
  }, [showToast])
  const handleWorkspaceSelected = useCallback((path: string, initial: boolean): void => {
    setGitSnapshot(null)
    const layout = readLayout(window.localStorage, path)
    setHasLayout(!!layout)
    setConversationView(layout?.view ?? readConversationView())
    if (layout || !initial) setOpenWidgets(layout?.widgets ?? [])
    setFocusMode(false)
  }, [])
  const handleSessionDraft = useCallback((sessionId: string, message: string): void => {
    setComposerDraftRequest({ id: crypto.randomUUID(), message, sessionId })
  }, [])
  const handleInitialMessageSent = useCallback(
    (): void => setScrollToBottomRequest((current) => current + 1),
    [],
  )
  const handleWorkspaceError = useCallback(
    (cause: unknown): void => showToast('error', messageOf(cause)),
    [showToast],
  )
  const {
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
  } = useWorkspaceSessions({
    onDraftMessage: handleSessionDraft,
    onError: handleWorkspaceError,
    onInitialMessageSent: handleInitialMessageSent,
    onSessionsRefreshed: handleSessionsRefreshed,
    onWorkspaceSelected: handleWorkspaceSelected,
  })
  selectedIdRef.current = selectedId

  /**
   * Opens a sidebar row, except a delegated session.
   *
   * A delegated session is written by the process that started the delegation,
   * so opening it would attach a second Pi client to a live file. It is followed
   * read-only until the user asks to open it from the banner.
   */
  const handleOpenSessionRow = useCallback(
    async (row: RecentSession): Promise<void> => {
      const live = sessions.some((session) =>
        session.sessionPath === row.sessionPath && session.status !== 'exited'
      )
      if (live || !row.parentSessionPath) {
        setFollowedSession(null)
        await openSessionRow(row)
        return
      }
      setFollowedSession(row)
    },
    [openSessionRow, sessions],
  )
  const handleCreateInWorkspace = useCallback(
    (path: string) => createSessionInWorkspace(path).then(() => undefined),
    [createSessionInWorkspace],
  )
  const openNewSession = useCallback(() => setNewSessionDialogOpen(true), [setNewSessionDialogOpen])
  const openSettings = useCallback(() => setSettingsOpen(true), [])
  const handleOpenFollowedSession = useCallback((row: RecentSession): void => {
    setFollowedSession(null)
    void openSessionRow(row).catch((cause) => showToast('error', messageOf(cause)))
  }, [openSessionRow, showToast])

  // Selecting a session any other way leaves the followed file.
  useEffect(() => setFollowedSession(null), [selectedId])

  const trail = useSessionTrail(
    followedSession?.sessionPath ?? sessions.find(s => s.id === selectedId)?.sessionPath ?? '',
    groups,
    handleOpenSessionRow,
  )

  // Browser tab attention
  /** Whether the session on screen settled while nobody was watching the tab. */
  const [hiddenSessionCompleted, setHiddenSessionCompleted] = useState(false)
  /**
   * Badges the favicon while a completed session stays unopened, exactly like the sidebar markers:
   * the session on screen never counts, and completions of sessions that no longer exist are
   * ignored so the badge cannot get stuck.
   */
  const unseenCompletion = hiddenSessionCompleted
    || hasUnseenCompletion(sessions, selectedId, completedSessionIds)
  useEffect(() => setTabAttention(unseenCompletion), [unseenCompletion])
  useEffect(() => {
    if (!hiddenSessionCompleted) return
    /** Clears the badge as soon as the tab is demonstrably watched again. */
    const clearIfWatched = () => {
      if (!tabUnwatched()) setHiddenSessionCompleted(false)
    }
    const clear = () => setHiddenSessionCompleted(false)
    // A settle can be processed right after the tab regained focus, so re-check immediately.
    clearIfWatched()
    document.addEventListener('visibilitychange', clearIfWatched)
    window.addEventListener('focus', clearIfWatched)
    // Any interaction proves presence even when neither browser event ever fires.
    window.addEventListener('pointerdown', clear)
    window.addEventListener('keydown', clear)
    return () => {
      document.removeEventListener('visibilitychange', clearIfWatched)
      window.removeEventListener('focus', clearIfWatched)
      window.removeEventListener('pointerdown', clear)
      window.removeEventListener('keydown', clear)
    }
  }, [hiddenSessionCompleted])

  const {
    activity,
    agentTurnRunning,
    addOptimisticUserMessage,
    addPendingPrompt,
    clearActivity,
    flushLiveUpdates,
    handlePiEvent,
    observedRequestDurations,
    observedToolDurations,
    pendingBash,
    pendingPrompts,
    plan,
    refreshSnapshot,
    runBash,
    removeLiveMessage,
    removePendingPrompt,
    resetEventSequence,
    snapshot,
    snapshotSessionId,
    stream,
  } = useConversationRuntime(selectedId, handleWorkspaceError, replayPiEvent)
  const handleForkConversation = useCallback(async (entryId: string): Promise<boolean> => {
    const response = await sendPiCommand(selectedId, { type: 'fork', entryId })
    const data = isObject(response.data) ? response.data : undefined
    if (data?.cancelled === true) return false
    if (typeof data?.text === 'string') {
      setComposerDraftRequest({
        id: crypto.randomUUID(),
        message: data.text,
        sessionId: selectedId,
      })
    }
    await Promise.all([refreshSnapshot(selectedId), refreshSessions()])
    return true
  }, [refreshSessions, refreshSnapshot, selectedId])

  /** Replaces a session's Pi process, then re-reads the conversation it belongs to. */
  const handleReloadSession = useCallback(async (sessionId: string): Promise<void> => {
    await reloadManagedSession(sessionId)
    if (sessionId === selectedIdRef.current) await refreshSnapshot(sessionId)
  }, [refreshSnapshot, reloadManagedSession])

  const model = isObject(snapshot.state?.model) ? snapshot.state.model : undefined
  const currentQuotaProvider = snapshotSessionId === selectedId
    ? quotaProviderForModel(model?.provider)
    : undefined
  const currentQuotaProviderRef = useRef(currentQuotaProvider)
  currentQuotaProviderRef.current = currentQuotaProvider

  const visibleToasts = toasts.filter((toast) =>
    toast.sessionId === null || toast.sessionId === selectedId
  )

  // Sidebar preferences
  const updateWorkspaceSidebarWidth = useCallback((width: number) => {
    const nextWidth = clampWorkspaceSidebarWidth(width)
    window.localStorage.setItem('pi-livecraft.workspace-sidebar-width', String(nextWidth))
    setWorkspaceSidebarWidth(nextWidth)
  }, [])

  const toggleWorkspaceSidebar = useCallback(() => {
    const nextCollapsed = !workspaceSidebarCollapsed
    window.localStorage.setItem(
      'pi-livecraft.workspace-sidebar-collapsed',
      String(nextCollapsed),
    )
    setWorkspaceSidebarCollapsed(nextCollapsed)
  }, [workspaceSidebarCollapsed])

  const updateRightSidebarWidth = useCallback((width: number) => {
    const nextWidth = clampRightSidebarWidth(width)
    window.localStorage.setItem('pi-livecraft.right-sidebar-width', String(nextWidth))
    setRightSidebarWidth(nextWidth)
  }, [])

  const showWidgets = useCallback((widgets: RightWidget[]) => {
    // Keep the existing single-widget preference: restore the most recently opened section.
    if (!hasLayout)
      window.localStorage.setItem('pi-livecraft.right-sidebar-widget', widgets[0] ?? 'none')
    setOpenWidgets(widgets)
    setFocusMode(false)
  }, [hasLayout])
  const openRightWidget = useCallback((widget: RightWidget) => {
    showWidgets([widget])
    if (mobile) setPanel('widgets')
  }, [mobile, setPanel, showWidgets])

  // Theme preferences
  const selectTheme = useCallback((id: string) => {
    setThemePreferences((current) => setActiveTheme(current, id))
  }, [])

  const duplicateActiveTheme = useCallback(() => {
    setThemePreferences((current) => {
      const source = resolveActiveTheme(current)
      const duplicated = duplicateTheme(current, source.id, `${source.name} custom`)
      const created = duplicated.themes.at(-1)
      return created ? setActiveTheme(duplicated, created.id) : duplicated
    })
  }, [])

  const renameSelectedTheme = useCallback((id: string, name: string) => {
    setThemePreferences((current) => renameTheme(current, id, name))
  }, [])

  const updateSelectedThemeColor = useCallback(
    (id: string, variable: ThemeVariable, color: string) => {
      setThemePreferences((current) => updateThemeColor(current, id, variable, color))
    },
    [],
  )

  const deleteSelectedTheme = useCallback((id: string) => {
    setThemePreferences((current) => deleteTheme(current, id))
  }, [])

  const resetSelectedTheme = useCallback((id: string) => {
    setThemePreferences((current) => resetTheme(current, id))
  }, [])

  useEffect(() => {
    persistThemePreferences(themePreferences)
  }, [themePreferences])

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = activeTheme.mode
    applyThemePalette(root, activeTheme.palette)
    const shadows = shadowForMode(activeTheme.mode)
    root.style.setProperty('--shadow', shadows.shadow)
    root.style.setProperty('--shadow-soft', shadows['shadow-soft'])
    setBaseFavicon(themeFaviconHref(activeTheme.palette))
  }, [activeTheme])

  // Dialogs
  /** Clears an answered request immediately, then reconciles all pending requests with the manager. */
  const closeDialog = useCallback((closedDialog: UiDialog) => {
    const requestId = closedDialog.request.id
    setDialog((current) =>
      current?.sessionId === closedDialog.sessionId && current.request.id === requestId
        ? null
        : current
    )
    if (typeof requestId === 'string') removePendingRequest(closedDialog.sessionId, requestId)
    void refreshSessions()
  }, [refreshSessions, removePendingRequest])

  // Workspace capabilities
  /** Refreshes Git state for the current directory. Throws when requested so callers can handle the error. */
  const refreshGit = useCallback(async (cwd = workspacePath, notifyOnError = false) => {
    if (gitRefreshTimerRef.current !== undefined) {
      window.clearTimeout(gitRefreshTimerRef.current)
      gitRefreshTimerRef.current = undefined
    }
    const version = ++gitRefreshVersionRef.current
    try {
      const nextSnapshot = await getGitSnapshot(cwd)
      if (version === gitRefreshVersionRef.current) setGitSnapshot(nextSnapshot)
    } catch (cause) {
      if (notifyOnError && version === gitRefreshVersionRef.current) throw cause
    }
  }, [workspacePath])
  /** Schedules one Git refresh for a burst of completed tools. */
  const scheduleGitRefresh = useCallback((cwd = workspacePath): void => {
    if (gitRefreshTimerRef.current !== undefined)
      window.clearTimeout(gitRefreshTimerRef.current)
    gitRefreshTimerRef.current = window.setTimeout(() => {
      gitRefreshTimerRef.current = undefined
      void refreshGit(cwd)
    }, gitRefreshDelayMs)
  }, [refreshGit, workspacePath])

  /**
   * Rescans history once per delegated tool call. Pi writes delegated sessions in its own
   * process, so the manager broadcasts no event for them: the delegating call is the only
   * announcement, and its first progress update proves the child session file exists.
   */
  const revealDelegatedSession = useCallback((toolCallId: string): void => {
    if (!unrevealedDelegatedSessionsRef.current.delete(toolCallId)) return
    void refreshSessions()
  }, [refreshSessions])
  /** Arms the rescans that reveal a delegated session whose child file appears after the call started. */
  const scheduleDelegatedSessionReveal = useCallback((toolCallId: string): void => {
    unrevealedDelegatedSessionsRef.current.add(toolCallId)
    for (const delay of delegatedSessionRefreshDelaysMs) {
      const timer = window.setTimeout(() => {
        delegatedSessionRefreshTimersRef.current.delete(timer)
        revealDelegatedSession(toolCallId)
      }, delay)
      delegatedSessionRefreshTimersRef.current.add(timer)
    }
  }, [revealDelegatedSession])

  /** A slow cache read must not replace a newer report with an empty rail. */
  const readQuotas = useCallback(async () => {
    const version = ++quotaReadVersion.current
    const cached = await getQuotas().catch(() => undefined)
    if (version === quotaReadVersion.current && cached) setQuotas(cached)
  }, [])

  /** Refreshes quotas, allowing manual clicks to bypass automatic throttling. */
  const refreshSessionQuotas = useCallback(
    async (sessionId: string, automatic: boolean): Promise<void> => {
      if (!sessionId) throw new Error('An open Pi session is required to refresh quotas.')
      if (automatic) {
        const provider = currentQuotaProviderRef.current
        if (!provider) return
        const lastRefreshAt = Math.max(
          quotasRef
            .current
            ?.[provider]
            .updatedAt ?? 0,
          quotaAutoRefreshAtRef.current.get(sessionId) ?? 0,
        )
        const now = Date.now()
        if (!quotaRefreshAllowed(lastRefreshAt, true, now)) return
        quotaAutoRefreshAtRef.current.set(sessionId, now)
      }
      try {
        setQuotas((current) => current && { ...current, refreshing: true })
        const report = await refreshQuotas(sessionId, automatic)
        quotaReadVersion.current++
        setQuotas(report)
      } catch (cause) {
        if (!automatic) showToast('error', messageOf(cause))
        setQuotas((current) => current && { ...current, refreshing: false })
        await readQuotas()
      }
    },
    [readQuotas, showToast],
  )

  /** Sends /agent to Pi, intercepts the resulting selector silently, and caches its options. */
  const fetchAgentOptions = useCallback((sessionId: string) => {
    if (agentOptionsLoadingRef.current[sessionId] || agentOptions[sessionId]) return
    setAgentOptionsLoading((current) => ({ ...current, [sessionId]: true }))
    void sendPiCommand(sessionId, { type: 'prompt', message: '/agent' })
      .catch((cause) => {
        setAgentOptionsLoading((current) => ({ ...current, [sessionId]: false }))
        showToast('error', messageOf(cause))
      })
  }, [agentOptions, showToast])

  /** Activates an agent directly without opening the interactive selector. */
  const activateAgent = useCallback((sessionId: string, agentName: string) => {
    if (agentBusy[sessionId]) return
    setAgentBusy((current) => ({ ...current, [sessionId]: true }))
    void sendPiCommand(sessionId, { type: 'prompt', message: `/agent ${agentName}` })
      .then(() => refreshSnapshot(sessionId))
      .catch((cause) => showToast('error', messageOf(cause)))
      .finally(() => setAgentBusy((current) => ({ ...current, [sessionId]: false })))
  }, [agentBusy, refreshSnapshot, showToast])

  // Initial application synchronization
  useEffect(() => {
    void refreshGit()
    return () => {
      if (gitRefreshTimerRef.current !== undefined) {
        window.clearTimeout(gitRefreshTimerRef.current)
        gitRefreshTimerRef.current = undefined
      }
    }
  }, [refreshGit])
  useEffect(() => () => {
    for (const timer of delegatedSessionRefreshTimersRef.current) window.clearTimeout(timer)
    delegatedSessionRefreshTimersRef.current.clear()
  }, [])
  useEffect(() => {
    void readQuotas()
  }, [readQuotas])

  useEffect(() => {
    if (selectedId && currentQuotaProvider && piConnection === 'connected')
      void refreshSessionQuotas(selectedId, true)
  }, [currentQuotaProvider, piConnection, refreshSessionQuotas, selectedId])

  // Selected session synchronization
  useEffect(() => setConversationNavigation(undefined), [selectedId])

  // Pi event stream
  /** Routes a live or replayed Pi event through cross-feature effects before the conversation runtime. */
  const handleManagerPiEvent = useCallback(
    (sessionId: string, event: JsonObject, sequence?: number): void => {
      if (event.type === 'session_info_changed') {
        const name = typeof event.name === 'string' && event.name.trim()
          ? event.name.trim()
          : 'New session'
        renameSession(sessionId, name)
      }
      if (event.type === 'agent_start') updateSession(sessionId, { status: 'running' })
      if (event.type === 'agent_settled') {
        updateSession(sessionId, { status: 'idle' })
        // Supersede any in-flight session refresh that may have captured the pre-settle `running`
        // status; otherwise the completed-plan visibility rule can remain stuck until page reload.
        void refreshSessions()
        markSessionCompleted(sessionId)
        if (tabUnwatched() && sessionId === selectedIdRef.current)
          setHiddenSessionCompleted(true)
      }
      if (event.type === 'compaction_start')
        setCompactingSessionIds((current) => new Set(current).add(sessionId))
      if (event.type === 'compaction_end')
        setCompactingSessionIds((current) => {
          if (!current.has(sessionId)) return current
          const next = new Set(current)
          next.delete(sessionId)
          return next
        })
      if (
        event.type === 'auto_retry_end' && event.success === false && typeof event
            .finalError === 'string'
      ) {
        showToast(
          'error',
          `Provider connection failed after retries: ${event.finalError}`,
          sessionId,
        )
      }
      if (event.type === 'tool_execution_end') scheduleGitRefresh()
      if (
        typeof event.toolCallId === 'string' && typeof event.toolName === 'string'
        && delegatedSessionToolNames.has(event.toolName)
      ) {
        if (event.type === 'tool_execution_start')
          scheduleDelegatedSessionReveal(event.toolCallId)
        if (event.type === 'tool_execution_update') revealDelegatedSession(event.toolCallId)
      }
      if (
        event.type === 'extension_ui_request' && event.method === 'setStatus'
        && event.statusKey === 'agent'
      ) {
        updateSession(sessionId, {
          activeAgent: typeof event.activeAgent === 'string' ? event.activeAgent : undefined,
        })
      }
      if (
        event.type === 'extension_ui_request' && event.method === 'setStatus'
        && event.statusKey === 'pi-livecraft.quotas'
      ) {
        void readQuotas()
      }
      if (
        event.type === 'extension_ui_request' && isBlockingDialog(event) && !isAgentSelector(event)
      ) {
        // Commit batched assistant deltas before a blocking dialog covers the conversation.
        if (sessionId === selectedIdRef.current) flushLiveUpdates()
        if (typeof event.id === 'string') addPendingRequest(sessionId, event)
        if (sessionId === selectedIdRef.current) clearActivity()
      }
      if (event.type === 'extension_ui_request') {
        if (
          event.method === 'notify' || (event.method === 'setStatus' && event.statusKey === 'agent')
        ) selectCreatedSession(sessionId)
        if (event.method === 'notify' && typeof event.message === 'string')
          showToast(event.notifyType === 'error' ? 'error' : 'notice', event.message, sessionId)
        // Intercept agent selector silently when Livecraft requested the options list.
        if (isAgentSelector(event) && agentOptionsLoadingRef.current[sessionId]) {
          const options = event.options.filter((o): o is string => typeof o === 'string')
          setAgentOptions((current) => ({ ...current, [sessionId]: options }))
          setAgentOptionsLoading((current) => ({ ...current, [sessionId]: false }))
          void sendPiCommand(sessionId, {
            type: 'extension_ui_response',
            id: event.id,
            cancelled: true,
          })
            .catch((cause) => showToast('error', messageOf(cause)))
          return
        }
        if (isAgentSelector(event)) {
          // Pi-initiated selector (e.g. user typed /agent in Pi terminal) — show as normal dialog.
          if (isBlockingDialog(event)) setDialog({ sessionId, request: event })
          return
        }
        if (isBlockingDialog(event)) setDialog({ sessionId, request: event })
      }

      const selected = sessionId === selectedIdRef.current
      // pi-goal republishes its status bar on every goal change, including the clears and
      // completions that happen outside a turn, so it is the only signal the goal banner can
      // resync from once pi-goal stops emitting session events.
      if (
        selected && event.type === 'extension_ui_request' && event.method === 'setStatus'
        && event.statusKey === 'pi-goal'
      ) void refreshSnapshot(sessionId)
      if (selected && event.type === 'agent_settled') void refreshSessionQuotas(sessionId, true)
      handlePiEvent(sessionId, event, sequence)
      if (selected && event.type === 'agent_settled')
        setFocusComposerRequest((current) => current + 1)
    },
    [
      addPendingRequest,
      clearActivity,
      flushLiveUpdates,
      handlePiEvent,
      markSessionCompleted,
      refreshSnapshot,
      readQuotas,
      refreshSessionQuotas,
      refreshSessions,
      revealDelegatedSession,
      scheduleDelegatedSessionReveal,
      scheduleGitRefresh,
      renameSession,
      selectCreatedSession,
      showToast,
      updateSession,
    ],
  )
  replayPiEventRef.current = handleManagerPiEvent

  useEffect(() => {
    // The workspace and conversation hooks already fetch on mount. The opening SSE status
    // must not supersede those reads; only a later connection needs gap recovery.
    let awaitingInitialStatus = true
    const events = subscribeManagerEvents((managerEvent) => {
      if (
        managerEvent.event === 'manager_connected' || managerEvent.event === 'manager_disconnected'
      ) {
        setPiConnection(managerEvent.event === 'manager_connected' ? 'connected' : 'disconnected')
        if (managerEvent.event === 'manager_connected') {
          clearManagerUnavailableToasts()
          if (!awaitingInitialStatus) {
            void refreshSessions()
            void refreshSnapshot(selectedIdRef.current)
          }
        }
        awaitingInitialStatus = false
        clearActivity()
      }
      if (managerEvent.event === 'manager_status' && isManagerRuntimeStatus(managerEvent.data))
        setManagerRuntimeStatus(managerEvent.data)
      if (
        managerEvent.event === 'session_created' || managerEvent.event === 'session_exited'
        || managerEvent.event === 'session_reassigned'
      ) void refreshSessions()
      if (managerEvent.event === 'pi' && isObject(managerEvent.data))
        handleManagerPiEvent(
          managerEvent.sessionId,
          managerEvent.data,
          managerEvent.sequence,
        )
    }, reason => {
      awaitingInitialStatus = false
      resetEventSequence()
      setPiConnection('connecting')
      clearActivity()
      if (reason === 'error') showToast('error', 'Connection to backend lost; retrying.')
    })
    // Android may leave a half-open stream marked OPEN after sleeping or changing networks.
    const resume = () => {
      if (!document.hidden) events.resume()
    }
    if (document.querySelector('link[rel="manifest"]')) {
      document.addEventListener('visibilitychange', resume)
      window.addEventListener('online', resume)
    }
    return () => {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      events.close()
    }
  }, [
    clearActivity,
    clearManagerUnavailableToasts,
    handleManagerPiEvent,
    refreshSessions,
    refreshSnapshot,
    resetEventSequence,
    showToast,
  ])

  // Selected session and loading state
  const selectedSession = sessions.find((session) => session.id === selectedId)
  const goal = snapshot.goal
  const goalAvailable = goalCommandAvailable(snapshot.commands)
  const agentAvailable = !!selectedId && snapshotSessionId === selectedId && !followedSession
    && snapshot.commands.some(command => command.name === 'agent')
  const goalArmed = goalArmedSessionIds.has(selectedId)
  const goalMode = goal !== null || goalArmed
  const goalLocked = goal !== null
  const selectedSessionId = selectedSession?.id
  const selectedSessionStatus = selectedSession?.status
  const activeWorkspaceRows = useMemo(
    () =>
      groups.find((group) => group.path === workspacePath)?.sessions
        ?? groups[0]?.sessions
        ?? [],
    [groups, workspacePath],
  )
  const selectedRowIndex = activeWorkspaceRows.findIndex((row) =>
    row.id === selectedId
    || row.sessionPath === (followedSession?.sessionPath ?? selectedSession?.sessionPath)
  )

  /** Moves the selection inside the active workspace section. */
  const selectSiblingSession = useCallback((offset: number): void => {
    const index = selectedRowIndex === -1 && offset > 0 ? -1 : selectedRowIndex
    const target = activeWorkspaceRows[index + offset]
    if (!target) return
    void handleOpenSessionRow(target).catch((cause) => showToast('error', messageOf(cause)))
  }, [activeWorkspaceRows, handleOpenSessionRow, selectedRowIndex, showToast])
  const sessionIsLoading = Boolean(selectedSessionId && snapshotSessionId !== selectedSessionId)

  // Manages loading overlay fade-in / fade-out around snapshot refresh.
  useEffect(() => {
    window.clearTimeout(loadingTimerRef.current)
    if (!selectedSessionId) {
      setLoadingPhase('hidden')
      return
    }
    if (sessionIsLoading) {
      setLoadingPhase('entering')
      loadingTimerRef.current = window.setTimeout(() => setLoadingPhase('visible'), 200)
    } else {
      setLoadingPhase('exiting')
      loadingTimerRef.current = window.setTimeout(() => setLoadingPhase('hidden'), 200)
    }
    return () => window.clearTimeout(loadingTimerRef.current)
  }, [selectedSessionId, sessionIsLoading])

  const displayedActivity = selectedSession?.id && compactingSessionIds.has(selectedSession.id)
    ? { kind: 'compacting' as const }
    : selectedSession
    ? sessionActivity(activity, selectedSession.status, piConnection)
    : null

  // Composer and session lifecycle
  const handleConversationError = useCallback(
    (cause: unknown) => showToast('error', messageOf(cause)),
    [showToast],
  )
  /** Arms goal mode so the next message becomes the objective owned by the pi-goal extension. */
  const handleGoalModeChange = useCallback((enabled: boolean) => {
    setGoalArmedSessionIds((current) => {
      const next = new Set(current)
      if (enabled) next.add(selectedId)
      else next.delete(selectedId)
      return next
    })
  }, [selectedId])
  /** Runs one pi-goal subcommand and reports a failure without losing the composer state. */
  const runGoalCommand = useCallback((subcommand: string) => {
    void sendPiCommand(selectedId, { type: 'prompt', message: `/goal ${subcommand}` })
      .catch((cause) => showToast('error', messageOf(cause)))
  }, [selectedId, showToast])
  const handleGoalStop = useCallback(() => {
    setGoalArmedSessionIds((current) => {
      if (!current.has(selectedId)) return current
      const next = new Set(current)
      next.delete(selectedId)
      return next
    })
    if (goal) runGoalCommand('clear')
  }, [goal, runGoalCommand, selectedId])
  const handleGoalResume = useCallback(() => runGoalCommand('resume'), [runGoalCommand])
  const handleComposerAgentChange = useCallback(
    (agent: string) => activateAgent(selectedId, agent),
    [activateAgent, selectedId],
  )
  const requestAgentOptions = useCallback(() => {
    if (agentAvailable) fetchAgentOptions(selectedId)
  }, [agentAvailable, fetchAgentOptions, selectedId])
  const openDictationSetup = useCallback(() => setDictationSetupOpen(true), [])
  /** Executes a composer command and synchronizes capabilities affected by it. */
  const handleComposerCommand = useCallback(async (command: JsonObject) => {
    const result = await sendPiCommand(selectedId, command)
    await refreshSnapshot(selectedId)
    if (command.type === 'compact') showToast('notice', 'Session compacted.')
    return result
  }, [refreshSnapshot, selectedId, showToast])
  const queuedText = pendingPrompts.length === 1 && pendingPrompts[0].localText === 'queued'
      && piConnection === 'connected'
    ? pendingPrompts[0]
    : undefined
  const queuedTextRef = useRef(queuedText)
  queuedTextRef.current = queuedText

  async function handleQueueAction(action: 'edit' | 'cancel'): Promise<void> {
    if (!queuedText || clearingQueue || (action === 'edit' && !canRecallPrompt)) return
    setClearingQueue(true)
    try {
      const result = await clearQueuedPrompt(
        queuedText,
        (command) => sendPiCommand(selectedId, command),
        () => selectedIdRef.current === selectedId && queuedTextRef.current === queuedText,
      )
      removePendingPrompt(queuedText)
      if (result === 'delivered') {
        showToast('notice', 'This message is no longer in the queue.')
        return
      }
      if (result !== 'removed' || action === 'edit') {
        const recalled = result === 'removed' ? [queuedText] : result
        setComposerDraftRequest({
          id: crypto.randomUUID(),
          sessionId: selectedId,
          message: recalled.map((prompt) => prompt.message).join('\n\n'),
          behavior: recalled[0].behavior,
        })
        if (result !== 'removed')
          showToast(
            'error',
            'The queue changed. Removed text was recovered in the draft. Review it before sending.',
          )
      }
    } catch (cause) {
      handleConversationError(cause)
    } finally {
      setClearingQueue(false)
    }
  }
  /** Sends the current draft with the behavior supported by the active session. */
  const handleComposerSend = useCallback(
    async (
      message: string,
      images: JsonObject[],
      behavior: MessageBehavior,
      isCommand: boolean,
    ) => {
      const delivery = promptDelivery(behavior, !isCommand && selectedSessionStatus === 'running')
      // The pi-goal extension owns continuation and completion; Livecraft only starts the goal.
      const startingGoal = goalArmed && !isCommand
      if (startingGoal && images.length > 0)
        throw new Error('Goal mode sends a text objective; remove the images first.')
      // `abort` answers once Pi is idle, so the prompt below starts a fresh run instead of
      // queueing behind the turn the user chose to interrupt.
      if (delivery.abort) await sendPiCommand(selectedId, { type: 'abort' })
      const command: JsonObject = {
        type: 'prompt',
        message: startingGoal ? `/goal ${message}` : message,
        images: startingGoal ? [] : images,
      }
      if (delivery.streamingBehavior) command.streamingBehavior = delivery.streamingBehavior
      const composerSessionIsSelected = selectedIdRef.current === selectedId
      const pending: PendingPrompt | undefined =
        composerSessionIsSelected && delivery.streamingBehavior
          ? {
            behavior: delivery.streamingBehavior,
            message,
            localText: !startingGoal && !images.length && message ? 'sending' : undefined,
          }
          : undefined
      if (pending) addPendingPrompt(pending)
      const optimisticId = composerSessionIsSelected && !pending && !isCommand
        ? addOptimisticUserMessage(message)
        : undefined
      try {
        await sendPiCommand(selectedId, command)
        if (startingGoal)
          handleGoalModeChange(false)
        const sentSession = sessions.find((session) => session.id === selectedId)
        const shouldNameSession = !isCommand && sentSession?.name === 'New session'
          && !snapshot
            .messages
            .some((entry) => entry.role === 'user')
        if (sentSession && shouldNameSession) nameSessionFromFirstPrompt(sentSession, message)
        await refreshSessions()
        if (selectedIdRef.current === selectedId)
          setScrollToBottomRequest((current) => current + 1)
      } catch (cause) {
        if (selectedIdRef.current === selectedId) {
          if (optimisticId) removeLiveMessage(optimisticId)
          if (pending) removePendingPrompt(pending)
        }
        throw cause
      }
    },
    [
      addOptimisticUserMessage,
      addPendingPrompt,
      goalArmed,
      handleGoalModeChange,
      nameSessionFromFirstPrompt,
      refreshSessions,
      removeLiveMessage,
      removePendingPrompt,
      selectedId,
      selectedSessionStatus,
      sessions,
      snapshot.messages,
    ],
  )
  const handleComposerAbort = useCallback(() => sendPiCommand(selectedId, { type: 'abort' }), [
    selectedId,
  ])
  const handlePromptImprovement = useCallback(
    (prompt: string, direction?: string) => improvePrompt(selectedId, prompt, direction),
    [selectedId],
  )
  const handleTranscription = useCallback(
    (audio: Blob, options: { clean: boolean; language: string }) =>
      transcribeRecording(selectedId, audio, options),
    [selectedId],
  )
  /** Keeps dictation preferences in state and in `localStorage` from the settings panel. */
  const handleDictationChange = useCallback((preferences: DictationPreferences) => {
    setDictation(preferences)
    writeDictationPreferences(preferences)
  }, [])
  /** Persists the draft through Pi's prompt directories and confirms its scope to the user. */
  const handleSavePrompt = useCallback(async (
    scope: 'global' | 'project',
    name: string,
    content: string,
  ) => {
    const saved = await savePrompt(selectedSession?.cwd ?? workspacePath, scope, name, content)
    showToast(
      'notice',
      `Prompt “${name}” saved ${scope === 'global' ? 'globally' : 'for this project'}.`,
    )
    return saved
  }, [selectedSession?.cwd, showToast, workspacePath])
  const handleComposerSelectOpened = useCallback(() => setRequestedSelect(null), [])
  const analysisAvailable = selectedSession !== undefined
    && snapshotSessionId === selectedSession.id
  const analysisOpen = analysisAvailable && openWidgets.includes('analysis')
  const toolExecutions = useSyncExternalStore(
    stream.subscribe,
    analysisOpen
      ? stream.getAnalysisTools
      : () => undefined,
  )
  const sessionAnalysis = useMemo(() =>
    !analysisOpen
      ? null
      : analyzeSession(snapshot.messages, snapshot.stats, selectedSession.status === 'running', {
        requestDurations: observedRequestDurations,
        toolDurations: observedToolDurations,
        toolExecutions,
      }), [
    analysisOpen,
    observedRequestDurations,
    observedToolDurations,
    selectedSession,
    snapshot.messages,
    snapshot.stats,
    toolExecutions,
  ])
  const questionnaire = dialog && isAskUserQuestionDialog(dialog.request) ? dialog : null
  const questionnaireSession = questionnaire
    ? sessions.find((session) => session.id === questionnaire.sessionId)
    : undefined
  const questionnaireInComposer = questionnaire?.sessionId === selectedId
    && snapshotSessionId === selectedId
  const openQuestionnaireSession = questionnaireSession && questionnaireSession.id !== selectedId
    ? () => selectSession(questionnaireSession.id)
    : undefined

  const markComposerDraftApplied = useCallback((id: string) => {
    setComposerDraftRequest((current) => current?.id === id ? undefined : current)
  }, [])

  // Commands and keyboard shortcuts
  /** Executes a productivity command in the context of the active session. */
  const executeCommand = useCallback((id: CommandId): void => {
    const rightWidget = rightWidgetFromCommand(id)
    if (rightWidget) {
      if (
        (rightWidget === 'analysis' && !analysisAvailable)
        || (rightWidget === 'git' && !gitSnapshot?.repository)
      ) return
      openRightWidget(rightWidget)
      return
    }
    if (id === 'open-palette') {
      setCommandPaletteOpen(true)
      return
    }
    if (id === 'session-usage') {
      setUsageOpen(true)
      return
    }
    if (id === 'performance-report') {
      setDiagnostic(
        performanceReport(
          sessions,
          performance.getEntriesByType('resource') as PerformanceResourceTiming[],
          window.location.origin,
        ),
      )
      return
    }
    if (id === 'find-session' || id === 'session-activity') {
      setFinder(id)
      return
    }
    if (id === 'history-back' || id === 'history-forward') {
      if (!creatingSession)
        void trail.move(id === 'history-back' ? -1 : 1)?.catch(handleWorkspaceError)
      return
    }
    if (id === 'save-layout' || id === 'forget-layout') {
      if (!workspacePath || followedSession) return
      try {
        const save = id === 'save-layout'
        saveLayout(
          window.localStorage,
          workspacePath,
          save ? { view: conversationView, widgets: openWidgets } : undefined,
        )
        setHasLayout(save)
        showToast('notice', save ? 'Workspace layout saved.' : 'Saved layout removed.')
      } catch (cause) {
        handleWorkspaceError(cause)
      }
      return
    }
    if (id === 'open-settings') {
      setSettingsOpen(true)
      return
    }
    if (id === 'open-terminal') {
      void openTerminal(workspacePath, terminalCommand).catch((cause) =>
        showToast('error', messageOf(cause))
      )
      return
    }
    if (id === 'new-session') {
      setNewSessionDialogOpen(true)
      return
    }
    if (id === 'send') {
      setSubmitRequest((current) => current + 1)
      return
    }
    if (id === 'abort' && selectedId) {
      void sendPiCommand(selectedId, { type: 'abort' }).catch((cause) =>
        showToast('error', messageOf(cause))
      )
      return
    }
    if (id === 'open-agent' || id === 'open-model' || id === 'open-thinking') {
      if (id === 'open-agent' && !agentAvailable) return
      setRequestedSelect(id === 'open-agent' ? 'agent' : id === 'open-model' ? 'model' : 'thinking')
      return
    }
    if (id === 'copy-last-response') {
      const text = lastAssistantText(snapshot.messages)
      if (!text) {
        showToast('notice', 'No assistant response to copy.')
        return
      }
      void navigator
        .clipboard
        .writeText(text)
        .then(() => showToast('notice', 'Last response copied.'))
        .catch((cause) => showToast('error', messageOf(cause)))
      return
    }
    if (id === 'workspace-previous') {
      activatePreviousWorkspace()
      return
    }
    if (id === 'focus-composer') {
      setFocusComposerRequest((current) => current + 1)
      return
    }
    if (id === 'next-session' || id === 'previous-session') {
      selectSiblingSession(id === 'next-session' ? 1 : -1)
      return
    }
    if (id === 'toggle-conversation-view') {
      setConversationView((current) => {
        const next = nextConversationView(current)
        if (!hasLayout) window.localStorage.setItem('pi-livecraft.conversation-view', next)
        return next
      })
      return
    }
    if (id === 'open-explorer') {
      void openExplorer(workspacePath).catch((cause) => showToast('error', messageOf(cause)))
      return
    }
  }, [
    activatePreviousWorkspace,
    agentAvailable,
    conversationView,
    creatingSession,
    followedSession,
    handleWorkspaceError,
    hasLayout,
    openWidgets,
    sessions,
    trail,
    gitSnapshot?.repository,
    openRightWidget,
    selectSiblingSession,
    selectedId,
    analysisAvailable,
    setNewSessionDialogOpen,
    showToast,
    snapshot.messages,
    terminalCommand,
    workspacePath,
  ])

  const paletteCommands: PaletteCommand[] = useMemo(() => {
    const selectedIndex = selectedRowIndex
    const rowCount = activeWorkspaceRows.length
    return commandDefinitions
      .filter(definition => definition.id !== 'open-agent' || agentAvailable)
      .map((definition) => {
        const rightWidget = rightWidgetFromCommand(definition.id)
        const unavailableWidget = (rightWidget === 'analysis' && !analysisAvailable)
          || (rightWidget === 'git' && !gitSnapshot?.repository)
        return {
          ...definition,
          shortcut: shortcuts[definition.id],
          disabled: unavailableWidget
            || (definition.id === 'history-back' && (creatingSession || !trail.back))
            || (definition.id === 'history-forward' && (creatingSession || !trail.forward))
            || ((definition.id === 'save-layout' || definition.id === 'forget-layout')
              && (!workspacePath || !!followedSession))
            || (definition.id === 'forget-layout' && !hasLayout)
            || ([
                'send',
                'abort',
                'open-thinking',
                'open-model',
                'open-agent',
                'copy-last-response',
              ] as CommandId[])
                .includes(definition.id) && !selectedSession
            || (definition.id === 'abort' && selectedSession?.status !== 'running')
            || (definition.id === 'workspace-previous'
              && (!workspacePath
                || !groups.some((group) =>
                  group.path !== workspacePath && group.sessions.length > 0
                )))
            || (definition.id === 'next-session' && selectedIndex >= rowCount - 1)
            || (definition.id === 'previous-session' && selectedIndex <= 0),
          onExecute: () => executeCommand(definition.id),
        }
      })
  }, [
    activeWorkspaceRows.length,
    agentAvailable,
    creatingSession,
    followedSession,
    hasLayout,
    trail,
    executeCommand,
    gitSnapshot?.repository,
    groups,
    selectedRowIndex,
    selectedSession,
    analysisAvailable,
    shortcuts,
    workspacePath,
  ])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || commandPaletteOpen || finder || usageOpen) return
      const target = event.target
      if (
        target instanceof HTMLElement && (target
          .isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
        && event.key !== 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey
      ) return
      const shortcut = shortcutFromEvent(event)
      const command = (Object.entries(shortcuts) as [CommandId, string | undefined][])
        .find(([, value]) => value === shortcut)
        ?.[0]
      if (!command) return
      if (
        event.key === 'Escape' && (commandPaletteOpen || settingsOpen || dialog || document
          .querySelector(
            '[aria-modal="true"],.composer-select-content,[data-radix-select-content],.slash-commands',
          ))
      ) return
      event.preventDefault()
      executeCommand(command)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [commandPaletteOpen, dialog, executeCommand, finder, settingsOpen, shortcuts, usageOpen])

  /** Positions the conversation on the element chosen from session analysis. */
  const navigateToAnalysisTarget = useCallback((target: SessionAnalysisTarget): void => {
    if (target.kind === 'tool' || target.kind === 'turn') {
      setConversationView('detailed')
      if (!hasLayout) window.localStorage.setItem('pi-livecraft.conversation-view', 'detailed')
    }
    setConversationNavigation((current) => ({
      id: (current?.id ?? 0) + 1,
      sessionId: selectedId,
      target,
    }))
  }, [hasLayout, selectedId])
  useEffect(() => setConversationNavigation(undefined), [selectedId, followedSession])

  // Right sidebar composition
  /** Actions pinned to the right rail without an associated panel. */
  const railActions = useMemo(() => [
    {
      key: 'explorer',
      icon: (
        <svg aria-hidden='true' viewBox='0 0 24 24' width='18' height='18'>
          <path
            d='M3 6.5A2.5 2.5 0 0 1 5.5 4h4l2 2h7A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z'
            fill='none'
            stroke='currentColor'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeWidth='1.8'
          />
          <path
            d='M3 9h18'
            fill='none'
            stroke='currentColor'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeWidth='1.8'
          />
        </svg>
      ),
      label: 'Open folder',
      onClick: () => {
        void openExplorer(workspacePath).catch((cause) => showToast('error', messageOf(cause)))
      },
    },
    {
      key: 'terminal',
      icon: <span aria-hidden='true'>›_</span>,
      label: 'Open terminal',
      onClick: () => {
        void openTerminal(workspacePath, terminalCommand).catch((cause) =>
          showToast('error', messageOf(cause))
        )
      },
    },
  ], [showToast, terminalCommand, workspacePath])

  function cycleConversationView() {
    const next = nextConversationView(conversationView)
    if (!hasLayout) window.localStorage.setItem('pi-livecraft.conversation-view', next)
    setConversationView(next)
  }

  // Application layout
  const visibleWidgets = openWidgets.filter((id) =>
    (id !== 'analysis' || analysisOpen) && (id !== 'git' || gitSnapshot?.repository)
  )
  const rightPanelVisible = visibleWidgets.length > 0
  const focused = focusMode && !mobile && selectedSession !== undefined && !followedSession

  return (
    <div
      className={`app-shell ${workspaceSidebarCollapsed ? 'workspace-sidebar-collapsed ' : ''}${
        rightPanelVisible ? 'right-sidebar-visible' : 'right-sidebar-collapsed'
      }${focused ? ' focus-mode' : ''}`}
      style={{
        '--right-sidebar-width': `${rightSidebarWidth}px`,
        '--workspace-sidebar-width': `${workspaceSidebarWidth}px`,
      } as CSSProperties}
    >
      {diagnoseStartup && (
        <StartupDiagnostic conversationReady={Boolean(selectedSessionId && !sessionIsLoading)} />
      )}
      {mobile && (
        <MobileNavBar
          activePanel={panel}
          indicator={followedSession
            ? null
            : sessionIndicator(
              selectedSession,
              selectedId,
              compactingSessionIds,
              completedSessionIds,
            )}
          sessionName={followedSession?.name || selectedSession?.name || 'Pi Livecraft'}
          onTogglePanel={setPanel}
          viewLabel={selectedSession && !followedSession
            ? conversationViewDetails[conversationView].label
            : undefined}
          onCycleView={cycleConversationView}
        />
      )}
      {panel && <div className='mobile-drawer-backdrop' aria-hidden='true' onClick={closePanel} />}
      <WorkspaceSidebar
        mobile={mobile}
        onMobileClose={closePanel}
        collapsed={mobile ? panel !== 'workspace' : workspaceSidebarCollapsed}
        collapsedWorkspacePaths={collapsedWorkspacePaths}
        compactingSessionIds={compactingSessionIds}
        completedSessionIds={completedSessionIds}
        followedSessionPath={followedSession?.sessionPath ?? ''}
        groups={groups}
        isRefreshing={isRefreshingSessions}
        sessions={sessions}
        selectedId={selectedId}
        width={workspaceSidebarWidth}
        onCloseSession={closeManagedSession}
        onCreateInWorkspace={handleCreateInWorkspace}
        onNewSession={openNewSession}
        onOpenSession={handleOpenSessionRow}
        onReloadSession={handleReloadSession}
        onError={handleWorkspaceError}
        onOpenSettings={openSettings}
        onOpenPalette={() => setCommandPaletteOpen(true)}
        onRenameSession={renameManagedSession}
        onToggleWorkspaceCollapsed={toggleWorkspaceCollapsed}
        onResize={updateWorkspaceSidebarWidth}
        onToggleCollapsed={toggleWorkspaceSidebar}
      />

      <main className='workspace' inert={panel !== null}>
        <ManagerRuntimeNotice
          activeSession={sessions.some(({ status }) =>
            status === 'running' || status === 'starting'
          )}
          status={managerRuntimeStatus}
          onError={(cause) => showToast('error', messageOf(cause))}
          onRestart={restartManager}
        />
        {followedSession
          ? (
            <>
              <SessionTranscriptPane
                conversationView={conversationView}
                key={followedSession.sessionPath}
                repositoryRoot={gitSnapshot?.root}
                row={followedSession}
                workingDirectory={followedSession.cwd}
                onError={handleConversationError}
                onOpen={handleOpenFollowedSession}
              />
              <ToastStack onDismiss={dismissToast} standalone toasts={visibleToasts} />
            </>
          )
          : selectedSession
          ? (
            <>
              {!mobile && (
                <ConversationHeader
                  project={groups.find((group) => group.path === selectedSession.cwd)?.name ?? ''}
                  session={selectedSession.name}
                  view={conversationView}
                  focused={focused}
                  panelOpen={rightPanelVisible}
                  onViewChange={(view) => {
                    setConversationView(view)
                    if (!hasLayout)
                      window.localStorage.setItem('pi-livecraft.conversation-view', view)
                  }}
                  onFocusToggle={() => setFocusMode(!focused)}
                  onPanelToggle={() =>
                    showWidgets(
                      rightPanelVisible ? [] : [
                        gitSnapshot?.repository
                          ? 'git'
                          : 'todo',
                      ],
                    )}
                />
              )}
              {(snapshotSessionId === selectedSession.id || loadingPhase === 'exiting') && (
                <>
                  <LiveConversation
                    activity={displayedActivity}
                    agentName={selectedSession.activeAgent}
                    agentTurnRunning={agentTurnRunning}
                    conversationView={conversationView}
                    key={selectedSession.id}
                    stream={stream}
                    messages={snapshot.messages}
                    historyStart={snapshot.historyStart}
                    revision={snapshot.revision}
                    navigationRequest={conversationNavigation?.sessionId === selectedSession.id
                      ? conversationNavigation
                      : undefined}
                    onError={handleConversationError}
                    onFork={pendingBash ? undefined : handleForkConversation}
                    pendingBash={pendingBash}
                    onRunBash={snapshotSessionId === selectedSession.id
                        && !displayedActivity && !agentTurnRunning && !pendingBash
                      ? runBash
                      : null}
                    repositoryRoot={gitSnapshot?.root}
                    scrollToBottomRequest={scrollToBottomRequest}
                    workingDirectory={selectedSession.cwd}
                    sessionId={selectedSession.id}
                    toolDurations={observedToolDurations}
                  />
                  <div className='composer-area'>
                    <ToastStack onDismiss={dismissToast} toasts={visibleToasts} />
                    <div className='composer-context'>
                      {/* A completed plan moves into the conversation; only live steps stay here. */}
                      {plan && !plan.complete && (
                        <PlanPanel
                          key={`plan:${selectedSession.id}`}
                          plan={plan}
                          running={agentTurnRunning}
                          sessionId={selectedSession.id}
                        />
                      )}
                      {(goal || goalArmed) && (
                        <GoalBanner
                          objective={goal ? goalSummary(goal.objective) : ''}
                          status={goal?.status === 'paused'
                            ? 'Paused'
                            : goal?.status === 'budget_limited'
                            ? 'Budget reached'
                            : null}
                          onResume={goal?.status === 'paused' ? handleGoalResume : undefined}
                          onStop={handleGoalStop}
                        />
                      )}
                      {questionnaire && questionnaireInComposer && (
                        <AskUserQuestionDialog
                          canMinimize
                          dialog={questionnaire}
                          key={String(
                            questionnaire
                              .request
                              .id,
                          )}
                          sessionName={selectedSession.name}
                          onClose={() => closeDialog(questionnaire)}
                          onError={(cause) => showToast('error', messageOf(cause))}
                        />
                      )}
                      <PromptQueue
                        prompts={pendingPrompts}
                        onAction={queuedText ? handleQueueAction : undefined}
                        canEdit={canRecallPrompt && !goalArmed}
                        busy={clearingQueue}
                      />
                    </div>
                    <Composer
                      key={selectedSession.id}
                      session={selectedSession}
                      snapshot={snapshot}
                      agentBusy={Boolean(agentBusy[selectedSession.id])}
                      agentOptions={agentOptions[selectedSession.id] ?? emptyAgentOptions}
                      agentOptionsLoading={Boolean(agentOptionsLoading[selectedSession.id])}
                      selectedAgent={selectedSession.activeAgent ?? ''}
                      onAgentChange={handleComposerAgentChange}
                      onRequestAgentOptions={requestAgentOptions}
                      onCommand={handleComposerCommand}
                      commands={snapshot.commands}
                      agentLoading={snapshotSessionId !== selectedSession.id}
                      focusRequest={focusComposerRequest}
                      draftRequest={composerDraftRequest?.sessionId === selectedSession.id
                        ? composerDraftRequest
                        : undefined}
                      onDraftApplied={markComposerDraftApplied}
                      onCanRecallChange={setCanRecallPrompt}
                      clearingQueue={clearingQueue}
                      showAgentSelector={agentAvailable}
                      running={agentTurnRunning}
                      compacting={displayedActivity?.kind === 'compacting'}
                      goalAvailable={goalAvailable}
                      goalMode={goalMode}
                      goalLocked={goalLocked}
                      onGoalModeChange={handleGoalModeChange}
                      onSend={handleComposerSend}
                      onAbort={handleComposerAbort}
                      onImprovePrompt={handlePromptImprovement}
                      onListEntries={listWorkspaceEntries}
                      dictation={dictation}
                      transcriptionStatus={transcriptionStatus}
                      onTranscribe={handleTranscription}
                      onOpenDictationSetup={openDictationSetup}
                      onSavePrompt={handleSavePrompt}
                      onError={handleConversationError}
                      requestedSelect={requestedSelect === 'agent' && !agentAvailable
                        ? null
                        : requestedSelect}
                      onSelectOpened={handleComposerSelectOpened}
                      submitRequest={submitRequest}
                    />
                  </div>
                </>
              )}
              {loadingPhase !== 'hidden' && (
                <>
                  <section
                    aria-busy={loadingPhase !== 'exiting' ? true : undefined}
                    aria-live={loadingPhase !== 'exiting' ? 'polite' : undefined}
                    className={`welcome session-loading session-loading-${loadingPhase}`}
                  >
                    <span className='brand-mark large brand-mark-loading'>π</span>
                    <h1>Connecting to Pi…</h1>
                    <p>Loading the session and its capabilities.</p>
                    <span aria-hidden='true' className='session-loading-indicator' />
                  </section>
                  {loadingPhase !== 'exiting' && (
                    <ToastStack onDismiss={dismissToast} standalone toasts={visibleToasts} />
                  )}
                </>
              )}
            </>
          )
          : creatingSession
          ? (
            <>
              <section className='welcome' aria-busy='true'>
                <span className='brand-mark large brand-mark-loading'>π</span>
                <h1>Starting new session…</h1>
                <p>Initializing Pi and its agents.</p>
                <span aria-hidden='true' className='session-loading-indicator' />
              </section>
              <ToastStack onDismiss={dismissToast} standalone toasts={visibleToasts} />
            </>
          )
          : (
            <>
              <section className='welcome'>
                <span className='brand-mark large'>π</span>
                <h1>Control Pi from your browser</h1>
                <p>Open a workspace folder to reach your models, agents, tools, and commands.</p>
                <button
                  className='welcome-action'
                  onClick={() => setNewSessionDialogOpen(true)}
                  type='button'
                >
                  ＋ New workspace
                </button>
              </section>
              <ToastStack onDismiss={dismissToast} standalone toasts={visibleToasts} />
            </>
          )}
      </main>

      <RightSidebar
        mobile={mobile}
        mobileOpen={panel === 'widgets'}
        onMobileClose={closePanel}
        activeSessionId={selectedId}
        openWidgets={visibleWidgets}
        analysis={sessionAnalysis}
        analysisAvailable={analysisAvailable}
        compactingSessionIds={compactingSessionIds}
        completedSessionIds={completedSessionIds}
        currentQuotaProvider={currentQuotaProvider}
        onAnalysisNavigate={(target) => {
          closePanel()
          navigateToAnalysisTarget(target)
        }}
        onResize={updateRightSidebarWidth}
        snapshot={gitSnapshot?.repository ? gitSnapshot : null}
        sessions={sessions}
        quotas={quotas}
        width={rightSidebarWidth}
        workspacePath={workspacePath}
        railActions={railActions}
        onCommit={async (message) => {
          await commitChanges(workspacePath, message)
        }}
        onDiscard={async (path) => {
          await discardChanges(workspacePath, path)
        }}
        onPush={() => pushCommits(workspacePath)}
        onFileSelect={(path, commitHash) => getGitFileDiff(workspacePath, path, commitHash)}
        onQuotaRefresh={() => refreshSessionQuotas(selectedId, false)}
        onRefresh={() => refreshGit(workspacePath, true)}
        onReset={async (hash) => {
          return await resetGitCommit(workspacePath, hash)
        }}
        onRevert={async (hash) => {
          return await revertGitCommit(workspacePath, hash)
        }}
        onTodoNavigateSession={(link) => {
          closePanel()
          const active = sessions.find((session) => session.status !== 'exited'
            && (session.id === link.id || session.sessionPath === link.sessionPath)
          )
          if (active) {
            selectSession(active.id)
          } else {
            const savedRow = groups.flatMap((group) => group.sessions).find((session) =>
              session.sessionPath === link.sessionPath
            )
            void openSessionRow(
              savedRow ?? {
                cwd: link.cwd || workspacePath,
                id: link.id,
                name: link.name,
                sessionPath: link.sessionPath,
                updatedAt: Date.now(),
              },
            )
              .catch((cause) => showToast('error', messageOf(cause)))
          }
        }}
        onTodoSendPrompt={(message) =>
          createSessionInWorkspace(workspacePath, { initialMessage: message })}
        onTodoStartSession={(message) =>
          createSessionInWorkspace(workspacePath, { draftMessage: message })}
        onWidgetsChange={showWidgets}
      />

      {newSessionDialogOpen && (
        <NewSessionDialog
          onClose={() => setNewSessionDialogOpen(false)}
          onError={(cause) => showToast('error', messageOf(cause))}
          onCreate={async (path) => {
            setNewSessionDialogOpen(false)
            await createSessionInWorkspace(path)
          }}
        />
      )}
      {questionnaire && !questionnaireInComposer && (
        <AskUserQuestionDialog
          canMinimize={false}
          key={String(
            questionnaire
              .request
              .id,
          )}
          dialog={questionnaire}
          sessionName={questionnaireSession?.name}
          onClose={() => closeDialog(questionnaire)}
          onError={(cause) => showToast('error', messageOf(cause))}
          onOpenSession={openQuestionnaireSession}
        />
      )}
      {dialog && !questionnaire && (
        <ExtensionDialog
          dialog={dialog}
          onClose={() => closeDialog(dialog)}
          onError={(cause) => showToast('error', messageOf(cause))}
        />
      )}
      {commandPaletteOpen && (
        <CommandPalette
          commands={paletteCommands}
          onClose={() => setCommandPaletteOpen(false)}
        />
      )}
      {diagnostic && <DiagnosticNotice report={diagnostic} onClose={() => setDiagnostic('')} />}
      {usageOpen && (
        <Suspense fallback={null}>
          <UsageDialog
            sessions={groups.flatMap(group => group.sessions)}
            onClose={() => setUsageOpen(false)}
          />
        </Suspense>
      )}
      {finder && (
        <SessionFinder
          activity={finder === 'session-activity'}
          entries={sessionEntries(
            groups,
            sessions,
            selectedId,
            compactingSessionIds,
            completedSessionIds,
            finder === 'session-activity',
          )}
          onOpen={row => {
            closePanel()
            void handleOpenSessionRow(row).catch(handleWorkspaceError)
          }}
          onClose={() => setFinder(null)}
        />
      )}
      {settingsOpen && (
        <SettingsPanel
          definitions={commandDefinitions}
          shortcuts={shortcuts}
          terminalCommand={terminalCommand}
          dictation={dictation}
          transcriptionStatus={transcriptionStatus}
          onDictationChange={handleDictationChange}
          onOpenDictationSetup={() => setDictationSetupOpen(true)}
          themes={allThemes(themePreferences)}
          activeThemeId={activeTheme.id}
          onChange={(id, shortcut) => {
            const next = { ...shortcuts, [id]: shortcut }
            setShortcuts(next)
            window.localStorage.setItem('pi-livecraft.shortcuts', JSON.stringify(next))
          }}
          onTerminalCommandChange={(value) => {
            setTerminalCommand(value)
            window.localStorage.setItem('pi-livecraft.terminal-command', value)
          }}
          onSelectTheme={selectTheme}
          onDuplicateTheme={duplicateActiveTheme}
          onRenameTheme={renameSelectedTheme}
          onUpdateThemeColor={updateSelectedThemeColor}
          onDeleteTheme={deleteSelectedTheme}
          onResetTheme={resetSelectedTheme}
          onReset={() => {
            setShortcuts(defaultShortcuts)
            window.localStorage.setItem('pi-livecraft.shortcuts', JSON.stringify(defaultShortcuts))
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {dictationSetupOpen && (
        <DictationSetupDialog
          onClose={() => setDictationSetupOpen(false)}
          onDownloadModel={handleDownloadModel}
          onError={(cause) => showToast('error', messageOf(cause))}
          onRefresh={refreshTranscriptionStatus}
          status={transcriptionStatus}
        />
      )}
    </div>
  )
}

/** Lit une éventuelle ancienne liste invalide sans empêcher l'ouverture de l'application. */
function readShortcuts(): Partial<Record<CommandId, string>> {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem('pi-livecraft.shortcuts') ?? 'null',
    )
    if (!isObject(value)) return defaultShortcuts
    const primaryModifier = navigator.platform.toLowerCase().includes('mac') ? 'meta' : 'ctrl'
    const stored = Object
      .entries(value)
      .filter(([key, shortcut]) =>
        key !== 'send' && commandDefinitions.some((definition) => definition.id === key)
        && typeof shortcut === 'string'
      )
      .map(([key, shortcut]) => [key, migrateLegacyShortcut(shortcut as string, primaryModifier)])
    return restoreShortcuts(Object.fromEntries(stored))
  } catch {
    return defaultShortcuts
  }
}

function readConversationView(): ConversationView {
  const stored = window.localStorage.getItem('pi-livecraft.conversation-view')
  if (stored === 'detailed' || stored === 'simple-expanded') return 'detailed'
  if (stored === 'semi-detailed' || stored === 'simple') return stored
  return window.localStorage.getItem('pi-livecraft.detailed-view') === 'false'
    ? 'simple'
    : 'detailed'
}

function readTerminalCommand(): string {
  const stored = window.localStorage.getItem('pi-livecraft.terminal-command')
  return stored && stored.trim() && stored.includes('{cwd}') ? stored : ''
}

function readRightWidgets(): RightWidget[] {
  const stored = window.localStorage.getItem('pi-livecraft.right-sidebar-widget')
  if (isRightWidget(stored)) return [stored]
  if (
    stored === 'none'
    || window.localStorage.getItem('pi-livecraft.git-sidebar-collapsed') === 'true'
  ) return []
  return ['git', 'todo', 'quotas']
}

function isManagerRuntimeStatus(value: unknown): value is ManagerRuntimeStatus {
  if (!isObject(value) || typeof value.canRestart !== 'boolean' || typeof value.state !== 'string')
    return false
  return value.state === 'checking' || value.state === 'current' || value.state === 'stale' || value
        .state === 'restarting'
    || value.state === 'disconnected' || value.state === 'unknown'
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export default App
