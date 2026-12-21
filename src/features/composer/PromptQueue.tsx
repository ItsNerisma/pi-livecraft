import { Tooltip } from '../../components/Tooltip.tsx'
import type { PendingPrompt } from '../conversation/message-reconciliation.ts'

/** A queued prompt is not part of the transcript until Pi delivers it. */
export function PromptQueue({ prompts, onAction, canEdit, busy }: {
  prompts: PendingPrompt[]
  onAction?: (action: 'edit' | 'cancel') => void
  canEdit: boolean
  busy: boolean
}) {
  if (!prompts.length) return null
  const action = prompts.length === 1 ? onAction : undefined
  return (
    <div className='prompt-queue' role='region' aria-label='Queued messages' aria-live='polite'>
      {prompts
        .map(({ message, behavior }, index) => (
          <div className='prompt-queue-row' key={`${behavior}-${message}-${index}`}>
            <details>
              <summary>
                <svg
                  aria-hidden='true'
                  width='16'
                  height='16'
                  viewBox='0 0 16 16'
                  fill='none'
                  stroke='currentColor'
                  strokeWidth='1.3'
                  strokeLinecap='round'
                >
                  <circle cx='8' cy='8' r='6' />
                  <path d='M8 4.5V8l2.5 1.5' />
                </svg>
                <strong>{behavior === 'steer' ? 'Waiting to steer' : 'After this turn'}</strong>
                <span>{message || 'Image attached'}</span>
              </summary>
            </details>
            {action && (
              <div className='prompt-queue-actions'>
                <Tooltip
                  label={canEdit ? 'Edit queued message' : 'Finish your draft before editing'}
                >
                  <button
                    type='button'
                    className='icon-button'
                    aria-label='Edit queued message'
                    disabled={busy || !canEdit}
                    onClick={() => action('edit')}
                  >
                    <svg aria-hidden='true' viewBox='0 0 20 20'>
                      <path d='m3 17 1-4L14 3a2.1 2.1 0 0 1 3 3L7 16zM12 5l3 3' />
                    </svg>
                  </button>
                </Tooltip>
                <Tooltip label='Cancel queued message'>
                  <button
                    type='button'
                    className='icon-button danger'
                    aria-label='Cancel queued message'
                    disabled={busy}
                    onClick={() =>
                      action('cancel')}
                  >
                    <svg aria-hidden='true' viewBox='0 0 20 20'>
                      <path d='m4 4 12 12M16 4 4 16' />
                    </svg>
                  </button>
                </Tooltip>
              </div>
            )}
          </div>
        ))}
    </div>
  )
}
