import type { ProxyOptions } from 'vite'

/**
 * Forward `/api` to the backend and release each backend request when its browser leaves.
 *
 * Node reports a cancelled HTTP/2 response as fully written, so Vite's own cleanup skips it.
 * Without this listener, every closed event stream keeps its backend connection open.
 */
export function apiProxy(target: string): ProxyOptions {
  return {
    target,
    configure(proxy) {
      proxy.on('proxyReq', (proxyRequest, request) => {
        request.once('aborted', () => proxyRequest.destroy())
      })
    },
  }
}
