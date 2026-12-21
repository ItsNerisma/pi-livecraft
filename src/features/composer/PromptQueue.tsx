import type { PendingPrompt } from '../conversation/message-reconciliation.ts'

/** A queued prompt is not part of the transcript until Pi delivers it. */
export function PromptQueue({ prompts }: { prompts: PendingPrompt[] }) {
  if (!prompts.length) return null
  return (
    <div className='prompt-queue' role='region' aria-label='Queued messages' aria-live='polite'>
      {prompts
        .map(({ message, behavior }, index) => (
          <details key={`${behavior}-${message}-${index}`}>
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
        ))}
    </div>
  )
}
