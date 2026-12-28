import { useEffect, useRef, useState } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'

export function ComposerAttachments({
  disabled,
  imagesDisabled,
  onImages,
  onReference,
}: {
  disabled: boolean
  imagesDisabled: boolean
  onImages: (files: File[]) => void
  onReference: () => void
}) {
  const [open, setOpen] = useState(false)
  const group = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    function dismiss(event: Event) {
      if (event.target instanceof Node && !group.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
    }
  }, [open])

  return (
    <div
      className='composer-attachments'
      ref={group}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault()
          setOpen(false)
          trigger.current?.focus()
        }
      }}
    >
      <Tooltip label='Reference a file or attach images'>
        <button
          aria-expanded={open}
          aria-label='Add attachment'
          className='icon-button'
          disabled={disabled}
          onClick={() => setOpen(!open)}
          ref={trigger}
          type='button'
        >
          <svg aria-hidden='true' viewBox='0 0 24 24'>
            <path
              d='m20 11-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8L14 5.8'
              fill='none'
              stroke='currentColor'
              strokeLinecap='round'
              strokeWidth='1.8'
            />
          </svg>
        </button>
      </Tooltip>
      {open && (
        <div className='attachment-options'>
          <button
            type='button'
            disabled={disabled}
            onClick={() => {
              setOpen(false)
              onReference()
            }}
          >
            Reference workspace file <span aria-hidden='true'>@</span>
          </button>
          <button
            type='button'
            disabled={disabled || imagesDisabled}
            onClick={() => {
              setOpen(false)
              picker.current?.click()
            }}
          >
            Attach images
          </button>
        </div>
      )}
      <input
        accept='image/*'
        hidden
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length) onImages(files)
        }}
        ref={picker}
        type='file'
      />
    </div>
  )
}
