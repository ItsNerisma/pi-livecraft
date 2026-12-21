import { memo } from 'react'
import type { MessageBehavior } from '../composer-utils.ts'
import { ComposerSelect } from './ComposerSelect.tsx'

/** Picks the delivery mode for the next message sent to a running Pi session. */
export const BehaviorSelect = memo(function BehaviorSelect({ behavior, onChange }: {
  behavior: MessageBehavior
  onChange: (value: MessageBehavior) => void
}) {
  return (
    <ComposerSelect
      ariaLabel='Next message behavior'
      onValueChange={(value) => onChange(value as MessageBehavior)}
      options={[
        { description: 'At the next tool boundary', label: 'Steer', value: 'steer' },
        { description: 'After Pi finishes this turn', label: 'Follow up', value: 'followUp' },
        { description: 'Stop this turn and send now', label: 'Interrupt', value: 'interrupt' },
      ]}
      tone='behavior'
      value={behavior}
    />
  )
})
