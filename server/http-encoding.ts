import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import type {
  HistoryPage,
  RecentSession,
  SessionSnapshot,
  SessionSnapshotUpdate,
  SessionTranscript,
} from '../shared/types.ts'

/** Only opt in when the browser explicitly accepts gzip. */
export function acceptsGzip(request: IncomingMessage): boolean {
  return request.headers['accept-encoding']?.split(',').some((value) =>
    value.trim().toLowerCase() === 'gzip'
  ) ?? false
}

/** Stream large histories without buffering a second copy, and stop if the user switches sessions. */
export async function sendSessionJson(
  response: ServerResponse,
  value:
    | SessionSnapshot
    | SessionSnapshotUpdate
    | SessionTranscript
    | RecentSession[]
    | HistoryPage,
): Promise<void> {
  if (response.destroyed) return
  const json = JSON.stringify(value)
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.appendHeader('Vary', 'Accept-Encoding')
  // Tiny incremental updates are cheaper to send directly than to dispatch to zlib.
  if (json.length < 16 * 1024 || !acceptsGzip(response.req)) {
    response.end(json)
    return
  }
  response.setHeader('Content-Encoding', 'gzip')
  await pipeline([json], createGzip({ level: 1 }), response)
}
