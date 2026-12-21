import type { IncomingMessage, ServerResponse } from 'node:http'

/** Drops SSE peers whose unsent frames accumulate past the reconnect budget. */
export const maxEventBacklogBytes = 4 * 1024 * 1024

/** Registers one SSE response and removes it exactly once when its connection ends. */
export function subscribeEventClient(
  request: IncomingMessage,
  response: ServerResponse,
  clients: Set<ServerResponse>,
): void {
  const cleanup = () => clients.delete(response)
  clients.add(response)
  request.on('close', cleanup)
  response.on('close', cleanup)
  response.on('error', cleanup)
}

/** Broadcasts an SSE frame, evicting peers whose socket is gone or too far behind to drain. */
export function broadcast(event: unknown, clients: Set<ServerResponse>): void {
  const frame = `data: ${JSON.stringify(event)}\n\n`
  for (const client of clients) {
    if (client.destroyed || !client.writable) {
      clients.delete(client)
      continue
    }
    if (client.writableLength > maxEventBacklogBytes) {
      // EventSource reconnects after `retry: 500` and resynchronizes state from a snapshot.
      clients.delete(client)
      client.destroy()
      continue
    }
    client.write(frame)
  }
}
