import { useCallback, useEffect, useState } from 'react'

export type MobilePanel = 'workspace' | 'widgets'
export type MobilePanelState = MobilePanel | null

/** Drawer visibility never changes the saved desktop sidebar preferences. */
export function useMobileNavigation() {
  const [viewport] = useState(() => window.matchMedia('(max-width: 900px)'))
  const [mobile, setMobile] = useState(viewport.matches)
  const [panel, setPanel] = useState<MobilePanelState>(null)
  const closePanel = useCallback(() => setPanel(null), [])

  useEffect(() => {
    const resize = () => {
      setMobile(viewport.matches)
      closePanel()
    }
    viewport.addEventListener('change', resize)
    return () => viewport.removeEventListener('change', resize)
  }, [viewport, closePanel])

  useEffect(() => {
    if (!panel) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closePanel()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [panel, closePanel])

  return { mobile, panel, setPanel, closePanel }
}
