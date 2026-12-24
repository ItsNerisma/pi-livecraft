import { useEffect, useRef, useState } from 'react'

export interface PaletteCommand {
  id: string
  label: string
  detail?: string
  shortcut?: string
  disabled?: boolean
  keepOpen?: boolean
  onExecute: () => void
}

interface PaletteProps {
  commands: PaletteCommand[]
  onClose: () => void
  title?: string
  searchLabel?: string
  empty?: string
  onSearch?: (query: string) => void
}

/** A single keyboard path for actions, session search and the activity list. */
export function CommandPalette(
  {
    commands,
    onClose,
    title = 'Command palette',
    searchLabel = 'Search commands',
    empty = 'No commands found.',
    onSearch,
  }: PaletteProps,
) {
  const [query, setQuery] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const needle = query.trim().toLowerCase()
  const filtered = onSearch
    ? commands
    : commands.filter(command => command.label.toLowerCase().includes(needle))
  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])

  return (
    <dialog
      aria-label={title}
      aria-modal='true'
      className='command-palette'
      ref={dialog}
      onCancel={onClose}
      onMouseDown={event => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top
          || event.clientY > rect.bottom
        ) onClose()
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
        )
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          buttons[0]?.click()
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const index = buttons.findIndex(button => button === event.target)
        const next = index + (event.key === 'ArrowDown' ? 1 : -1)
        if (buttons[next]) buttons[next].focus()
        else if (index < 0) buttons.at(-1)?.focus()
        else event.currentTarget.querySelector('input')?.focus()
      }}
    >
      <input
        autoFocus
        type='text'
        aria-label={searchLabel}
        onChange={event => {
          setQuery(event.target.value)
          onSearch?.(event.target.value)
          event.currentTarget.nextElementSibling?.scrollTo(0, 0)
        }}
        placeholder={`${searchLabel}…`}
        value={query}
      />
      <div className='command-palette-list'>
        {filtered.map(command => (
          <button
            disabled={command.disabled}
            key={command.id}
            type='button'
            onClick={() => {
              if (!command.keepOpen) onClose()
              command.onExecute()
            }}
          >
            <span>
              <strong>{command.label}</strong>
              {command.detail && <small>{command.detail}</small>}
              {command.disabled && !command.detail && <small>Unavailable</small>}
            </span>
            {command.shortcut && <kbd>{command.shortcut}</kbd>}
          </button>
        ))}
        {filtered.length === 0 && <p>{empty}</p>}
      </div>
    </dialog>
  )
}
