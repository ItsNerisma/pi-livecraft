import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import { CopyButton } from './CopyButton.tsx'

interface BashAction {
  run: ((command: string) => Promise<void>) | null
  workingDirectory: string
}

const RunBashContext = createContext<BashAction | null>(null)

/** A transcript has no provider. A busy session keeps the action visible but disabled. */
export function BashActionProvider(
  { children, run, workingDirectory }: BashAction & { children: ReactNode },
) {
  const action = useMemo(() => ({ run, workingDirectory }), [run, workingDirectory])
  return <RunBashContext.Provider value={action}>{children}</RunBashContext.Provider>
}

interface CodeBlockProps {
  children: ReactNode
  command?: string
  onError?: (cause: unknown) => void
}

export function CopyablePre({ children, command, onError }: CodeBlockProps) {
  const ref = useRef<HTMLPreElement>(null)
  const action = useContext(RunBashContext)
  const label = action?.run
    ? 'Run Bash and send the result to Pi'
    : 'Bash unavailable while the session is busy or disconnected'
  return (
    <pre className='conversation-code-block' ref={ref}>
      {children}
      <CodeBlockActions onError={onError} value={() => ref.current?.textContent ?? ''}>
        {command && action && (
          <Tooltip label={label}>
            <button
              aria-label={label}
              className='conversation-action-button run-bash'
              disabled={!action.run}
              onClick={() => {
                const question = `Run this entire Bash block in ${action.workingDirectory} and ask Pi to continue?`
                if (action.run && window.confirm(`${question}\n\n${command}`))
                  void action.run(command).catch(onError)
              }}
              type='button'
            >
              <svg aria-hidden='true' fill='currentColor' viewBox='0 0 16 16'>
                <path d='M4 2.5v11L13 8z' />
              </svg>
            </button>
          </Tooltip>
        )}
      </CodeBlockActions>
    </pre>
  )
}

export function CodeBlockActions(
  { children, onError, value }: {
    children?: ReactNode
    onError?: (cause: unknown) => void
    value: () => string
  },
) {
  return (
    <span className='conversation-code-actions' onClick={(event) => event.stopPropagation()}>
      {children}
      <CopyButton label='Copy code' onError={onError} value={value} />
    </span>
  )
}
