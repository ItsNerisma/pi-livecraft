/** Only the authenticated mobile build links a manifest. Never register on desktop Vite. */
export function watchMobileUpdates(onUpdate: (apply: () => void) => void): () => void {
  const abort = new AbortController()
  const { signal } = abort
  if ('serviceWorker' in navigator && document.querySelector('link[rel="manifest"]')) {
    void navigator
      .serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then(registration => {
        if (signal.aborted) return
        let offered: ServiceWorker | null = null
        function offer() {
          const worker = registration.waiting
          if (!registration.active || !worker || worker === offered) return
          offered = worker
          onUpdate(() => {
            // Only the tab that accepted the update may reload, never another open conversation.
            if (worker.state === 'activated') return window.location.reload()
            worker.addEventListener('statechange', () => {
              if (worker.state === 'activated') window.location.reload()
            }, { signal })
            worker.postMessage('apply-update')
          })
        }
        function trackInstall() {
          registration.installing?.addEventListener('statechange', offer, { signal })
          offer()
        }
        registration.addEventListener('updatefound', trackInstall, { signal })
        trackInstall()
        function check() {
          if (!document.hidden && navigator.onLine) {
            // A sleeping PC or a Wi-Fi handover should not interrupt the current version.
            void registration.update().catch(() => {})
          }
        }
        const timer = window.setInterval(check, 60_000)
        signal.addEventListener('abort', () => window.clearInterval(timer))
        document.addEventListener('visibilitychange', check, { signal })
        window.addEventListener('online', check, { signal })
      })
      .catch(error => console.warn('Mobile cache unavailable', error))
  }
  return () => abort.abort()
}
