import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type {
  GitFileDiff,
  GitPushResult,
  GitResetResult,
  GitRevertResult,
  GitSnapshot,
  QuotaSnapshot,
  SessionSummary,
  TodoSessionLink,
} from '../../../shared/types.ts'
import { GitWidget } from '../git/GitWidget.tsx'
import { QuotaWidget } from '../quotas/QuotaWidget.tsx'
import { railQuota, type QuotaProvider } from '../quotas/quota-display.ts'
import { SessionAnalysisWidget } from '../session-analysis/SessionAnalysisWidget.tsx'
import type {
  SessionAnalysis,
  SessionAnalysisTarget,
} from '../session-analysis/session-analysis.ts'
import { TodoWidget } from '../todo/TodoWidget.tsx'
import { loadTodos } from '../todo/todo-cache.ts'
import { maxRightSidebarWidth, minRightSidebarWidth, type RightWidget } from './right-sidebar.ts'

export interface RailAction {
  key: string
  icon: ReactNode
  label: string
  disabled?: boolean
  onClick: () => void
}

/** A collapsed sidebar shows the same controls as a rail. The mobile drawer always shows labels. */
export function RightSidebar({
  activeSessionId,
  openWidgets,
  analysis,
  analysisAvailable,
  compactingSessionIds,
  completedSessionIds,
  currentQuotaProvider,
  mobile,
  mobileOpen,
  onAnalysisNavigate,
  onMobileClose,
  onResize,
  snapshot,
  quotas,
  width,
  workspacePath,
  railActions,
  onCommit,
  onDiscard,
  onFileSelect,
  onPush,
  onQuotaRefresh,
  onRefresh,
  onReset,
  onRevert,
  onTodoNavigateSession,
  onTodoSendPrompt,
  onTodoStartSession,
  onWidgetsChange,
  sessions,
}: {
  activeSessionId: string
  openWidgets: RightWidget[]
  analysis: SessionAnalysis | null
  analysisAvailable: boolean
  compactingSessionIds: ReadonlySet<string>
  completedSessionIds: ReadonlySet<string>
  currentQuotaProvider: QuotaProvider | undefined
  mobile: boolean
  mobileOpen: boolean
  onAnalysisNavigate: (target: SessionAnalysisTarget) => void
  onMobileClose: () => void
  onResize: (width: number) => void
  snapshot: GitSnapshot | null
  quotas: QuotaSnapshot | null
  width: number
  workspacePath: string
  railActions: RailAction[]
  onCommit: (message: string) => Promise<void>
  onDiscard: (path?: string) => Promise<void>
  onFileSelect: (path: string, commitHash?: string) => Promise<GitFileDiff>
  onPush: () => Promise<GitPushResult>
  onQuotaRefresh: () => Promise<void>
  onRefresh: () => Promise<void>
  onReset: (hash: string) => Promise<GitResetResult>
  onRevert: (hash: string) => Promise<GitRevertResult>
  onTodoNavigateSession: (link: TodoSessionLink) => void
  onTodoSendPrompt: (message: string) => Promise<SessionSummary | null>
  onTodoStartSession: (message: string) => Promise<SessionSummary | null>
  onWidgetsChange: (widgets: RightWidget[]) => void
  sessions: SessionSummary[]
}) {
  const [todoOpenCount, setTodoOpenCount] = useState<number | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const collapsed = !mobile && !openWidgets.length
  const todoVisible = openWidgets.includes('todo')
  const quotaSummary = railQuota(quotas, currentQuotaProvider)

  useEffect(() => {
    if (mobile && mobileOpen) closeRef.current?.focus()
  }, [mobile, mobileOpen])

  useEffect(() => {
    if (todoVisible) return
    let cancelled = false
    setTodoOpenCount(null)
    void loadTodos(workspacePath)
      .then((todos) => {
        if (!cancelled) setTodoOpenCount(todos.filter((todo) => !todo.completed).length)
      })
      .catch(() => {
        if (!cancelled) setTodoOpenCount(null)
      })
    return () => {
      cancelled = true
    }
  }, [todoVisible, workspacePath])

  function startResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const handle = event.currentTarget
    const initialX = event.clientX
    const initialWidth = width
    handle.setPointerCapture(event.pointerId)
    const resize = (moveEvent: PointerEvent): void =>
      onResize(initialWidth + initialX - moveEvent.clientX)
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
    const adjustment = event.key === 'ArrowLeft' ? 16 : event.key === 'ArrowRight' ? -16 : 0
    if (adjustment) {
      event.preventDefault()
      onResize(width + adjustment)
    }
    if (event.key === 'Home') {
      event.preventDefault()
      onResize(minRightSidebarWidth)
    }
    if (event.key === 'End') {
      event.preventDefault()
      onResize(maxRightSidebarWidth)
    }
  }

  function section(
    id: RightWidget,
    title: string,
    icon: ReactNode,
    badge: ReactNode,
    content: ReactNode,
    hint = title,
  ) {
    const open = openWidgets.includes(id)
    const label = `${open ? 'Collapse' : 'Expand'} ${title}`
    return (
      <section className='workspace-tool' aria-label={title}>
        <Tooltip label={hint}>
          <button
            aria-controls={open ? `${id}-panel` : undefined}
            aria-expanded={open}
            aria-label={label}
            className='widget-toggle'
            onClick={() =>
              onWidgetsChange(
                open ? openWidgets.filter((widget) => widget !== id) : [id, ...openWidgets],
              )}
            type='button'
          >
            <span className='widget-icon' aria-hidden='true'>{icon}</span>
            {!collapsed && <strong>{title}</strong>}
            {badge != null && <small>{badge}</small>}
            {!collapsed && (
              <svg aria-hidden='true' className='widget-caret' viewBox='0 0 16 16'>
                <path d='m6 4 4 4-4 4' />
              </svg>
            )}
          </button>
        </Tooltip>
        {open && <div className='right-sidebar-content' id={`${id}-panel`}>{content}</div>}
      </section>
    )
  }

  return (
    <aside
      aria-label='Workspace tools'
      className={`right-sidebar${collapsed ? ' right-sidebar-rail' : ''}${
        mobile ? ' mobile-drawer' : ''
      }${mobile && !mobileOpen ? ' mobile-hidden' : ''}`}
      id='workspace-tools'
      inert={mobile && !mobileOpen}
    >
      {!collapsed && (
        <>
          <div
            aria-controls='workspace-tools'
            aria-label='Resize sidebar panel'
            aria-orientation='vertical'
            aria-valuemax={maxRightSidebarWidth}
            aria-valuemin={minRightSidebarWidth}
            aria-valuenow={width}
            className='right-sidebar-resize-handle'
            onKeyDown={resizeWithKeyboard}
            onPointerDown={startResize}
            role='separator'
            tabIndex={0}
          />
          <header className='right-sidebar-header'>
            <strong>Workspace tools</strong>
            <button
              aria-label='Close workspace tools'
              onClick={mobile ? onMobileClose : () => onWidgetsChange([])}
              ref={closeRef}
              type='button'
            >
              <svg aria-hidden='true' viewBox='0 0 16 16'>
                {mobile ? <path d='m3 3 10 10M13 3 3 13' /> : <path d='M13 2v12M4 4l4 4-4 4' />}
              </svg>
            </button>
          </header>
        </>
      )}
      <div className='right-sidebar-panel'>
        {snapshot && section(
          'git',
          'Git',
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <circle cx='4' cy='12.5' r='1.8' />
            <circle cx='12' cy='3.5' r='1.8' />
            <path d='M4 2v8.5M12 5.5C12 10 4 6 4 10.5' />
          </svg>,
          snapshot.files.length + snapshot.ahead || null,
          <GitWidget
            onCommit={onCommit}
            onDiscard={onDiscard}
            onFileSelect={onFileSelect}
            onPush={onPush}
            onRefresh={onRefresh}
            onReset={onReset}
            onRevert={onRevert}
            snapshot={snapshot}
          />,
        )}
        {section(
          'todo',
          'Tasks',
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <rect x='2' y='2' width='12' height='12' rx='2' />
            <path d='m5 8 2 2 4-4' />
          </svg>,
          todoOpenCount ?? '…',
          <TodoWidget
            activeSessionId={activeSessionId}
            compactingSessionIds={compactingSessionIds}
            completedSessionIds={completedSessionIds}
            onNavigateSession={onTodoNavigateSession}
            onOpenCountChange={setTodoOpenCount}
            onSendPrompt={onTodoSendPrompt}
            onStartSession={onTodoStartSession}
            sessions={sessions}
            workspacePath={workspacePath}
          />,
        )}
        {section(
          'quotas',
          'Quotas',
          collapsed
            ? quotaSummary?.value ?? '%'
            : (
              <svg aria-hidden='true' viewBox='0 0 16 16'>
                <path d='M3 13V7m5 6V3m5 10V5' />
              </svg>
            ),
          quotaSummary?.stale
            ? '!'
            : collapsed
            ? null
            : quotaSummary?.value,
          <QuotaWidget
            activeProvider={currentQuotaProvider}
            onRefresh={onQuotaRefresh}
            quotas={quotas}
          />,
          quotaSummary?.label,
        )}
        {analysisAvailable
          && section(
            'analysis',
            'Session analysis',
            '∑',
            analysis?.failedToolCalls || null,
            analysis && (
              <>
                <div className='widget-caption'>
                  {analysis.requests.length}{' '}
                  {analysis.requests.length === 1 ? 'request' : 'requests'} analyzed
                </div>
                <div className='widget-content'>
                  <SessionAnalysisWidget
                    analysis={analysis}
                    onNavigate={onAnalysisNavigate}
                    sessionId={activeSessionId}
                  />
                </div>
              </>
            ),
          )}
      </div>
      <footer className='right-sidebar-actions'>
        {railActions.map((action) => (
          <Tooltip
            key={action.key}
            label={action.label}
          >
            <button
              aria-label={action.label}
              disabled={action.disabled}
              onClick={() => {
                action.onClick()
                if (mobile) onMobileClose()
              }}
              type='button'
            >
              {action.icon}
              {!collapsed && action.label}
            </button>
          </Tooltip>
        ))}
      </footer>
    </aside>
  )
}
