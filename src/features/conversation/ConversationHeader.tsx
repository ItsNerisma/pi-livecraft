import * as Select from '@radix-ui/react-select'
import { Tooltip } from '../../components/Tooltip.tsx'
import { conversationViewDetails, type ConversationView } from './conversation-view.ts'

/** Desktop controls stay outside the scrolling transcript and the message rail. */
export function ConversationHeader(
  { project, session, view, focused, panelOpen, onViewChange, onFocusToggle, onPanelToggle }: {
    project: string
    session: string
    view: ConversationView
    focused: boolean
    panelOpen: boolean
    onViewChange: (view: ConversationView) => void
    onFocusToggle: () => void
    onPanelToggle: () => void
  },
) {
  const focusLabel = focused ? 'Exit focus mode' : 'Enter focus mode'
  const panelLabel = panelOpen ? 'Hide workspace tools' : 'Show workspace tools'
  return (
    <header className='conversation-header'>
      <div className='conversation-title'>
        {project && <span>{project}</span>}
        <strong title={session}>{session}</strong>
      </div>
      <Select.Root value={view} onValueChange={onViewChange}>
        <Select.Trigger
          className='conversation-view'
          aria-label={`Conversation view: ${conversationViewDetails[view].label}`}
        >
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <path d='M5 4h9M5 8h9M5 12h9M2 4h.3M2 8h.3M2 12h.3' />
          </svg>
          <Select.Value />
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <path d='m4 6 4 4 4-4' />
          </svg>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            className='conversation-view-menu'
            position='popper'
            align='end'
            sideOffset={6}
            collisionPadding={10}
          >
            <Select.Viewport>
              {Object.entries(conversationViewDetails).map(([id, detail]) => (
                <Select.Item key={id} value={id} className='conversation-view-option'>
                  <Select.ItemText>
                    {detail
                      .label}
                  </Select.ItemText>
                  <Select.ItemIndicator>✓</Select.ItemIndicator>
                  <small>
                    {detail
                      .description}
                  </small>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      <Tooltip label={focusLabel}>
        <button
          type='button'
          aria-label={focusLabel}
          aria-pressed={focused}
          onClick={onFocusToggle}
        >
          <svg aria-hidden='true' viewBox='0 0 16 16'>
            <path
              d={focused
                ? 'M6 2v4H2m8-4v4h4M6 14v-4H2m8 4v-4h4'
                : 'M2 6V2h4m4 0h4v4M2 10v4h4m4 0h4v-4'}
            />
          </svg>
        </button>
      </Tooltip>
      {!focused && (
        <Tooltip label={panelLabel}>
          <button
            type='button'
            aria-label={panelLabel}
            aria-expanded={panelOpen}
            aria-controls='workspace-tools'
            onClick={onPanelToggle}
          >
            <svg aria-hidden='true' viewBox='0 0 16 16'>
              <rect x='1.5' y='2' width='13' height='12' rx='2' />
              <path d='M10 2v12' />
            </svg>
          </button>
        </Tooltip>
      )}
    </header>
  )
}
