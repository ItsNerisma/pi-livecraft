import { useEffect, useState, type ReactNode } from 'react'
import type { MermaidConfig } from 'mermaid'
import { Tooltip } from '../../components/Tooltip.tsx'
import { CodeBlockActions } from './CodeBlock.tsx'

/**
 * Mermaid outweighs the rest of the conversation bundle, so it loads on the
 * first diagram. Colours come from the conversation stylesheet instead of
 * theme variables: Mermaid derives colours with khroma, which rejects `var()`.
 */
let mermaidPromise: Promise<typeof import('mermaid').default> | null = null
let renderCount = 0

/** Zoom steps keep the diagram sharp: the SVG scales as a vector at every level. */
const MAX_ZOOM_STEP = 8
const ZOOM_STEP = 0.25

/**
 * Mermaid sizes a diagram to its natural width only when that diagram family disables
 * `useMaxWidth`, and the flag lives in the family's own config rather than in the shared one. Left
 * at its default, the SVG takes Mermaid's 300px fallback width: wide drawings are squashed and the
 * zoom steps have nothing to scale. The list covers every family of the installed schema.
 */
const diagramFamilies = [
  'agentflow',
  'architecture',
  'block',
  'c4',
  'class',
  'cynefin',
  'er',
  'eventmodeling',
  'flowchart',
  'gantt',
  'gitGraph',
  'ishikawa',
  'journey',
  'kanban',
  'mindmap',
  'packet',
  'pie',
  'quadrantChart',
  'radar',
  'requirement',
  'sankey',
  'sequence',
  'state',
  'swimlane',
  'timeline',
  'treeView',
  'usecase',
  'venn',
  'xyChart',
] as const

const naturalSizeConfig: MermaidConfig = Object.fromEntries(
  diagramFamilies.map((family) => [family, { useMaxWidth: false }]),
)

function loadMermaid() {
  mermaidPromise ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      // Mermaid otherwise paints its own error diagram into the page when a source is rejected.
      suppressErrorRendering: true,
      theme: 'base',
      look: 'classic',
      themeVariables: { fontFamily: 'inherit', fontSize: '13px' },
      ...naturalSizeConfig,
      flowchart: {
        diagramPadding: 4,
        nodeSpacing: 28,
        padding: 8,
        rankSpacing: 32,
        useMaxWidth: false,
        wrappingWidth: 280,
      },
    })
    return mermaid
  })
  return mermaidPromise
}

/**
 * Renders a fenced Mermaid diagram as SVG and falls back to the plain code
 * block while loading and whenever the source is not a valid diagram.
 */
export default function MermaidBlock(
  { fallback, onError, source }: {
    fallback: ReactNode
    onError?: (cause: unknown) => void
    source: string
  },
) {
  const [svg, setSvg] = useState<string | null>(null)
  const [zoomStep, setZoomStep] = useState(0)

  useEffect(() => {
    let active = true
    void loadMermaid()
      .then((mermaid) => {
        renderCount += 1
        return mermaid.render(`conversation-mermaid-${renderCount}`, source)
      })
      .then((result) => {
        if (active) setSvg(result.svg)
      })
      .catch(() => {
        if (active) setSvg(null)
      })
    return () => {
      active = false
    }
  }, [source])

  if (!svg) return <>{fallback}</>

  const zoom = 1 + zoomStep * ZOOM_STEP

  return (
    <div className='conversation-code-block conversation-mermaid'>
      <div className='conversation-mermaid-scroll'>
        <div
          className='conversation-mermaid-diagram'
          dangerouslySetInnerHTML={{ __html: svg }}
          style={{ zoom }}
        />
      </div>
      <CodeBlockActions onError={onError} value={() => source}>
        <Tooltip label='Zoom out'>
          <button
            aria-label='Zoom out'
            className='conversation-action-button'
            disabled={zoomStep === 0}
            onClick={() => setZoomStep((step) => Math.max(0, step - 1))}
            type='button'
          >
            <svg aria-hidden='true' viewBox='0 0 16 16'>
              <path
                d='M3.5 8h9'
                fill='none'
                stroke='currentColor'
                strokeLinecap='round'
                strokeWidth='1.5'
              />
            </svg>
          </button>
        </Tooltip>
        <button
          aria-label='Reset zoom'
          className='conversation-mermaid-zoom'
          disabled={zoomStep === 0}
          onClick={() => setZoomStep(0)}
          type='button'
        >
          {Math.round(zoom * 100)}%
        </button>
        <Tooltip label='Zoom in'>
          <button
            aria-label='Zoom in'
            className='conversation-action-button'
            disabled={zoomStep === MAX_ZOOM_STEP}
            onClick={() => setZoomStep((step) => Math.min(MAX_ZOOM_STEP, step + 1))}
            type='button'
          >
            <svg aria-hidden='true' viewBox='0 0 16 16'>
              <path
                d='M3.5 8h9M8 3.5v9'
                fill='none'
                stroke='currentColor'
                strokeLinecap='round'
                strokeWidth='1.5'
              />
            </svg>
          </button>
        </Tooltip>
      </CodeBlockActions>
    </div>
  )
}
