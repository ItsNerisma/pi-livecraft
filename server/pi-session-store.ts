import { createReadStream } from 'node:fs'
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'
import type { RecentSession } from '../shared/types.ts'
import { isObject } from '../shared/is-object.ts'

const sessionDirectory = resolvePiSessionDirectory(process.env, homedir())

/** Resolves Pi's session storage using its configured profile before the default profile. */
export function resolvePiSessionDirectory(
  environment: { PI_CODING_AGENT_SESSION_DIR?: string; PI_CODING_AGENT_DIR?: string },
  homeDirectory: string,
): string {
  return environment.PI_CODING_AGENT_SESSION_DIR
    ?? (environment.PI_CODING_AGENT_DIR
      ? join(environment.PI_CODING_AGENT_DIR, 'sessions')
      : join(homeDirectory, '.pi', 'agent', 'sessions'))
}

interface PiSessionHeader {
  type: 'session'
  id: string
  timestamp: string
  cwd: string
  parentSession?: string
}

interface PiSessionFile {
  canonicalPath: string
  cwd: string
  header: PiSessionHeader
}

const MAX_SESSIONS_PER_WORKSPACE = 30
const SESSION_SCAN_BATCH_SIZE = 100
const HEADER_PREFIX_BYTES = 1024
const HEAD_CHUNK_BYTES = 64 * 1024
const TAIL_CHUNK_BYTES = 64 * 1024
const TAIL_SCAN_BUDGET = 2 * 1024 * 1024

interface FileStats {
  mtimeMs: number
  size: number
}

interface CachedSession {
  stats: FileStats
  file: PiSessionFile | null
  /** Undefined until the session's name and latest activity have been read. */
  session?: RecentSession | null
}

/**
 * Parsed session metadata keyed by canonical path, reused across refreshes.
 *
 * The sidebar rescans every session on each event, which costs a head read
 * per file and a tail read per visible session. Pi only appends to these
 * files, so their size and modification time identify a version without
 * reading it again.
 */
const sessionCache = new Map<string, CachedSession>()

/**
 * Lists resumable Pi sessions across every workspace, capped per working directory.
 * The sidebar groups the result by each session's canonical `cwd`.
 */
export async function listRecentPiSessions(
  directory = sessionDirectory,
): Promise<RecentSession[]> {
  const paths = await listSessionFiles(directory)

  const withStats = await Promise.all(
    paths.map(async (path) => ({ path, stats: await fileStats(path) })),
  )
  withStats.sort((left, right) => right.stats.mtimeMs - left.stats.mtimeMs)
  const indexed: Array<{ stats: FileStats; sessionFile: PiSessionFile }> = []
  for (let index = 0; index < withStats.length; index += SESSION_SCAN_BATCH_SIZE) {
    const batch = withStats.slice(index, index + SESSION_SCAN_BATCH_SIZE)
    const entries = await Promise.all(batch.map(async ({ path, stats }) => ({
      stats,
      sessionFile: await readPiSessionFile(path, stats),
    })))
    indexed.push(
      ...entries.filter((entry): entry is { stats: FileStats; sessionFile: PiSessionFile } =>
        entry.sessionFile !== null
      ),
    )
  }

  // Read the full summaries only until each workspace has enough visible sessions.
  const perWorkspace = new Map<string, number>()
  const recent: RecentSession[] = []
  for (const { stats, sessionFile } of indexed) {
    const count = perWorkspace.get(sessionFile.cwd) ?? 0
    if (count >= MAX_SESSIONS_PER_WORKSPACE) continue
    const session = await readPiSession(sessionFile, stats)
    if (!session) continue
    perWorkspace.set(sessionFile.cwd, count + 1)
    recent.push(session)
  }
  return recent.sort(byUpdatedAt)
}

function byUpdatedAt(left: RecentSession | null, right: RecentSession | null): number {
  return (right?.updatedAt ?? 0) - (left?.updatedAt ?? 0)
}

/** Verifies that a file belongs to the Pi session directory before loading its metadata. */
export async function loadPiSession(
  path: string,
  directory = sessionDirectory,
): Promise<RecentSession> {
  const [canonicalPath, canonicalDirectory] = await Promise.all([
    realpath(path),
    realpath(directory),
  ])
  const relativePath = relative(canonicalDirectory, canonicalPath)
  if (!relativePath || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath))
    throw new Error('Pi session file must be stored in the Pi session directory')
  const stats = await fileStats(canonicalPath)
  const file = await readPiSessionFile(canonicalPath, stats)
  const session = file ? await readPiSession(file, stats) : null
  if (!session) throw new Error('Invalid Pi session file')
  return session
}

/** Recursively scans Pi storage while retaining only session JSONL files. */
async function listSessionFiles(directory: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (isNotFound(error)) return []
    throw error
  }

  const paths = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return listSessionFiles(path)
    return entry.isFile() && entry.name.endsWith('.jsonl') ? [path] : []
  }))
  return paths.flat()
}

/** Extracts a session's identity, name, and latest activity without loading its full history. */
async function readPiSession(
  file: PiSessionFile,
  stats: FileStats,
): Promise<RecentSession | null> {
  const cached = cachedSession(file.canonicalPath, stats)
  if (cached?.session !== undefined) return cached.session
  const session = await summarizePiSession(file, stats)
  sessionCache.set(file.canonicalPath, { stats, file, session })
  return session
}

/** Builds the summary the sidebar displays from the whole history and the newest entries. */
async function summarizePiSession(
  file: PiSessionFile,
  stats: FileStats,
): Promise<RecentSession | null> {
  let index: SessionIndex
  let tailLines: string[]
  try {
    index = await readSessionIndex(file.canonicalPath, stats.size)
    tailLines = index.hasMessage ? await readSessionTail(file.canonicalPath, stats.size) : []
  } catch {
    return null
  }
  if (!index.hasMessage) return null

  const { header, cwd, canonicalPath } = file
  let lastMessage: unknown
  let lastMessageAt: number | undefined
  for (const line of tailLines) {
    const value = parseLine(line)
    if (value?.type !== 'message') continue
    lastMessage = value.message
    if (typeof value.timestamp === 'string') {
      const timestamp = Date.parse(value.timestamp)
      if (!Number.isNaN(timestamp) && (lastMessageAt === undefined || timestamp > lastMessageAt))
        lastMessageAt = timestamp
    }
  }
  const createdAt = Date.parse(header.timestamp)
  return {
    id: header.id,
    cwd,
    name: index.name || index.prompt || 'New session',
    sessionPath: canonicalPath,
    ...(header.parentSession ? { parentSessionPath: header.parentSession } : {}),
    pendingWork: hasPendingWork(lastMessage),
    updatedAt: lastMessageAt ?? (Number.isNaN(createdAt) ? stats.mtimeMs : createdAt),
  }
}

/** Title and first prompt of a session, wherever they sit in the file. */
interface SessionIndex {
  hasMessage: boolean
  name?: string
  prompt?: string
}

const ENTRY_PREFIX_BYTES = 512

/**
 * Streams a session file to find its latest `session_info` name and first non-command user
 * prompt. Both can sit megabytes into the file: a renamed title follows the history that
 * preceded it, and agent system-prompt entries push the first user message past any fixed
 * read size. Only lines that can carry a title or a user message are parsed.
 */
async function readSessionIndex(path: string, size: number): Promise<SessionIndex> {
  const index: SessionIndex = { hasMessage: false }
  if (size <= 0) return index
  const input = createReadStream(path, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of reader) {
      if (line.includes('session_info') && isEntryOfType(line, 'session_info')) {
        const value = parseLine(line)
        if (typeof value?.name === 'string' && value.name.trim()) index.name = value.name.trim()
        continue
      }
      if (!isEntryOfType(line, 'message')) continue
      index.hasMessage = true
      if (index.prompt !== undefined) continue
      if (!line.slice(0, ENTRY_PREFIX_BYTES).includes('"role"')) continue
      const value = parseLine(line)
      if (!isObject(value?.message) || value.message.role !== 'user') continue
      const content = textContent(value.message.content)
      if (content && !content.startsWith('/')) index.prompt = shortenPrompt(content)
    }
  } finally {
    reader.close()
    input.destroy()
  }
  return index
}

/** Pi serializes entries with their `type` first; checking a bounded prefix skips huge payloads. */
function isEntryOfType(line: string, type: string): boolean {
  const prefix = line.slice(0, ENTRY_PREFIX_BYTES)
  return prefix.includes(`"type":"${type}"`) || prefix.includes(`"type": "${type}"`)
}

/**
 * Whether the newest entry still expects work.
 *
 * A delegated session has no managed process describing its state, so its file is the only
 * status: a prompt without an answer, a tool result without a reply, or an assistant message
 * whose tool calls have no result yet all mean the run is still going.
 */
function hasPendingWork(message: unknown): boolean {
  if (!isObject(message)) return false
  if (message.role === 'user' || message.role === 'toolResult') return true
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return false
  return message.content.some((block) => isObject(block) && block.type === 'toolCall')
}

/** Reads and resolves the small JSONL header needed to group session files by workspace. */
async function readPiSessionFile(path: string, stats: FileStats): Promise<PiSessionFile | null> {
  let canonicalPath: string
  try {
    canonicalPath = await realpath(path)
  } catch {
    return null
  }
  const cached = cachedSession(canonicalPath, stats)
  if (cached) return cached.file
  const file = await readSessionHeader(canonicalPath)
  sessionCache.set(canonicalPath, { stats, file })
  return file
}

/** Parses a session's identity from its first line and canonicalizes its workspace. */
async function readSessionHeader(canonicalPath: string): Promise<PiSessionFile | null> {
  let handle: FileHandle | undefined
  try {
    handle = await open(canonicalPath, 'r')
    // Most headers fit in 1 KiB. Only long paths and metadata need the full header budget.
    let head = Buffer.alloc(HEADER_PREFIX_BYTES)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    let lineEnd = head.subarray(0, bytesRead).indexOf(0x0a)
    if (lineEnd < 0 && bytesRead === head.length) {
      const rest = Buffer.alloc(HEAD_CHUNK_BYTES - bytesRead)
      const tail = await handle.read(rest, 0, rest.length, bytesRead)
      head = Buffer.concat([head, rest.subarray(0, tail.bytesRead)])
      lineEnd = head.indexOf(0x0a)
    }
    if (lineEnd < 0) return null
    const header = parseHeader(head.toString('utf8', 0, lineEnd))
    if (!header) return null
    let cwd: string
    try {
      cwd = await realpath(header.cwd)
    } catch {
      return null
    }
    return { canonicalPath, cwd, header }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Reads the newest entries of a session file: activity and pending work live at the end.
 *  A single entry may itself be huge (tool outputs), so the end is scanned backward in chunks
 *  until a complete JSON line is found rather than assuming a fixed tail fits. */
async function readSessionTail(path: string, size: number): Promise<string[]> {
  if (size <= HEAD_CHUNK_BYTES + TAIL_CHUNK_BYTES) return (await readFile(path, 'utf8')).split('\n')
  let handle: FileHandle | undefined
  try {
    handle = await open(path, 'r')
    let tail = ''
    let position = size
    let scanned = 0
    while (position > 0 && scanned < TAIL_SCAN_BUDGET) {
      const chunkSize = Math.min(TAIL_CHUNK_BYTES, position)
      position -= chunkSize
      const chunk = Buffer.alloc(chunkSize)
      const { bytesRead } = await handle.read(chunk, 0, chunkSize, position)
      const bytes = chunk.subarray(0, bytesRead)
      tail = bytes.toString('utf8') + tail
      scanned += chunkSize
      // Inside a large tool result there is no new JSON line to parse until a record boundary.
      if ((bytes.includes(0x0a) || bytes[0] === 0x7b) && hasParseableLine(tail)) break
    }
    return tail.split('\n')
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** True when the accumulated text contains at least one complete JSON line. */
function hasParseableLine(text: string): boolean {
  return text.split('\n').some((line) => parseLine(line) !== null)
}

/** Reads the size and modification time that identify the current version of a file. */
async function fileStats(path: string): Promise<FileStats> {
  const { mtimeMs, size } = await stat(path)
  return { mtimeMs, size }
}

/** Returns a cached entry only while the file still matches its recorded version. */
function cachedSession(path: string, stats: FileStats): CachedSession | undefined {
  const cached = sessionCache.get(path)
  if (!cached || cached.stats.mtimeMs !== stats.mtimeMs || cached.stats.size !== stats.size)
    return undefined
  return cached
}

function parseHeader(line: string | undefined): PiSessionHeader | null {
  const value = parseLine(line)
  if (
    !value || value.type !== 'session' || typeof value.id !== 'string'
    || typeof value.timestamp !== 'string' || typeof value.cwd !== 'string'
  ) return null
  return {
    type: 'session',
    id: value.id,
    timestamp: value.timestamp,
    cwd: value.cwd,
    ...(typeof value.parentSession === 'string' && value.parentSession.trim()
      ? { parentSession: value.parentSession }
      : {}),
  }
}

function parseLine(line: string | undefined): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line ?? '')
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

function textContent(content: unknown): string | undefined {
  if (typeof content === 'string') return content.trim() || undefined
  if (!Array.isArray(content)) return undefined
  const text = content
    .filter((part): part is Record<string, unknown> =>
      isObject(part) && part.type === 'text' && typeof part.text === 'string'
    )
    .map((part) => part.text)
    .join(' ')
    .trim()
  return text || undefined
}

function shortenPrompt(prompt: string): string {
  const words = prompt.split(/\s+/)
  return words.length > 8 ? `${words.slice(0, 8).join(' ')}…` : prompt
}
function isNotFound(error: unknown): boolean {
  return isObject(error) && error.code === 'ENOENT'
}
