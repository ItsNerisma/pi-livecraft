import { useEffect, useRef } from 'react'
import type { MobilePanel, MobilePanelState } from './mobile-navigation.ts'
import type { SessionIndicator } from './session-indicator.ts'
import { SessionStatusIndicator } from './SessionStatusIndicator.tsx'

interface MobileNavBarProps {
  activePanel: MobilePanelState
  indicator: SessionIndicator | null
  sessionName: string
  onTogglePanel: (panel: MobilePanel) => void
  viewLabel?: string
  onCycleView: () => void
}

/** Compact phone header exposing the session and the two side-panel triggers. */
export function MobileNavBar({
  activePanel,
  indicator,
  sessionName,
  onTogglePanel,
  viewLabel,
  onCycleView,
}: MobileNavBarProps) {
  const projectsRef = useRef<HTMLButtonElement>(null)
  const widgetsRef = useRef<HTMLButtonElement>(null)
  const previousPanelRef = useRef<MobilePanelState>(null)

  useEffect(() => {
    const previous = previousPanelRef.current
    previousPanelRef.current = activePanel
    if (!previous || activePanel) return
    // Closing returns keyboard focus to the trigger that opened the panel.
    const trigger = previous === 'workspace' ? projectsRef : widgetsRef
    trigger.current?.focus()
  }, [activePanel])

  return (
    <header className='mobile-nav-bar' inert={activePanel !== null}>
      <div className='mobile-nav-session'>
        {indicator && <SessionStatusIndicator status={indicator} />}
        <strong>{sessionName}</strong>
      </div>
      <button
        aria-controls='session-sidebar'
        aria-expanded={activePanel === 'workspace'}
        aria-label='Projects'
        className='mobile-nav-button'
        onClick={() => onTogglePanel('workspace')}
        ref={projectsRef}
        type='button'
      >
        <ProjectsIcon />
      </button>
      {viewLabel && (
        <button
          aria-label={`Conversation view: ${viewLabel}. Switch view`}
          className='mobile-nav-button'
          onClick={onCycleView}
          type='button'
        >
          <span aria-hidden='true'>⌘</span>
        </button>
      )}
      <button
        aria-controls='workspace-tools'
        aria-expanded={activePanel === 'widgets'}
        aria-label='Widgets'
        className='mobile-nav-button'
        onClick={() => onTogglePanel('widgets')}
        ref={widgetsRef}
        type='button'
      >
        <WidgetsIcon />
      </button>
    </header>
  )
}

function ProjectsIcon() {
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
      <path d='M3 6.5A2.5 2.5 0 0 1 5.5 4h4l2 2h7A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z' />
      <path d='M3 9h18' />
    </svg>
  )
}

function WidgetsIcon() {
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
      <rect height='16' rx='2' width='18' x='3' y='4' />
      <path d='M15 4v16' />
    </svg>
  )
}
