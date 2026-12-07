import { readFile, stat } from 'node:fs/promises'
import { isObject } from '../shared/is-object.ts'
import type { JsonObject, SessionTranscript } from '../shared/types.ts'
import { loadPiSession } from './pi-session-store.ts'
import { activeSessionMessages } from './session-snapshot.ts'

interface CachedTranscript {
  size: number
  modifiedAt: number
  transcript: SessionTranscript
}

/** Parsed transcripts keyed by canonical path, reused while the append-only file is unchanged. */
const transcriptCache = new Map<string, CachedTranscript>()

/**
 * Reads the active conversation from a Pi session file without starting Pi.
 *
 * A delegated session is written by the process that started the delegation, so
 * consulting one must not open a second Pi client: this replays the JSONL the
 * way Pi loads it, follows the active leaf, and treats an unfinished trailing
 * record as normal. Files are append-only, so size and modification time
 * identify a version without parsing it again.
 */
export async function readPiSessionTranscript(
  path: string,
  directory?: string,
): Promise<SessionTranscript> {
  const session = await loadPiSession(path, directory)
  const stats = await stat(session.sessionPath)
  const cached = transcriptCache.get(session.sessionPath)
  if (cached && cached.size === stats.size && cached.modifiedAt === stats.mtimeMs)
    return cached.transcript

  let text: string
  try {
    text = await readFile(session.sessionPath, 'utf8')
  } catch {
    throw new Error('Pi session file could not be read')
  }
  const { entries, leafId } = sessionEntries(text)
  const transcript: SessionTranscript = {
    sessionPath: session.sessionPath,
    updatedAt: stats.mtimeMs,
    messages: activeSessionMessages(entries, leafId),
  }
  transcriptCache.set(session.sessionPath, {
    size: stats.size,
    modifiedAt: stats.mtimeMs,
    transcript,
  })
  return transcript
}

/** Replays entries like Pi does, ignoring records that are not valid JSON yet. */
function sessionEntries(text: string): { entries: JsonObject[]; leafId: string | null } {
  const lines = text.split('\n')
  const entries: JsonObject[] = []
  let leafId: string | null = null
  for (let index = 1; index < lines.length; index += 1) {
    if (!lines[index].trim()) continue
    let value: unknown
    try {
      value = JSON.parse(lines[index])
    } catch {
      continue
    }
    if (!isObject(value) || typeof value.id !== 'string') continue
    entries.push(value)
    if (value.type !== 'leaf') leafId = value.id
    else leafId = typeof value.targetId === 'string' ? value.targetId : null
  }
  return { entries, leafId }
}
