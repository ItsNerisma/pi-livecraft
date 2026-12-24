/** Run one sidebar rescan at a time, and catch up once when a hidden tab returns. */
export function watchSessionHistory(
  refresh: () => Promise<void>,
  visibility: EventTarget & { readonly hidden: boolean },
) {
  let stopped = false
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule(delay: number) {
    clearTimeout(timer)
    if (!stopped && !visibility.hidden && !running) timer = setTimeout(poll, delay)
  }
  async function poll() {
    if (stopped || visibility.hidden || running) return
    running = true
    try {
      await refresh()
    } finally {
      running = false
      schedule(3000)
    }
  }
  const onVisibilityChange = () => schedule(0)
  visibility.addEventListener('visibilitychange', onVisibilityChange)
  schedule(3000)
  return () => {
    stopped = true
    clearTimeout(timer)
    visibility.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
